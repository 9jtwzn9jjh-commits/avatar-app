import { AvatarController } from "./avatar.js?v=20261227c";
import { VisemePlayer, buildVisemeTimeline } from "./visemes.js?v=20261227c";
import {
  EMOTION_LABELS_RU,
  buildSystemPrompt,
  inferRussianEmotion,
  parseEmotionReply,
  stripStreamingEmotionTags,
} from "./expressions.js?v=20261227c";
import { SpeechManager, VoiceInputManager } from "./speech.js?v=20261227c";
import {
  OPENAI_FEMALE_VOICES,
  PROVIDERS,
  XAI_FEMALE_VOICES,
  cleanApiKey,
  detectProviderFromKey,
  loadSettings,
  saveSettings,
  sendChatCompletion,
  testConnection,
} from "./llm.js?v=20261227c";

// Keep 3D head asset paths centralized so swapping the head GLB is a one-line change
export const AVATAR_MODEL_URL = "./assets/ict_head.glb";
export const AVATAR_EXPRESSIONS_URL = "./data/expressions.json";

const DEMO_SAMPLES = {
  greet:
    "[emotion:warm] Привет! Рада тебя видеть. [emotion:smile] Напиши любую фразу внизу — и я сразу произнесу её вслух с живой мимикой!",
  surprise:
    "[emotion:surprise] Ого, это уже работает прямо в браузере на телефоне?! [emotion:joy] Посмотри, как чётко смыкаются губы на словах «мама», «папа» и «привет»!",
  joke:
    "[emotion:playful] Знаешь, почему программисты так любят кофе? [emotion:smile] Потому что без него они зависают быстрее старого браузера!",
  empathy:
    "[emotion:empathy] Если день выдался непростым, не переживай. [emotion:warm] Сделай глубокий вдох — мы спокойно разберём всё по шагам.",
  business:
    "[emotion:confident] План понятный и рабочий. [emotion:focus] Добавь API-ключ в настройках — и мы сразу перейдём к полноценному диалогу.",
};

const els = {
  canvas: document.getElementById("avatar-canvas"),
  stage: document.querySelector(".avatar-stage"),
  loadingOverlay: document.getElementById("loading-overlay"),
  loadingFill: document.getElementById("loading-fill"),
  loadingText: document.getElementById("loading-text"),
  modePill: document.getElementById("mode-pill"),
  modeLabel: document.getElementById("mode-label"),
  emotionPill: document.getElementById("emotion-pill"),
  muteBtn: document.getElementById("mute-btn"),
  iconSoundOn: document.getElementById("icon-sound-on"),
  iconSoundOff: document.getElementById("icon-sound-off"),
  settingsBtn: document.getElementById("settings-btn"),
  messages: document.getElementById("messages"),
  demoChips: document.getElementById("demo-chips"),
  chatForm: document.getElementById("chat-form"),
  chatInput: document.getElementById("chat-input"),
  micBtn: document.getElementById("mic-btn"),
  sendBtn: document.getElementById("send-btn"),
  iconSend: document.getElementById("icon-send"),
  iconStop: document.getElementById("icon-stop"),
  modal: document.getElementById("settings-modal"),
  settingsClose: document.getElementById("settings-close"),
  providerSelect: document.getElementById("provider-select"),
  corsNote: document.getElementById("cors-note"),
  customUrlField: document.getElementById("custom-url-field"),
  customUrlInput: document.getElementById("custom-url-input"),
  apiKeyInput: document.getElementById("api-key-input"),
  toggleKeyBtn: document.getElementById("toggle-key-btn"),
  detectedProviderHint: document.getElementById("detected-provider-hint"),
  modelInput: document.getElementById("model-input"),
  testConnBtn: document.getElementById("test-conn-btn"),
  connStatus: document.getElementById("conn-status"),
  ttsModeSelect: document.getElementById("tts-mode-select"),
  ttsModeHint: document.getElementById("tts-mode-hint"),
  providerVoiceField: document.getElementById("provider-voice-field"),
  providerVoiceSelect: document.getElementById("provider-voice-select"),
  voiceSelect: document.getElementById("voice-select"),
  testVoiceBtn: document.getElementById("test-voice-btn"),
  clearKeyBtn: document.getElementById("clear-key-btn"),
  saveSettingsBtn: document.getElementById("save-settings-btn"),
  toast: document.getElementById("toast"),
};

