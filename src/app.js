import { AvatarController } from "./avatar.js?v=20261227d";
import { VisemePlayer } from "./visemes.js?v=20261227d";
import {
  StreamingSentenceEmitter,
  buildSystemPrompt,
  parseEmotionReply,
  stripStreamingEmotionTags,
} from "./expressions.js?v=20261227d";
import { HandsFreeCallMic, SpeechManager } from "./speech.js?v=20261227d";
import {
  OPENAI_FEMALE_VOICES,
  PROVIDERS,
  XAI_FEMALE_VOICES,
  cleanApiKey,
  detectProviderFromKey,
  loadSettings,
  providerSupportsStt,
  saveSettings,
  sendChatCompletion,
  testConnection,
  transcribeAudio,
} from "./llm.js?v=20261227d";

// Keep 3D head asset paths centralized so swapping the head GLB is a one-line change
export const AVATAR_MODEL_URL = "./assets/ict_head.glb";
export const AVATAR_EXPRESSIONS_URL = "./data/expressions.json";

const DEMO_SAMPLES = {
  acceptance:
    "[emotion:thinking][action:brow.arch] Хм, интересный поворот. [emotion:confident][action:gesture.emphasis] Мы можем попробовать оба варианта — и сразу увидим, какой работает быстрее. [emotion:smile][action:smile.genuine] Посмотри, как чётко смыкаются губы на «м», «п» и «б».",
  irony:
    "[emotion:playful][action:eyes.wry] Серьёзно, ты хочешь уложить весь план в пять минут? [emotion:smile][action:smile.corner] Ладно, люблю смелые задачи — поехали.",
  empathy:
    "[emotion:empathy][action:brow.concern] Понимаю, день выдался непростым. [emotion:warm][action:eyes.soft] Не торопись, спокойно разберём всё по шагам.",
};

const els = {
  shell: document.querySelector(".call-shell"),
  stage: document.getElementById("avatar-stage"),
  canvas: document.getElementById("avatar-canvas"),
  loadingOverlay: document.getElementById("loading-overlay"),
  loadingFill: document.getElementById("loading-fill"),
  loadingText: document.getElementById("loading-text"),
  statusPill: document.getElementById("status-pill"),
  statusText: document.getElementById("status-text"),
  chatToggleBtn: document.getElementById("chat-toggle-btn"),
  chatBadge: document.getElementById("chat-badge"),
  settingsBtn: document.getElementById("settings-btn"),
  captionBox: document.getElementById("caption-box"),
  captionSpeaker: document.getElementById("caption-speaker"),
  captionText: document.getElementById("caption-text"),
  interruptHint: document.getElementById("interrupt-hint"),
  voiceMeter: document.getElementById("voice-meter"),
  voiceBars: Array.from(document.querySelectorAll("#voice-meter span")),
  idleControls: document.getElementById("idle-controls"),
  startCallBtn: document.getElementById("start-call-btn"),
  demoTryBtn: document.getElementById("demo-try-btn"),
  activeControls: document.getElementById("active-controls"),
  micMuteBtn: document.getElementById("mic-mute-btn"),
  iconMicOn: document.getElementById("icon-mic-on"),
  iconMicOff: document.getElementById("icon-mic-off"),
  micMuteLabel: document.getElementById("mic-mute-label"),
  endCallBtn: document.getElementById("end-call-btn"),
  speakerMuteBtn: document.getElementById("speaker-mute-btn"),
  iconSoundOn: document.getElementById("icon-sound-on"),
  iconSoundOff: document.getElementById("icon-sound-off"),
  speakerMuteLabel: document.getElementById("speaker-mute-label"),
  chatDrawer: document.getElementById("chat-drawer"),
  chatCloseBtn: document.getElementById("chat-close-btn"),
  messages: document.getElementById("messages"),
  demoChips: document.getElementById("demo-chips"),
  chatForm: document.getElementById("chat-form"),
  chatInput: document.getElementById("chat-input"),
  nokeyModal: document.getElementById("nokey-modal"),
  nokeyBackdrop: document.getElementById("nokey-backdrop"),
  nokeyClose: document.getElementById("nokey-close"),
  nokeyDemoBtn: document.getElementById("nokey-demo-btn"),
  nokeySettingsBtn: document.getElementById("nokey-settings-btn"),
  modal: document.getElementById("settings-modal"),
  settingsBackdrop: document.getElementById("settings-backdrop"),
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
let callActive = false;
let callState = "idle"; // 'idle' | 'listening' | 'thinking' | 'speaking'
let micMuted = false;
let wakeLock = null;

// Active turn / streaming / sentence playback state
let turnToken = 0;
let activeLlmAbort = null;
let activeSttAbort = null;
let activePrefetchAbort = null;
let speechQueue = [];
let drainingQueue = false;
let streamFinished = true;
let captionHideTimer = null;
let toastTimer = null;
let meterRafId = null;
let latestMicLevel = 0;

function hasActiveKey() {
  return Boolean(cleanApiKey(settings.apiKeys[settings.provider]));
}

function activeApiKey() {
  return cleanApiKey(settings.apiKeys[settings.provider]);
}

function shouldUseProviderTts() {
  if (settings.ttsMode === "browser") return false;
  if (!hasActiveKey()) return false;
  return settings.provider === "xai" || settings.provider === "openai";
}

function showToast(msg, durationMs = 3400) {
  els.toast.textContent = msg;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add("hidden");
  }, durationMs);
}

