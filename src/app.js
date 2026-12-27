import { AvatarController } from "./avatar.js";
import { VisemePlayer, buildVisemeTimeline } from "./visemes.js";
import {
  EMOTION_LABELS_RU,
  buildSystemPrompt,
  inferRussianEmotion,
  parseEmotionReply,
  stripStreamingEmotionTags,
} from "./expressions.js";
import { SpeechManager, VoiceInputManager } from "./speech.js";
import { PROVIDERS, loadSettings, saveSettings, sendChatCompletion } from "./llm.js";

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
  modal: document.getElementById("settings-modal"),
  settingsClose: document.getElementById("settings-close"),
  providerSelect: document.getElementById("provider-select"),
  corsNote: document.getElementById("cors-note"),
  customUrlField: document.getElementById("custom-url-field"),
  customUrlInput: document.getElementById("custom-url-input"),
  apiKeyInput: document.getElementById("api-key-input"),
  toggleKeyBtn: document.getElementById("toggle-key-btn"),
  modelInput: document.getElementById("model-input"),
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

function showToast(msg, ms = 3200) {
  els.toast.textContent = msg;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), ms);
}

function getActiveApiKey() {
  return (settings.apiKeys?.[settings.provider] || "").trim();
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

function updateModeUI() {
  const live = isLiveApiMode();
  const prov = PROVIDERS[settings.provider] || PROVIDERS.xai;
  els.modePill.classList.toggle("live", live);
  els.modeLabel.textContent = live ? prov.label : "Демо-режим";
  els.demoChips.classList.toggle("hidden", live);
  els.chatInput.placeholder = live
    ? "Напишите сообщение…"
    : "Напишите фразу — аватар произнесёт её…";
}

function updateMuteUI() {
  els.iconSoundOn.classList.toggle("hidden", speech.muted);
  els.iconSoundOff.classList.toggle("hidden", !speech.muted);
}

function appendMessage(role, text) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.textContent = text;
  els.messages.appendChild(div);
  els.messages.scrollTop = els.messages.scrollHeight;
  return div;
}

function speakAndAnimate(rawReply, { isUserEcho = false } = {}) {
  clearTimeout(idleResetTimer);
  speech.cancel();
  visemePlayer?.stop();

  const parsed = parseEmotionReply(rawReply);
  const cleanText = parsed.cleanText;
  if (!cleanText) return parsed;

  // Apply opening emotion immediately
  setAvatarEmotion(parsed.primaryEmotion, 1.0, { speed: 8.5, nod: !isUserEcho });

  const onFinish = () => {
    visemePlayer?.stop();
    scheduleIdleReturn(2200);
  };

  if (visemePlayer) {
    visemePlayer.start(cleanText, {
      rate: speech.rate,
      emotionCues: parsed.cues,
      onEmotionCue: (cue) => {
        setAvatarEmotion(cue.emotion, 1.0, { speed: 7.5, nod: !!cue.nod });
      },
      onComplete: onFinish,
    });
  }

  const startedTts = speech.speak(cleanText, {
    onBoundary: (charIndex) => {
      visemePlayer?.syncToCharIndex(charIndex);
    },
    onEnd: onFinish,
    onError: () => {
      // Keep viseme timer running even if TTS fails
      visemePlayer?.setExternalEndControlled(false);
    },
  });

  if (startedTts && visemePlayer) {
    // Let speechSynthesis onend stop visemes, with a safety timeout slightly past estimated duration
    visemePlayer.setExternalEndControlled(true);
  }

  return parsed;
}