let settings = loadSettings();
const speech = new SpeechManager();
speech.setMuted(settings.muted);
if (settings.voiceURI) speech.setVoiceURI(settings.voiceURI);

const conversation = [];
let avatar = null;
let visemePlayer = null;
let isBusy = false;
let typingTimer = null;
let idleResetTimer = null;
let toastTimer = null;
let currentAbortController = null;
let testAbortController = null;
let activeSpeakSession = 0;

function showToast(msg, ms = 3600) {
  els.toast.textContent = msg;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), ms);
}

function getActiveApiKey() {
  return cleanApiKey(settings.apiKeys?.[settings.provider] || "");
}

function isLiveApiMode() {
  return getActiveApiKey().length > 0;
}

function setAvatarEmotion(name, intensity = 1.0, { speed = 7.5, nod = false } = {}) {
  if (!avatar) return;
  avatar.setEmotion(name, intensity, { transitionSpeed: speed });
  if (nod) avatar.nod({ strength: 0.06, duration: 0.44 });
  els.emotionPill.textContent = EMOTION_LABELS_RU[name] || name;
}

function scheduleIdleReturn(delayMs = 2600) {
  clearTimeout(idleResetTimer);
  idleResetTimer = setTimeout(() => {
    if (!isBusy && !visemePlayer?.isPlaying) {
      setAvatarEmotion("warm", 0.55, { speed: 4.0 });
    }
  }, delayMs);
}

function setBusyUI(busy) {
  isBusy = busy;
  els.sendBtn.classList.toggle("stop-mode", busy);
  els.sendBtn.setAttribute("aria-label", busy ? "Остановить" : "Отправить");
  els.iconSend.classList.toggle("hidden", busy);
  els.iconStop.classList.toggle("hidden", !busy);
}

function updateModeUI() {
  const live = isLiveApiMode();
  const prov = PROVIDERS[settings.provider] || PROVIDERS.xai;
  els.modePill.classList.toggle("live", live);
  els.modeLabel.textContent = live ? prov.label : "Демо-режим";
  els.demoChips.classList.toggle("hidden", live);
  els.chatInput.placeholder = live
    ? "Напишите сообщение…"
    : "Введите фразу для озвучки…";
}

function updateMuteUI() {
  els.iconSoundOn.classList.toggle("hidden", speech.muted);
  els.iconSoundOff.classList.toggle("hidden", !speech.muted);
}

function appendMessage(role, text, { rawForReplay = null } = {}) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;

  if (role === "assistant") {
    const textSpan = document.createElement("span");
    textSpan.className = "msg-text";
    textSpan.textContent = text;
    div.appendChild(textSpan);

    if (rawForReplay) {
      attachReplayButton(div, rawForReplay);
    }
  } else {
    div.textContent = text;
  }

  els.messages.appendChild(div);
  els.messages.scrollTop = els.messages.scrollHeight;
  return div;
}