function showCaption(speaker, text, { autoHideMs = 0 } = {}) {
  clearTimeout(captionHideTimer);
  if (!text || !text.trim()) {
    els.captionBox.classList.add("hidden");
    return;
  }
  els.captionSpeaker.textContent = speaker || "";
  els.captionText.textContent = text.trim();
  els.captionBox.classList.remove("hidden");
  if (autoHideMs > 0) {
    captionHideTimer = setTimeout(() => {
      if (callState !== "speaking") {
        els.captionBox.classList.add("hidden");
      }
    }, autoHideMs);
  }
}

function appendChatMessage(role, text) {
  const div = document.createElement("div");
  div.className = `msg msg-${role}`;
  div.textContent = text;
  els.messages.appendChild(div);
  els.messages.scrollTop = els.messages.scrollHeight;
  if (els.chatDrawer.classList.contains("hidden") && role === "assistant") {
    els.chatBadge.classList.remove("hidden");
  }
  return div;
}

function setCallState(nextState) {
  callState = nextState;
  els.shell.dataset.callState = nextState;
  avatar?.setDialogueState?.(nextState);

  if (!callActive && nextState === "idle") {
    els.statusText.textContent = hasActiveKey() ? "Готова к звонку" : "Демо-режим";
  } else if (nextState === "listening") {
    els.statusText.textContent = micMuted ? "Микрофон выкл." : "Слушаю…";
  } else if (nextState === "thinking") {
    els.statusText.textContent = "Думает…";
  } else if (nextState === "speaking") {
    els.statusText.textContent = "Говорит…";
  }

  const showInterrupt = nextState === "speaking";
  els.interruptHint.classList.toggle("hidden", !showInterrupt);

  const showMeter = callActive && !micMuted && (nextState === "listening" || nextState === "speaking");
  els.voiceMeter.classList.toggle("hidden", !showMeter);
}

function updateControlsUI() {
  const hasKey = hasActiveKey();
  els.idleControls.classList.toggle("hidden", callActive);
  els.activeControls.classList.toggle("hidden", !callActive);
  els.demoTryBtn.classList.toggle("hidden", callActive || hasKey);
  els.demoChips.classList.toggle("hidden", hasKey);

  els.micMuteBtn.classList.toggle("is-muted", micMuted);
  els.iconMicOn.classList.toggle("hidden", micMuted);
  els.iconMicOff.classList.toggle("hidden", !micMuted);
  els.micMuteLabel.textContent = micMuted ? "Выкл." : "Микрофон";

  els.speakerMuteBtn.classList.toggle("is-muted", settings.muted);
  els.iconSoundOn.classList.toggle("hidden", settings.muted);
  els.iconSoundOff.classList.toggle("hidden", !settings.muted);
  els.speakerMuteLabel.textContent = settings.muted ? "Без звука" : "Звук";

  setCallState(callState);
}