async function handleUserMessage(text) {
  const trimmed = (text || "").trim();
  if (!trimmed || isBusy) return;

  els.chatInput.value = "";
  appendMessage("user", trimmed);

  if (!isLiveApiMode()) {
    // Demo mode: avatar speaks whatever text the user typed with matching emotion
    const emo = inferRussianEmotion(trimmed, "warm");
    speakAndAnimate(`[emotion:${emo}] ${trimmed}`, { isUserEcho: true });
    return;
  }

  // Live API dialogue mode
  isBusy = true;
  els.sendBtn.disabled = true;
  speech.cancel();
  visemePlayer?.stop();

  // Thinking expression + occasional brief thoughtful glance
  setAvatarEmotion("thinking", 1.0, { speed: 6.5 });
  avatar?.glance({ yaw: 0.13, pitch: 0.04, duration: 0.42 });

  conversation.push({ role: "user", content: trimmed });
  // Keep recent context compact
  const recentMessages = conversation.slice(-14);

  const botEl = appendMessage("assistant", "…");
  let firstTokenSeen = false;
  currentAbortController = new AbortController();

  try {
    const provId = settings.provider;
    const rawFull = await sendChatCompletion({
      providerId: provId,
      apiKey: getActiveApiKey(),
      model: settings.models[provId] || PROVIDERS[provId]?.defaultModel,
      customBaseUrl: settings.customBaseUrl,
      messages: recentMessages,
      systemPrompt: buildSystemPrompt(),
      signal: currentAbortController.signal,
      onToken: (_delta, fullSoFar) => {
        const display = stripStreamingEmotionTags(fullSoFar);
        botEl.textContent = display || "…";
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

    const parsed = parseEmotionReply(rawFull);
    const cleanText = parsed.cleanText || "…";
    botEl.textContent = cleanText;
    els.messages.scrollTop = els.messages.scrollHeight;
    conversation.push({ role: "assistant", content: cleanText });

    speakAndAnimate(rawFull);
  } catch (err) {
    conversation.pop(); // remove failed user turn from history
    botEl.remove();
    if (err?.name !== "AbortError") {
      appendMessage("error", err?.message || "Произошла ошибка при запросе к API.");
      setAvatarEmotion("apologetic", 0.9, { speed: 7.0 });
      scheduleIdleReturn(3000);
    }
  } finally {
    isBusy = false;
    els.sendBtn.disabled = false;
    currentAbortController = null;
  }
}

// --- Settings Modal ---
function renderProviderFields(provId) {
  const prov = PROVIDERS[provId] || PROVIDERS.xai;
  els.corsNote.textContent = prov.corsNote;
  els.apiKeyInput.placeholder = prov.keyPlaceholder;
  els.apiKeyInput.value = settings.apiKeys[provId] || "";
  els.modelInput.value = settings.models[provId] || prov.defaultModel;
  els.customUrlField.classList.toggle("hidden", provId !== "custom");
  els.customUrlInput.value = settings.customBaseUrl || "";
}

function populateVoiceList(voices, selectedURI) {
  els.voiceSelect.innerHTML = "";
  if (!voices.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Системные голоса не обнаружены";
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

function openSettings() {
  els.providerSelect.value = settings.provider;
  renderProviderFields(settings.provider);
  els.apiKeyInput.type = "password";
  els.toggleKeyBtn.textContent = "Показать";
  els.modal.classList.remove("hidden");
}

function closeSettings() {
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
  voiceInput.toggle();
});

els.demoChips.addEventListener("click", (e) => {
  const btn = e.target.closest(".chip");
  if (!btn || isBusy) return;
  const key = btn.dataset.sample;
  const sample = DEMO_SAMPLES[key];
  if (!sample) return;
  const parsed = parseEmotionReply(sample);
  appendMessage("assistant", parsed.cleanText);
  speakAndAnimate(sample);
});

els.muteBtn.addEventListener("click", () => {
  speech.setMuted(!speech.muted);
  settings.muted = speech.muted;
  saveSettings(settings);
  updateMuteUI();
  showToast(speech.muted ? "Звук выключен (мимика активна)" : "Звук включён", 1800);
});

els.settingsBtn.addEventListener("click", openSettings);
els.modePill.addEventListener("click", openSettings);
els.settingsClose.addEventListener("click", closeSettings);
els.modal.addEventListener("click", (e) => {
  if (e.target === els.modal) closeSettings();
});

els.providerSelect.addEventListener("change", () => {
  renderProviderFields(els.providerSelect.value);
});

els.toggleKeyBtn.addEventListener("click", () => {
  const isPwd = els.apiKeyInput.type === "password";
  els.apiKeyInput.type = isPwd ? "text" : "password";
  els.toggleKeyBtn.textContent = isPwd ? "Скрыть" : "Показать";
});

els.testVoiceBtn.addEventListener("click", () => {
  speech.setVoiceURI(els.voiceSelect.value);
  speakAndAnimate("[emotion:warm] Привет! Вот так звучит выбранный голос. [emotion:smile] Как тебе мимика?");
});

els.clearKeyBtn.addEventListener("click", () => {
  const provId = els.providerSelect.value;
  settings.apiKeys[provId] = "";
  els.apiKeyInput.value = "";
  saveSettings(settings);
  updateModeUI();
  showToast("API-ключ удалён. Включён демо-режим.");
});

els.saveSettingsBtn.addEventListener("click", () => {
  const provId = els.providerSelect.value;
  settings.provider = provId;
  settings.apiKeys[provId] = els.apiKeyInput.value.trim();
  settings.models[provId] = els.modelInput.value.trim() || PROVIDERS[provId].defaultModel;
  if (provId === "custom") {
    settings.customBaseUrl = els.customUrlInput.value.trim();
  }
  settings.voiceURI = els.voiceSelect.value;
  speech.setVoiceURI(settings.voiceURI);
  saveSettings(settings);
  updateModeUI();
  closeSettings();
  showToast(
    isLiveApiMode()
      ? `Подключён ${PROVIDERS[provId].label} (${settings.models[provId]})`
      : "Настройки сохранены (демо-режим)"
  );
});

speech.onVoicesChanged(populateVoiceList);
updateModeUI();
updateMuteUI();

// Pause rendering when tab is hidden (saves mobile battery)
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

    await avatar.load("./assets/ict_head.glb", "./data/expressions.json", (progress) => {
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
    els.loadingText.textContent = "Не удалось загрузить 3D-модель. Проверьте WebGL в браузере.";
  }
}

// Expose helpers for automated testing & diagnostics
window.__avatarApp = {
  getAvatar: () => avatar,
  getDebugState: () => avatar?.getDebugState() || null,
  isLiveApiMode,
  parseEmotionReply,
  buildVisemeTimeline,
  speakAndAnimate,
  openSettings,
  closeSettings,
};

initAvatar();