function attachReplayButton(msgEl, rawReply) {
  if (msgEl.querySelector(".msg-replay-btn")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "msg-replay-btn";
  btn.title = "Озвучить ещё раз";
  btn.setAttribute("aria-label", "Озвучить ещё раз");
  btn.textContent = "🔊";
  btn.addEventListener("click", () => {
    // Cancel any previous speech BEFORE unlocking so unlock is never aborted
    speech.cancel();
    visemePlayer?.stop();
    speech.unlock();
    if (speech.muted) {
      speech.setMuted(false);
      settings.muted = false;
      saveSettings(settings);
      updateMuteUI();
    }
    speakAndAnimate(rawReply);
  });
  msgEl.appendChild(btn);
}

function shouldUseProviderTts(overrideProviderId = null, overrideApiKey = null) {
  if (speech.muted) return false;
  const mode = settings.ttsMode || "auto";
  if (mode === "browser") return false;
  const provId = overrideProviderId || settings.provider;
  const key = cleanApiKey(overrideApiKey !== null ? overrideApiKey : getActiveApiKey());
  return Boolean(key && (provId === "xai" || provId === "openai"));
}

/**
 * Speak text with provider neural female Russian TTS (when available) or device voice,
 * driving live 3D visemes and facial expressions.
 */
async function speakAndAnimate(
  rawReply,
  {
    isUserEcho = false,
    providerId = null,
    apiKey = null,
    xaiVoice = null,
    openaiVoice = null,
  } = {}
) {
  clearTimeout(idleResetTimer);
  const session = ++activeSpeakSession;
  // Preserve any in-flight mobile unlock started by the current user gesture
  speech.cancel({ preserveUnlock: true });
  visemePlayer?.stop();

  const parsed = parseEmotionReply(rawReply);
  const cleanText = parsed.cleanText;
  if (!cleanText) return parsed;

  setAvatarEmotion(parsed.primaryEmotion, 1.0, { speed: 8.5, nod: !isUserEcho });

  const onFinish = () => {
    if (session !== activeSpeakSession) return;
    visemePlayer?.stop();
    scheduleIdleReturn(2200);
  };

  // Muted mode: animate visemes silently without TTS
  if (speech.muted) {
    visemePlayer?.start(cleanText, {
      rate: speech.rate,
      emotionCues: parsed.cues,
      onEmotionCue: (cue) => setAvatarEmotion(cue.emotion, 1.0, { speed: 7.5, nod: !!cue.nod }),
      onComplete: onFinish,
    });
    return parsed;
  }

  // 1. Try provider neural female Russian TTS (xAI / OpenAI) with pre-decoded audio lip-sync
  const activeProv = providerId || settings.provider;
  const activeKey = cleanApiKey(apiKey !== null ? apiKey : getActiveApiKey());
  if (shouldUseProviderTts(activeProv, activeKey)) {
    const prevPill = els.emotionPill.textContent;
    els.emotionPill.textContent = "Озвучка…";
    const ttsRes = await speech.speakWithProviderTTS(cleanText, {
      providerId: activeProv,
      apiKey: activeKey,
      xaiVoice: xaiVoice || settings.xaiVoice || "ara",
      openaiVoice: openaiVoice || settings.openaiVoice || "nova",
      onStart: (audioEl) => {
        if (session !== activeSpeakSession) return;
        els.emotionPill.textContent = EMOTION_LABELS_RU[parsed.primaryEmotion] || prevPill;
        visemePlayer?.startWithAudio(cleanText, audioEl, () => speech.getAudioLevel(), {
          emotionCues: parsed.cues,
          onEmotionCue: (cue) => setAvatarEmotion(cue.emotion, 1.0, { speed: 7.5, nod: !!cue.nod }),
          onComplete: onFinish,
        });
      },
      onEnd: onFinish,
      onError: (errMsg) => {
        if (session === activeSpeakSession && errMsg) showToast(errMsg, 4000);
      },
    });

    if (session !== activeSpeakSession) return parsed;
    if (ttsRes.ok) {
      return parsed;
    }

    els.emotionPill.textContent = EMOTION_LABELS_RU[parsed.primaryEmotion] || prevPill;

    // Audio is cached in speech._audioCache: let the user tap 🔊 for instant playback
    if (ttsRes.reason === "autoplay_blocked") {
      showToast("Звук заблокирован браузером — нажмите 🔊 на сообщении, чтобы прослушать.", 4800);
      scheduleIdleReturn(2600);
      return parsed;
    }
  }

  // 2. Device SpeechSynthesis fallback (mobile-safe chunking + watchdogs)
  if (visemePlayer) {
    visemePlayer.start(cleanText, {
      rate: speech.rate,
      emotionCues: parsed.cues,
      onEmotionCue: (cue) => setAvatarEmotion(cue.emotion, 1.0, { speed: 7.5, nod: !!cue.nod }),
      onComplete: onFinish,
    });
  }

  const browserRes = speech.speakBrowser(cleanText, {
    onBoundary: (charIndex) => {
      if (session === activeSpeakSession) visemePlayer?.syncToCharIndex(charIndex);
    },
    onEnd: onFinish,
    onError: (msg) => {
      if (session !== activeSpeakSession) return;
      visemePlayer?.setExternalEndControlled(false);
      if (msg) showToast(msg, 4600);
    },
  });

  if (browserRes.warning) {
    showToast(browserRes.warning, 4200);
  }

  if (browserRes.started && visemePlayer) {
    visemePlayer.setExternalEndControlled(true);
  }

  return parsed;
}

async function handleUserMessage(text) {
  const trimmed = (text || "").trim();
  if (!trimmed || isBusy) return;

  // Cancel any ongoing speech BEFORE unlocking so the new message interrupts cleanly
  // and unlock() is never aborted.
  activeSpeakSession++;
  speech.cancel();
  visemePlayer?.stop();
  speech.unlock();

  els.chatInput.value = "";
  appendMessage("user", trimmed);

  if (!isLiveApiMode()) {
    const emo = inferRussianEmotion(trimmed, "warm");
    speakAndAnimate(`[emotion:${emo}] ${trimmed}`, { isUserEcho: true });
    return;
  }

  // Live API dialogue mode
  setBusyUI(true);

  setAvatarEmotion("thinking", 1.0, { speed: 6.5 });
  avatar?.glance({ yaw: 0.13, pitch: 0.04, duration: 0.42 });

  conversation.push({ role: "user", content: trimmed });
  const recentMessages = conversation.slice(-14);

  const provId = settings.provider;
  const provLabel = (PROVIDERS[provId] || PROVIDERS.xai).label;
  const botEl = appendMessage("assistant", `Думаю (${provLabel})…`);
  botEl.classList.add("thinking");
  const botTextSpan = botEl.querySelector(".msg-text");

  let firstTokenSeen = false;
  currentAbortController = new AbortController();

  try {
    const res = await sendChatCompletion({
      providerId: provId,
      apiKey: getActiveApiKey(),
      model: settings.models[provId] || PROVIDERS[provId]?.defaultModel,
      customBaseUrl: settings.customBaseUrl,
      messages: recentMessages,
      systemPrompt: buildSystemPrompt(),
      signal: currentAbortController.signal,
      onModelFallback: (newModel) => {
        settings.models[provId] = newModel;
        saveSettings(settings);
        showToast(`Модель переключена на доступную: ${newModel}`, 3600);
      },
      onToken: (_delta, fullSoFar) => {
        botEl.classList.remove("thinking");
        const display = stripStreamingEmotionTags(fullSoFar);
        botTextSpan.textContent = display || "…";
        els.messages.scrollTop = els.messages.scrollHeight;
        if (!firstTokenSeen) {
          firstTokenSeen = true;
          const early = parseEmotionReply(fullSoFar);
          if (early.primaryEmotion) {
            setAvatarEmotion(early.primaryEmotion, 0.9, { speed: 7.0 });
          }
        }
      },
    });

    botEl.classList.remove("thinking");
    const rawFull = res.text || "";
    const parsed = parseEmotionReply(rawFull);
    const cleanText = parsed.cleanText || "…";
    botTextSpan.textContent = cleanText;
    attachReplayButton(botEl, rawFull || cleanText);
    els.messages.scrollTop = els.messages.scrollHeight;
    conversation.push({ role: "assistant", content: cleanText });

    // Release busy state before speaking so user can interrupt or send next message
    setBusyUI(false);
    currentAbortController = null;

    await speakAndAnimate(rawFull || cleanText);
  } catch (err) {
    conversation.pop();
    botEl.remove();
    setBusyUI(false);
    currentAbortController = null;
    if (err?.name !== "AbortError") {
      appendMessage("error", err?.message || "Произошла ошибка при запросе.");
      setAvatarEmotion("apologetic", 0.9, { speed: 7.0 });
      scheduleIdleReturn(3000);
    } else {
      setAvatarEmotion("warm", 0.6, { speed: 5.0 });
    }
  }
}

// --- Settings Modal ---
function setConnStatus(type, text) {
  if (!text) {
    els.connStatus.className = "conn-status hidden";
    els.connStatus.textContent = "";
    return;
  }
  els.connStatus.className = `conn-status ${type}`;
  els.connStatus.textContent = text;
}

function renderProviderVoiceOptions(provId) {
  const show = (provId === "xai" || provId === "openai") && els.ttsModeSelect.value !== "browser";
  els.providerVoiceField.classList.toggle("hidden", !show);
  if (!show) return;

  const list = provId === "openai" ? OPENAI_FEMALE_VOICES : XAI_FEMALE_VOICES;
  const selected = provId === "openai" ? settings.openaiVoice : settings.xaiVoice;
  els.providerVoiceSelect.innerHTML = "";
  for (const item of list) {
    const opt = document.createElement("option");
    opt.value = item.id;
    opt.textContent = item.label;
    if (item.id === selected) opt.selected = true;
    els.providerVoiceSelect.appendChild(opt);
  }
}

function renderProviderFields(provId, { keepTypedKey = false } = {}) {
  const prov = PROVIDERS[provId] || PROVIDERS.xai;
  els.corsNote.textContent = prov.corsNote;
  els.apiKeyInput.placeholder = prov.keyPlaceholder;
  if (!keepTypedKey) {
    els.apiKeyInput.value = settings.apiKeys[provId] || "";
  }
  els.modelInput.value = settings.models[provId] || prov.defaultModel;
  els.customUrlField.classList.toggle("hidden", provId !== "custom");
  els.customUrlInput.value = settings.customBaseUrl || "";
  renderProviderVoiceOptions(provId);
}

function populateVoiceList(voices, selectedURI) {
  els.voiceSelect.innerHTML = "";
  if (!voices.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Русский голос по умолчанию";
    els.voiceSelect.appendChild(opt);
    return;
  }
  for (const v of voices) {
    const opt = document.createElement("option");
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    if (v.voiceURI === selectedURI) opt.selected = true;
    els.voiceSelect.appendChild(opt);
  }
}

function applyModalToSettings() {
  const rawKey = cleanApiKey(els.apiKeyInput.value);
  let provId = els.providerSelect.value;

  const detected = detectProviderFromKey(rawKey);
  if (detected && provId !== "custom" && detected !== provId) {
    provId = detected;
    els.providerSelect.value = provId;
  }

  settings.provider = provId;
  settings.apiKeys[provId] = rawKey;
  settings.models[provId] = els.modelInput.value.trim() || PROVIDERS[provId].defaultModel;
  if (provId === "custom") {
    settings.customBaseUrl = els.customUrlInput.value.trim();
  }
  settings.ttsMode = els.ttsModeSelect.value === "browser" ? "browser" : "auto";
  if (provId === "xai" && els.providerVoiceSelect.value) {
    settings.xaiVoice = els.providerVoiceSelect.value;
  } else if (provId === "openai" && els.providerVoiceSelect.value) {
    settings.openaiVoice = els.providerVoiceSelect.value;
  }
  settings.voiceURI = els.voiceSelect.value;
  speech.setVoiceURI(settings.voiceURI);
  saveSettings(settings);
  updateModeUI();
  return provId;
}

function openSettings() {
  els.providerSelect.value = settings.provider;
  els.ttsModeSelect.value = settings.ttsMode || "auto";
  renderProviderFields(settings.provider);
  els.apiKeyInput.type = "password";
  els.toggleKeyBtn.textContent = "Показать";
  els.detectedProviderHint.classList.add("hidden");
  setConnStatus("", "");
  els.modal.classList.remove("hidden");
}

function closeSettings() {
  if (testAbortController) {
    try { testAbortController.abort(); } catch (_) {}
    testAbortController = null;
  }
  // Always save changes (including a pasted API key) when closing settings
  if (!els.modal.classList.contains("hidden")) {
    applyModalToSettings();
  }
  els.modal.classList.add("hidden");
}

// --- Voice Input (SpeechRecognition ru-RU) ---
const voiceInput = new VoiceInputManager({
  onInterim: (text) => {
    els.chatInput.value = text;
  },
  onResult: (text) => {
    els.chatInput.value = text;
    handleUserMessage(text);
  },
  onStateChange: (listening) => {
    els.micBtn.classList.toggle("listening", listening);
    if (listening) {
      setAvatarEmotion("interest", 0.9, { speed: 7.5 });
    } else if (!isBusy) {
      scheduleIdleReturn(1200);
    }
  },
  onError: (msg) => {
    showToast(msg, 4200);
  },
});

// --- Event Listeners ---
els.chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (isBusy) {
    if (currentAbortController) currentAbortController.abort();
    return;
  }
  handleUserMessage(els.chatInput.value);
});