// Live audio level meter (drives the 5 subtle bars during listening/speaking)
function startMeterLoop() {
  if (meterRafId !== null) return;
  const weights = [0.55, 0.85, 1.0, 0.8, 0.5];
  const tick = () => {
    const level =
      callState === "speaking"
        ? speech.getAudioLevel()
        : callState === "listening" && !micMuted
          ? latestMicLevel
          : 0;
    const t = performance.now() / 160;
    for (let i = 0; i < els.voiceBars.length; i++) {
      const wobble = 0.78 + 0.22 * Math.sin(t + i * 1.1);
      const h = Math.round(5 + Math.min(1, level * 1.45) * 16 * weights[i] * wobble);
      els.voiceBars[i].style.height = `${h}px`;
    }
    meterRafId = requestAnimationFrame(tick);
  };
  meterRafId = requestAnimationFrame(tick);
}

// Screen Wake Lock during active calls
async function acquireWakeLock() {
  try {
    if ("wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    }
  } catch (_) {
    // unsupported or battery saver
  }
}

async function releaseWakeLock() {
  try {
    if (wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (_) {
    wakeLock = null;
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && callActive) {
    acquireWakeLock();
  }
});

// Hands-free Call Microphone Manager
const callMic = new HandsFreeCallMic({
  onLevel: (lvl) => {
    latestMicLevel = lvl;
    if (callState === "listening" && !micMuted) {
      avatar?.setUserSpeechLevel?.(lvl);
    } else {
      avatar?.setUserSpeechLevel?.(0);
    }
  },
  onSpeechStart: () => {
    if (callActive && callState === "listening") {
      els.statusText.textContent = "Слушаю вас…";
    }
  },
  onInterimText: (interim) => {
    if (callActive && callState === "listening") {
      showCaption("Вы", interim);
    }
  },
  onBargeIn: () => {
    if (!callActive) return;
    interruptAssistant({ fromBargeIn: true });
  },
  onAudioUtterance: async (wavBlob) => {
    if (!callActive || micMuted) return;
    await handleRecordedUtterance(wavBlob);
  },
  onTextUtterance: async (text) => {
    if (!callActive || micMuted) return;
    const clean = (text || "").trim();
    if (!clean) return;
    await runAssistantTurn(clean);
  },
  onError: (msg) => {
    showToast(msg, 4800);
    if (callActive && !callMic.active) {
      endCall({ silentToast: true });
    }
  },
});

async function handleRecordedUtterance(wavBlob) {
  const myToken = ++turnToken;
  callMic.setProcessingTurn(true);
  setCallState("thinking");
  showCaption("Вы", "Распознаю речь…");

  activeSttAbort?.abort();
  activeSttAbort = new AbortController();

  try {
    const { text } = await transcribeAudio({
      providerId: settings.provider,
      apiKey: activeApiKey(),
      customBaseUrl: settings.customBaseUrl,
      audioBlob: wavBlob,
      language: "ru",
      signal: activeSttAbort.signal,
    });

    if (myToken !== turnToken || !callActive) return;

    const clean = (text || "").trim();
    // Ignore empty / punctuation-only / noise transcripts
    if (!clean || clean.replace(/[\s.,!?…-]+/g, "").length < 2) {
      showCaption("", "");
      callMic.setProcessingTurn(false);
      setCallState("listening");
      return;
    }

    await runAssistantTurn(clean, { existingToken: myToken });
  } catch (err) {
    if (err?.name === "AbortError" || myToken !== turnToken) return;

    // If custom OpenAI-compatible server doesn't support /audio/transcriptions, seamlessly switch to browser SpeechRecognition
    if (settings.provider === "custom" && (err?.status === 404 || err?.status === 405) && callMic.hasBrowserRecognition) {
      showToast("Сервер не поддерживает STT — переключаюсь на распознавание браузера.");
      callMic.setProcessingTurn(false);
      setCallState("listening");
      await callMic.switchToBrowserFallback();
      return;
    }

    showToast(err?.message || "Не удалось распознать речь. Попробуйте повторить.", 4200);
    showCaption("", "");
    if (callActive) {
      callMic.setProcessingTurn(false);
      setCallState("listening");
    }
  }
}

/**
 * Stop Jess mid-sentence (on voice barge-in or screen tap), clear queued sentences,
 * call avatar.interrupt(), and return immediately to listening.
 */
function interruptAssistant({ fromBargeIn = false } = {}) {
  turnToken++;
  activeLlmAbort?.abort();
  activeLlmAbort = null;
  activeSttAbort?.abort();
  activeSttAbort = null;
  activePrefetchAbort?.abort();
  activePrefetchAbort = null;

  speechQueue = [];
  drainingQueue = false;
  streamFinished = true;

  speech.cancel({ preserveUnlock: true });
  visemePlayer?.stop();
  avatar?.interrupt?.();

  callMic.setAvatarSpeaking(false);
  callMic.setProcessingTurn(false);

  if (callActive) {
    setCallState("listening");
    if (fromBargeIn) {
      showCaption("Вы", "Слушаю…", { autoHideMs: 1400 });
    } else {
      showCaption("", "");
    }
  } else {
    setCallState("idle");
    showCaption("", "");
  }
}

function applyEmotionAndActionCue(cue) {
  if (!cue || !avatar) return;
  if (cue.emotion) {
    avatar.setEmotion(cue.emotion, 1.0, { transitionSpeed: 8.5 });
  }
  if (cue.action) {
    avatar.playAction?.(cue.action);
  } else if (cue.nod) {
    avatar.playAction?.("nod");
  }
}

async function speakSingleSentence(parsed, myToken) {
  if (myToken !== turnToken) return;
  const { cleanText, cues } = parsed;
  if (!cleanText) return;

  setCallState("speaking");
  callMic.setAvatarSpeaking(true);
  showCaption("Джесс", cleanText);

  if (cues.length) {
    applyEmotionAndActionCue(cues[0]);
  }

  // Prefetch next sentence in queue while this one plays (zero inter-sentence gap)
  if (speechQueue.length > 0 && shouldUseProviderTts()) {
    const nextItem = speechQueue[0];
    if (nextItem?.cleanText) {
      activePrefetchAbort?.abort();
      activePrefetchAbort = new AbortController();
      speech.prefetchProviderTTS(nextItem.cleanText, {
        providerId: settings.provider,
        apiKey: activeApiKey(),
        xaiVoice: settings.xaiVoice,
        openaiVoice: settings.openaiVoice,
        signal: activePrefetchAbort.signal,
      });
    }
  }

  if (settings.muted) {
    // Visual-only lip-sync when speaker is muted
    await new Promise((resolve) => {
      visemePlayer?.start(cleanText, {
        rate: 1.0,
        emotionCues: cues,
        onEmotionCue: applyEmotionAndActionCue,
        onComplete: resolve,
      });
    });
    return;
  }

  if (shouldUseProviderTts()) {
    let playbackDoneResolve = null;
    const playbackDone = new Promise((r) => {
      playbackDoneResolve = r;
    });

    const res = await speech.speakWithProviderTTS(cleanText, {
      providerId: settings.provider,
      apiKey: activeApiKey(),
      xaiVoice: settings.xaiVoice,
      openaiVoice: settings.openaiVoice,
      onStart: (audioEl) => {
        if (myToken !== turnToken) return;
        visemePlayer?.startWithAudio(cleanText, audioEl, () => speech.getAudioLevel(), {
          emotionCues: cues,
          onEmotionCue: applyEmotionAndActionCue,
          audioWindow: speech.getAudioWindow(),
        });
      },
      onEnd: () => {
        visemePlayer?.stop();
        playbackDoneResolve?.();
      },
      onError: () => {
        visemePlayer?.stop();
        playbackDoneResolve?.();
      },
    });

    if (myToken !== turnToken) return;
    if (res.ok) {
      await playbackDone;
      return;
    }
    if (res.reason === "cancelled" || res.reason === "aborted") return;
    // Otherwise fall through to browser SpeechSynthesis fallback!
  }

  // Browser SpeechSynthesis fallback (with visual viseme timer fallback if no browser voice fires)
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      visemePlayer?.stop();
      resolve();
    };

    const br = speech.speakBrowser(cleanText, {
      onStart: () => {
        if (myToken !== turnToken) return finish();
        visemePlayer?.start(cleanText, {
          rate: 1.02,
          emotionCues: cues,
          onEmotionCue: applyEmotionAndActionCue,
        });
        visemePlayer?.setExternalEndControlled(true);
      },
      onBoundary: (charIndex) => {
        visemePlayer?.syncToCharIndex(charIndex);
      },
      onEnd: finish,
      onError: finish,
    });

    if (!br || !br.started) {
      visemePlayer?.start(cleanText, {
        rate: 1.02,
        emotionCues: cues,
        onEmotionCue: applyEmotionAndActionCue,
        onComplete: finish,
      });
    }
  });
}