els.chatInput.addEventListener("input", () => {
  if (isBusy || visemePlayer?.isPlaying) return;
  if (els.chatInput.value.trim().length > 0) {
    setAvatarEmotion("interest", 0.8, { speed: 6.0 });
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      if (!isBusy && !visemePlayer?.isPlaying) {
        setAvatarEmotion("warm", 0.55, { speed: 4.5 });
      }
    }, 2400);
  }
});

els.micBtn.addEventListener("click", () => {
  // Never call speech.unlock() right before starting mic recognition — on iOS it can
  // hijack the audio session and prevent SpeechRecognition from capturing audio.
  if (!voiceInput.listening) {
    activeSpeakSession++;
    speech.cancel();
    visemePlayer?.stop();
  }
  voiceInput.toggle();
});

els.demoChips.addEventListener("click", (e) => {
  const btn = e.target.closest(".chip");
  if (!btn || isBusy) return;
  const key = btn.dataset.sample;
  const sample = DEMO_SAMPLES[key];
  if (!sample) return;
  activeSpeakSession++;
  speech.cancel();
  visemePlayer?.stop();
  speech.unlock();
  const parsed = parseEmotionReply(sample);
  appendMessage("assistant", parsed.cleanText, { rawForReplay: sample });
  speakAndAnimate(sample);
});

els.muteBtn.addEventListener("click", () => {
  speech.setMuted(!speech.muted);
  settings.muted = speech.muted;
  saveSettings(settings);
  updateMuteUI();
  showToast(speech.muted ? "Звук выключен (мимика активна)" : "Звук включён", 2000);
});

els.settingsBtn.addEventListener("click", openSettings);
els.modePill.addEventListener("click", openSettings);
els.settingsClose.addEventListener("click", closeSettings);
els.modal.addEventListener("click", (e) => {
  if (e.target === els.modal) closeSettings();
});

els.providerSelect.addEventListener("change", () => {
  els.detectedProviderHint.classList.add("hidden");
  setConnStatus("", "");
  renderProviderFields(els.providerSelect.value);
});

els.ttsModeSelect.addEventListener("change", () => {
  renderProviderVoiceOptions(els.providerSelect.value);
});

els.apiKeyInput.addEventListener("input", () => {
  const cleaned = cleanApiKey(els.apiKeyInput.value);
  const detected = detectProviderFromKey(cleaned);
  if (detected && els.providerSelect.value !== "custom" && detected !== els.providerSelect.value) {
    els.providerSelect.value = detected;
    renderProviderFields(detected, { keepTypedKey: true });
    els.detectedProviderHint.textContent = `Определён провайдер: ${PROVIDERS[detected].label}`;
    els.detectedProviderHint.classList.remove("hidden");
  } else if (!cleaned) {
    els.detectedProviderHint.classList.add("hidden");
  }
});