async function drainSpeechQueue(myToken) {
  if (drainingQueue) return;
  drainingQueue = true;

  try {
    while (myToken === turnToken) {
      if (speechQueue.length > 0) {
        const nextParsed = speechQueue.shift();
        await speakSingleSentence(nextParsed, myToken);
        continue;
      }
      if (streamFinished) break;
      await new Promise((r) => setTimeout(r, 35));
    }
  } finally {
    drainingQueue = false;
    if (myToken === turnToken) {
      callMic.setAvatarSpeaking(false);
      callMic.setProcessingTurn(false);
      if (callActive) {
        setCallState("listening");
        showCaption("Джесс", els.captionText.textContent, { autoHideMs: 3200 });
      } else {
        setCallState("idle");
        showCaption("Джесс", els.captionText.textContent, { autoHideMs: 3500 });
      }
    }
  }
}

async function runAssistantTurn(userText, { existingToken = null } = {}) {
  const myToken = existingToken ?? ++turnToken;
  activeLlmAbort?.abort();
  activeLlmAbort = new AbortController();
  activePrefetchAbort?.abort();
  activePrefetchAbort = null;

  speech.cancel({ preserveUnlock: true });
  visemePlayer?.stop();
  speechQueue = [];
  drainingQueue = false;
  streamFinished = false;

  callMic.setProcessingTurn(true);
  setCallState("thinking");
  showCaption("Вы", userText);
  appendChatMessage("user", userText);

  if (!hasActiveKey()) {
    // Demo fallback if user typed in chat without a key
    const demoKey = /ирон|шут/i.test(userText)
      ? "irony"
      : /тяжел|груст|устал|плох/i.test(userText)
        ? "empathy"
        : "acceptance";
    const parsed = parseEmotionReply(DEMO_SAMPLES[demoKey]);
    appendChatMessage("assistant", parsed.cleanText);
    speechQueue.push(parsed);
    streamFinished = true;
    await drainSpeechQueue(myToken);
    return;
  }

  conversation.push({ role: "user", content: userText });
  if (conversation.length > 18) conversation.splice(0, conversation.length - 18);

  const assistantBubble = appendChatMessage("assistant", "…");
  const splitter = new StreamingSentenceEmitter();
  let rawReply = "";

  try {
    const res = await sendChatCompletion({
      providerId: settings.provider,
      apiKey: activeApiKey(),
      model: settings.models[settings.provider],
      customBaseUrl: settings.customBaseUrl,
      messages: conversation,
      systemPrompt: buildSystemPrompt(),
      stream: true,
      maxTokens: 320,
      signal: activeLlmAbort.signal,
      onToken: (_delta, fullRaw) => {
        if (myToken !== turnToken) return;
        rawReply = fullRaw;
        const visible = stripStreamingEmotionTags(fullRaw);
        if (visible) {
          assistantBubble.textContent = visible;
          els.messages.scrollTop = els.messages.scrollHeight;
        }

        const completed = splitter.pushFullRaw(fullRaw);
        if (completed.length) {
          for (const sent of completed) speechQueue.push(sent);
          drainSpeechQueue(myToken);
        }
      },
      onModelFallback: (fallbackModel) => {
        settings.models[settings.provider] = fallbackModel;
        saveSettings(settings);
        showToast(`Переключилась на модель ${fallbackModel}`, 2600);
      },
    });

    if (myToken !== turnToken) return;

    const finalRaw = res.text || rawReply;
    // Handle non-streaming fallback or final trailing sentence
    const more = splitter.pushFullRaw(finalRaw);
    const tail = splitter.flush();
    for (const s of [...more, ...tail]) speechQueue.push(s);

    const fullParsed = parseEmotionReply(finalRaw);
    assistantBubble.textContent = fullParsed.cleanText || "…";
    if (fullParsed.cleanText) {
      conversation.push({ role: "assistant", content: fullParsed.cleanText });
    }

    streamFinished = true;
    await drainSpeechQueue(myToken);
  } catch (err) {
    if (err?.name === "AbortError" || myToken !== turnToken) {
      if (assistantBubble.textContent === "…") assistantBubble.remove();
      return;
    }
    const errMsg = err?.message || "Ошибка связи с моделью.";
    assistantBubble.className = "msg msg-system";
    assistantBubble.textContent = errMsg;
    showToast(errMsg, 4600);
    streamFinished = true;
    callMic.setAvatarSpeaking(false);
    callMic.setProcessingTurn(false);
    setCallState(callActive ? "listening" : "idle");
  }
}

async function startCall() {
  // Synchronously unlock iOS audio inside user tap!
  speech.unlock();

  if (!hasActiveKey()) {
    openNoKeyModal();
    return;
  }

  const sttMode = providerSupportsStt(settings.provider, settings.customBaseUrl) ? "stt" : "browser";
  callActive = true;
  micMuted = false;
  updateControlsUI();
  setCallState("listening");
  showCaption("", "");

  const started = await callMic.start(sttMode);
  if (!started) {
    callActive = false;
    updateControlsUI();
    setCallState("idle");
    return;
  }

  acquireWakeLock();
  startMeterLoop();
}

function endCall({ silentToast = false } = {}) {
  callActive = false;
  micMuted = false;
  callMic.stop();
  interruptAssistant();
  releaseWakeLock();
  updateControlsUI();
  setCallState("idle");
  showCaption("", "");
  if (!silentToast) {
    showToast("Звонок завершён", 1800);
  }
}

async function runDemoSample(sampleKey = "acceptance") {
  speech.unlock();
  closeNoKeyModal();
  const raw = DEMO_SAMPLES[sampleKey] || DEMO_SAMPLES.acceptance;
  const parsed = parseEmotionReply(raw);
  const myToken = ++turnToken;
  speech.cancel({ preserveUnlock: true });
  visemePlayer?.stop();
  speechQueue = [parsed];
  drainingQueue = false;
  streamFinished = true;
  appendChatMessage("assistant", parsed.cleanText);
  await drainSpeechQueue(myToken);
}