els.toggleKeyBtn.addEventListener("click", () => {
  const isPwd = els.apiKeyInput.type === "password";
  els.apiKeyInput.type = isPwd ? "text" : "password";
  els.toggleKeyBtn.textContent = isPwd ? "Скрыть" : "Показать";
});

els.testConnBtn.addEventListener("click", async () => {
  const key = cleanApiKey(els.apiKeyInput.value);
  els.apiKeyInput.value = key;
  const provId = els.providerSelect.value;
  if (!key) {
    setConnStatus("error", "Сначала вставьте API-ключ.");
    return;
  }

  if (testAbortController) {
    try { testAbortController.abort(); } catch (_) {}
  }
  testAbortController = new AbortController();

  els.testConnBtn.disabled = true;
  setConnStatus("", `Проверяю подключение к ${PROVIDERS[provId].label}…`);

  const result = await testConnection({
    providerId: provId,
    apiKey: key,
    model: els.modelInput.value.trim() || PROVIDERS[provId].defaultModel,
    customBaseUrl: els.customUrlInput.value.trim(),
    signal: testAbortController.signal,
  });

  els.testConnBtn.disabled = false;
  testAbortController = null;

  if (result.ok) {
    els.modelInput.value = result.model;
    applyModalToSettings();
    const extra = result.fellBackTo ? ` (модель переключена на ${result.fellBackTo})` : "";
    setConnStatus(
      "ok",
      `Подключение работает! Модель: ${result.model}, ответ за ${result.latencyMs} мс${extra}. Настройки сохранены.`
    );
  } else {
    setConnStatus("error", result.error);
  }
});