// ------------------------------------------------------------------
// Modals & Settings UI
// ------------------------------------------------------------------

function openNoKeyModal() {
  els.nokeyModal.classList.remove("hidden");
}

function closeNoKeyModal() {
  els.nokeyModal.classList.add("hidden");
}

function populateVoiceSelect() {
  const voices = speech.voices || [];
  const ruVoices = voices.filter((v) => (v.lang || "").toLowerCase().startsWith("ru"));
  const list = ruVoices.length ? ruVoices : voices;

  els.voiceSelect.innerHTML = "";
  const autoOpt = document.createElement("option");
  autoOpt.value = "";
  autoOpt.textContent = ruVoices.length
    ? "Авто (лучший женский русский голос)"
    : "Авто (голос устройства)";
  els.voiceSelect.appendChild(autoOpt);

  for (const v of list) {
    const opt = document.createElement("option");
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    els.voiceSelect.appendChild(opt);
  }
  els.voiceSelect.value = settings.voiceURI || "";
}

function syncProviderFields() {
  const pid = els.providerSelect.value;
  const cfg = PROVIDERS[pid] || PROVIDERS.xai;
  els.corsNote.textContent = cfg.corsNote;
  els.customUrlField.classList.toggle("hidden", pid !== "custom");
  els.customUrlInput.value = settings.customBaseUrl || "";
  els.apiKeyInput.placeholder = cfg.keyPlaceholder || "API-ключ";
  els.apiKeyInput.value = settings.apiKeys[pid] || "";
  els.modelInput.value = settings.models[pid] || cfg.defaultModel;
  els.modelInput.placeholder = cfg.defaultModel;
  els.connStatus.classList.add("hidden");

  const useProvider = els.ttsModeSelect.value !== "browser" && (pid === "xai" || pid === "openai");
  els.providerVoiceField.classList.toggle("hidden", !useProvider);
  if (useProvider) {
    const list = pid === "xai" ? XAI_FEMALE_VOICES : OPENAI_FEMALE_VOICES;
    els.providerVoiceSelect.innerHTML = "";
    for (const v of list) {
      const opt = document.createElement("option");
      opt.value = v.id;
      opt.textContent = v.label;
      els.providerVoiceSelect.appendChild(opt);
    }
    els.providerVoiceSelect.value = pid === "xai" ? settings.xaiVoice : settings.openaiVoice;
  }

  els.ttsModeHint.textContent = useProvider
    ? "Для этого провайдера доступны и распознавание речи (STT), и живой женский голос (TTS)."
    : "Для этого провайдера используется распознавание браузера и голос устройства.";
}

function openSettingsModal() {
  closeNoKeyModal();
  els.providerSelect.value = settings.provider;
  els.ttsModeSelect.value = settings.ttsMode || "auto";
  populateVoiceSelect();
  syncProviderFields();
  els.modal.classList.remove("hidden");
}

function persistSettingsFromModal() {
  const pid = els.providerSelect.value;
  settings.provider = pid;
  settings.apiKeys[pid] = cleanApiKey(els.apiKeyInput.value);
  settings.models[pid] = (els.modelInput.value || PROVIDERS[pid].defaultModel).trim();
  settings.customBaseUrl = els.customUrlInput.value.trim();
  settings.ttsMode = els.ttsModeSelect.value;
  if (pid === "xai" && els.providerVoiceSelect.value) settings.xaiVoice = els.providerVoiceSelect.value;
  if (pid === "openai" && els.providerVoiceSelect.value) settings.openaiVoice = els.providerVoiceSelect.value;
  settings.voiceURI = els.voiceSelect.value;
  speech.setVoiceURI(settings.voiceURI);
  saveSettings(settings);
  updateControlsUI();
}

function closeSettingsModal({ persist = true } = {}) {
  if (persist) persistSettingsFromModal();
  els.modal.classList.add("hidden");
}

// ------------------------------------------------------------------
// Event Listeners
// ------------------------------------------------------------------

els.startCallBtn.addEventListener("click", () => startCall());
els.demoTryBtn.addEventListener("click", () => runDemoSample("acceptance"));
els.endCallBtn.addEventListener("click", () => endCall());

els.micMuteBtn.addEventListener("click", () => {
  micMuted = !micMuted;
  callMic.setMuted(micMuted);
  updateControlsUI();
});

els.speakerMuteBtn.addEventListener("click", () => {
  settings.muted = !settings.muted;
  speech.setMuted(settings.muted);
  saveSettings(settings);
  updateControlsUI();
});

// Tapping avatar canvas or caption during speaking/thinking interrupts Jess immediately
els.canvas.addEventListener("click", () => {
  if (callState === "speaking" || callState === "thinking") {
    interruptAssistant({ fromBargeIn: false });
  }
});
els.captionBox.addEventListener("click", () => {
  if (callState === "speaking" || callState === "thinking") {
    interruptAssistant({ fromBargeIn: false });
  }
});

// Top bar & Drawer
els.statusPill.addEventListener("click", () => {
  if (!callActive) openSettingsModal();
});

els.chatToggleBtn.addEventListener("click", () => {
  const hidden = els.chatDrawer.classList.toggle("hidden");
  if (!hidden) {
    els.chatBadge.classList.add("hidden");
    els.chatInput.focus();
  }
});

els.chatCloseBtn.addEventListener("click", () => {
  els.chatDrawer.classList.add("hidden");
});

els.settingsBtn.addEventListener("click", () => openSettingsModal());

els.chatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  speech.unlock();
  const text = els.chatInput.value.trim();
  if (!text) return;
  els.chatInput.value = "";
  await runAssistantTurn(text);
});

els.demoChips.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-demo]");
  if (!btn) return;
  runDemoSample(btn.dataset.demo);
});

// No-key modal
els.nokeyClose.addEventListener("click", closeNoKeyModal);
els.nokeyBackdrop.addEventListener("click", closeNoKeyModal);
els.nokeySettingsBtn.addEventListener("click", openSettingsModal);
els.nokeyDemoBtn.addEventListener("click", () => runDemoSample("acceptance"));

// Settings modal
els.settingsClose.addEventListener("click", () => closeSettingsModal({ persist: true }));
els.settingsBackdrop.addEventListener("click", () => closeSettingsModal({ persist: true }));
els.saveSettingsBtn.addEventListener("click", () => {
  closeSettingsModal({ persist: true });
  showToast("Настройки сохранены");
});

els.providerSelect.addEventListener("change", () => {
  settings.provider = els.providerSelect.value;
  syncProviderFields();
});

els.ttsModeSelect.addEventListener("change", () => {
  settings.ttsMode = els.ttsModeSelect.value;
  syncProviderFields();
});