els.testVoiceBtn.addEventListener("click", () => {
  activeSpeakSession++;
  speech.cancel();
  visemePlayer?.stop();
  speech.unlock();
  if (speech.muted) {
    speech.setMuted(false);
    settings.muted = false;
    saveSettings(settings);
    updateMuteUI();
  }
  speech.setVoiceURI(els.voiceSelect.value);
  const provId = els.providerSelect.value;
  const key = cleanApiKey(els.apiKeyInput.value);
  const xaiV = provId === "xai" ? els.providerVoiceSelect.value : settings.xaiVoice;
  const oaiV = provId === "openai" ? els.providerVoiceSelect.value : settings.openaiVoice;
  settings.ttsMode = els.ttsModeSelect.value === "browser" ? "browser" : "auto";
  speakAndAnimate(
    "[emotion:warm] Привет! Вот так звучит мой голос. [emotion:smile] Как тебе мимика?",
    { providerId: provId, apiKey: key, xaiVoice: xaiV, openaiVoice: oaiV }
  );
});

els.clearKeyBtn.addEventListener("click", () => {
  const provId = els.providerSelect.value;
  settings.apiKeys[provId] = "";
  els.apiKeyInput.value = "";
  els.detectedProviderHint.classList.add("hidden");
  setConnStatus("", "");
  saveSettings(settings);
  updateModeUI();
  showToast("API-ключ удалён. Включён демо-режим.");
});

els.saveSettingsBtn.addEventListener("click", () => {
  speech.unlock();
  const provId = applyModalToSettings();
  els.modal.classList.add("hidden");
  if (testAbortController) {
    try { testAbortController.abort(); } catch (_) {}
    testAbortController = null;
  }
  showToast(
    isLiveApiMode()
      ? `Подключён ${PROVIDERS[provId].label} (${settings.models[provId]})`
      : "Настройки сохранены (демо-режим)"
  );
});

speech.onVoicesChanged(populateVoiceList);
populateVoiceList(speech.voices, speech.selectedVoiceURI);
updateModeUI();
updateMuteUI();

document.addEventListener("visibilitychange", () => {
  if (!avatar) return;
  if (document.hidden) avatar.stopLiveLoop();
  else avatar.startLiveLoop();
});

// --- Initialize 3D Avatar ---
async function initAvatar() {
  try {
    const rect = els.stage.getBoundingClientRect();
    const w = Math.max(200, Math.round(rect.width));
    const h = Math.max(200, Math.round(rect.height));

    avatar = new AvatarController(els.canvas, {
      width: w,
      height: h,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    });

    await avatar.load(AVATAR_MODEL_URL, AVATAR_EXPRESSIONS_URL, (progress) => {
      const pct = Math.max(12, Math.round(progress * 100));
      els.loadingFill.style.width = `${pct}%`;
      els.loadingText.textContent = `Загрузка модели: ${pct}%`;
    });

    avatar.resize(w, h);
    avatar.setEmotion("warm", 0.7);
    avatar.startLiveLoop();

    visemePlayer = new VisemePlayer(avatar);

    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (cr && cr.width > 10 && cr.height > 10) {
        avatar.resize(Math.round(cr.width), Math.round(cr.height));
      }
    });
    ro.observe(els.stage);

    els.loadingOverlay.classList.add("hidden");

    appendMessage(
      "system",
      isLiveApiMode()
        ? `Готово к диалогу через ${PROVIDERS[settings.provider].label}. Напишите или надиктуйте сообщение.`
        : "Демо-режим: напишите любую фразу, и аватар произнесёт её, или нажмите на пример ниже. Для диалога с ИИ добавьте API-ключ в настройках (⚙)."
    );
  } catch (err) {
    console.error("Avatar init failed:", err);
    els.loadingText.textContent = "Не удалось загрузить 3D-модель. Проверьте поддержку 3D в браузере.";
  }
}

window.__avatarApp = {
  getAvatar: () => avatar,
  getSpeech: () => speech,
  getDebugState: () => avatar?.getDebugState() || null,
  getSettings: () => ({ ...settings }),
  isLiveApiMode,
  parseEmotionReply,
  buildVisemeTimeline,
  speakAndAnimate,
  openSettings,
  closeSettings,
};

initAvatar();