els.apiKeyInput.addEventListener("input", () => {
  const detected = detectProviderFromKey(els.apiKeyInput.value);
  if (detected && detected !== els.providerSelect.value) {
    els.providerSelect.value = detected;
    settings.provider = detected;
    settings.apiKeys[detected] = cleanApiKey(els.apiKeyInput.value);
    syncProviderFields();
    els.apiKeyInput.value = settings.apiKeys[detected];
    els.detectedProviderHint.textContent = `Определён провайдер: ${PROVIDERS[detected].label}`;
    els.detectedProviderHint.classList.remove("hidden");
  } else {
    els.detectedProviderHint.classList.add("hidden");
  }
});

els.toggleKeyBtn.addEventListener("click", () => {
  const isPass = els.apiKeyInput.type === "password";
  els.apiKeyInput.type = isPass ? "text" : "password";
  els.toggleKeyBtn.textContent = isPass ? "Скрыть" : "Показать";
});

els.clearKeyBtn.addEventListener("click", () => {
  const pid = els.providerSelect.value;
  settings.apiKeys[pid] = "";
  els.apiKeyInput.value = "";
  saveSettings(settings);
  updateControlsUI();
  showToast("Ключ очищен");
});

els.testConnBtn.addEventListener("click", async () => {
  persistSettingsFromModal();
  const pid = els.providerSelect.value;
  els.connStatus.className = "hint";
  els.connStatus.textContent = "Проверяю подключение…";
  els.connStatus.classList.remove("hidden");
  els.testConnBtn.disabled = true;
  try {
    const res = await testConnection({
      providerId: pid,
      apiKey: settings.apiKeys[pid],
      model: settings.models[pid],
      customBaseUrl: settings.customBaseUrl,
    });
    if (res.ok) {
      if (res.fellBackTo) {
        settings.models[pid] = res.fellBackTo;
        els.modelInput.value = res.fellBackTo;
        saveSettings(settings);
      }
      els.connStatus.className = "hint hint-ok";
      els.connStatus.textContent = `Подключено (${res.model}, ${res.latencyMs} мс)`;
    } else {
      els.connStatus.className = "hint hint-err";
      els.connStatus.textContent = res.error;
    }
  } finally {
    els.testConnBtn.disabled = false;
  }
});

els.testVoiceBtn.addEventListener("click", () => {
  speech.unlock();
  persistSettingsFromModal();
  const sample = parseEmotionReply("[emotion:smile][action:smile.genuine] Привет! Я Джесс, готова к разговору.");
  const myToken = ++turnToken;
  speechQueue = [sample];
  drainingQueue = false;
  streamFinished = true;
  drainSpeechQueue(myToken);
});

speech.onVoicesChanged(() => populateVoiceSelect());

// ------------------------------------------------------------------
// Boot 3D Avatar
// ------------------------------------------------------------------

async function init() {
  updateControlsUI();
  startMeterLoop();

  const rect = els.stage.getBoundingClientRect();
  avatar = new AvatarController(els.canvas, {
    width: Math.max(320, Math.round(rect.width)),
    height: Math.max(320, Math.round(rect.height)),
  });
  visemePlayer = new VisemePlayer(avatar);

  // Expose debug handle for automated verification & future rig integration
  window.__avatarApp = {
    getState: () => ({
      callActive,
      callState,
      micMuted,
      muted: settings.muted,
      provider: settings.provider,
      hasKey: hasActiveKey(),
      micMode: callMic.mode,
      avatar: avatar?.getDebugState?.() || null,
      conversationLength: conversation.length,
    }),
    avatar,
    speech,
    callMic,
  };

  const ro = new ResizeObserver(() => {
    const r = els.stage.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      avatar.resize(Math.round(r.width), Math.round(r.height));
    }
  });
  ro.observe(els.stage);

  try {
    await avatar.load(AVATAR_MODEL_URL, AVATAR_EXPRESSIONS_URL, (p) => {
      els.loadingFill.style.width = `${Math.max(15, Math.round(p * 100))}%`;
    });
    avatar.startLiveLoop();
    avatar.setDialogueState?.("idle");
    els.loadingOverlay.classList.add("hidden");
  } catch (err) {
    els.loadingText.textContent = "Не удалось загрузить 3D-модель. Обновите страницу.";
    console.error("Avatar load failed:", err);
  }
}

init();
