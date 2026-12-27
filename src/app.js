import { AvatarController } from "./avatar.js?v=20261228d";
import { VisemePlayer } from "./visemes.js?v=20261228d";
import {
  StreamingSentenceEmitter,
  buildSystemPrompt,
  parseEmotionReply,
  stripStreamingEmotionTags,
} from "./expressions.js?v=20261228d";
import { HandsFreeCallMic, SpeechManager } from "./speech.js?v=20261228d";
import {
  OPENAI_FEMALE_VOICES,
  PROVIDERS,
  XAI_FEMALE_VOICES,
  cleanApiKey,
  detectProviderFromKey,
  isLikelySttHallucination,
  loadSettings,
  providerSupportsStt,
  saveSettings,
  sendChatCompletion,
  testConnection,
  transcribeAudio,
} from "./llm.js?v=20261228d";

// Keep 3D head asset paths centralized so swapping the head GLB is a one-line change
export const AVATAR_MODEL_URL = "./assets/jess_v12";
export const AVATAR_EXPRESSIONS_URL = "./assets/jess_v4/manifest.json";

const CALL_GREETING_RAW = "[emotion:smile][action:smile.genuine] Привет! Я на связи, слушаю тебя.";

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
  audioUnlockBtn: document.getElementById("audio-unlock-btn"),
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
  voiceBargeInToggle: document.getElementById("voice-bargein-toggle"),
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
let callStarting = false;
let callState = "idle"; // 'idle' | 'listening' | 'thinking' | 'speaking'
let micMuted = false;
let userRecording = false;
let wakeLock = null;

// Active turn / streaming / sentence playback state
let turnToken = 0;
let activeDrainToken = 0;
let activeLlmAbort = null;
let activeSttAbort = null;
let activePrefetchAbort = null;
let speechQueue = [];
let streamFinished = true;
let consecutiveSttFailures = 0;
let blockedAudioItem = null;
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
  const safeText = stripStreamingEmotionTags(text || "");
  if (!safeText) {
    els.captionBox.classList.add("hidden");
    return;
  }
  els.captionSpeaker.textContent = speaker || "";
  els.captionText.textContent = safeText;
  els.captionBox.classList.remove("hidden");
  if (autoHideMs > 0) {
    captionHideTimer = setTimeout(() => {
      if (callState !== "speaking") {
        els.captionBox.classList.add("hidden");
      }
    }, autoHideMs);
  }
}

function showBlockedAudioPrompt(parsed) {
  blockedAudioItem = parsed;
  els.audioUnlockBtn?.classList.remove("hidden");
}

function hideBlockedAudioPrompt() {
  blockedAudioItem = null;
  els.audioUnlockBtn?.classList.add("hidden");
}

function appendChatMessage(role, text) {
  const div = document.createElement("div");
  div.className = `msg msg-${role}`;
  div.textContent = stripStreamingEmotionTags(text || "") || text;
  els.messages.appendChild(div);
  els.messages.scrollTop = els.messages.scrollHeight;
  if (els.chatDrawer.classList.contains("hidden") && role === "assistant") {
    els.chatBadge.classList.remove("hidden");
  }
  return div;
}

function updateInterruptHint() {
  if (callState === "speaking") {
    const canVoiceBarge = Boolean(settings.voiceBargeIn) && callMic.mode === "stt";
    els.interruptHint.textContent = canVoiceBarge
      ? "Нажмите на экран или начните говорить, чтобы перебить"
      : "Нажмите на экран, чтобы перебить";
    els.interruptHint.classList.remove("hidden");
  } else if (callActive && callState === "listening" && !micMuted && userRecording) {
    els.interruptHint.textContent = "Нажмите на экран, чтобы отправить сразу";
    els.interruptHint.classList.remove("hidden");
  } else {
    els.interruptHint.classList.add("hidden");
  }
}

function setCallState(nextState) {
  callState = nextState;
  els.shell.dataset.callState = nextState;
  avatar?.setDialogueState?.(nextState);

  if (!callActive && nextState === "idle") {
    els.statusText.textContent = hasActiveKey() ? "Готова к звонку" : "Демо-режим";
  } else if (nextState === "listening") {
    els.statusText.textContent = micMuted ? "Микрофон выкл." : userRecording ? "Слушаю вас…" : "Слушаю…";
  } else if (nextState === "thinking") {
    els.statusText.textContent = "Думает…";
  } else if (nextState === "speaking") {
    els.statusText.textContent = "Говорит…";
  }

  updateInterruptHint();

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
        ? (speech.getAudioLevel() ?? 0)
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

function handleReturnFromBackground() {
  if (!callActive) return;
  acquireWakeLock();
  speech.setCallMode(true);
  callMic.ensureActive();
  if (callState === "speaking") {
    speech.recoverPlaybackIfStalled();
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && callActive) {
    handleReturnFromBackground();
  }
});
window.addEventListener("pageshow", () => {
  if (callActive) handleReturnFromBackground();
});

// Hands-free Call Microphone Manager
const callMic = new HandsFreeCallMic({
  voiceBargeIn: Boolean(settings.voiceBargeIn),
  getPlaybackLevel: () => speech.getAudioLevel(),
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
  onRecordingChange: (rec) => {
    userRecording = Boolean(rec);
    if (callActive && callState === "listening") {
      els.statusText.textContent = micMuted ? "Микрофон выкл." : userRecording ? "Слушаю вас…" : "Слушаю…";
      updateInterruptHint();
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
    if (!clean || isLikelySttHallucination(clean)) return;
    await runAssistantTurn(clean);
  },
  onStatusWarning: (msg) => {
    showToast(msg, 3600);
    updateInterruptHint();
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
  userRecording = false;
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

    consecutiveSttFailures = 0;
    const clean = (text || "").trim();
    // Ignore empty / punctuation-only / noise / Whisper silence hallucinations
    if (!clean || clean.replace(/[\s.,!?…-]+/g, "").length < 2 || isLikelySttHallucination(clean)) {
      showCaption("", "");
      callMic.setProcessingTurn(false);
      setCallState("listening");
      return;
    }

    await runAssistantTurn(clean, { existingToken: myToken });
  } catch (err) {
    if (err?.name === "AbortError" || myToken !== turnToken) return;

    consecutiveSttFailures++;
    const unsupportedEndpoint = err?.status === 404 || err?.status === 405 || err?.status === 501;

    // On unsupported STT endpoint or repeated STT failures on ANY provider, switch to browser SpeechRecognition if available
    if ((unsupportedEndpoint || consecutiveSttFailures >= 2) && callMic.hasBrowserRecognition) {
      showToast(
        unsupportedEndpoint
          ? "Провайдер не поддерживает STT — переключаюсь на распознавание браузера."
          : "Не удалось распознать речь через сервер — переключаюсь на распознавание браузера.",
        4500
      );
      showCaption("", "");
      callMic.setProcessingTurn(false);
      setCallState("listening");
      await callMic.switchToBrowserFallback();
      updateInterruptHint();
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
  activeDrainToken = 0;
  activeLlmAbort?.abort();
  activeLlmAbort = null;
  activeSttAbort?.abort();
  activeSttAbort = null;
  activePrefetchAbort?.abort();
  activePrefetchAbort = null;

  speechQueue = [];
  streamFinished = true;
  hideBlockedAudioPrompt();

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

function prefetchUpcomingSentences() {
  if (!shouldUseProviderTts() || !speechQueue.length) return;
  if (!activePrefetchAbort || activePrefetchAbort.signal.aborted) {
    activePrefetchAbort = new AbortController();
  }
  const count = Math.min(2, speechQueue.length);
  for (let i = 0; i < count; i++) {
    const nextClean = stripStreamingEmotionTags(speechQueue[i]?.cleanText || "");
    if (!nextClean) continue;
    speech.prefetchProviderTTS(nextClean, {
      providerId: settings.provider,
      apiKey: activeApiKey(),
      xaiVoice: settings.xaiVoice,
      openaiVoice: settings.openaiVoice,
      signal: activePrefetchAbort.signal,
    });
  }
}

function applyEmotionAndActionCue(cue) {
  if (!cue || !avatar) return;
  if (cue.emotion) {
    avatar.setEmotion(cue.emotion, 1.0, { transitionSpeed: 8.5 });
  }
  if (cue.action) {
    avatar.playAction?.(cue.action, { source: cue.explicit ? "cue" : "inference" });
  } else if (cue.nod) {
    avatar.playAction?.("nod", { source: "inference" });
  }
}

async function speakSingleSentence(parsed, myToken) {
  if (myToken !== turnToken) return;
  const cleanText = stripStreamingEmotionTags(parsed?.cleanText || "");
  const cues = parsed?.cues || [];
  if (!cleanText) return;

  setCallState("speaking");
  callMic.setAvatarSpeaking(true);
  showCaption("Джесс", cleanText);

  if (cues.length) {
    applyEmotionAndActionCue(cues[0]);
  }
  // The first cue already played above; do not restart it when audio begins.
  let skipInitialCue = cues.length > 0;
  const onTimedCue = (cue) => {
    if (skipInitialCue && cue === cues[0]) {
      skipInitialCue = false;
      return;
    }
    skipInitialCue = false;
    applyEmotionAndActionCue(cue);
  };

  // Prefetch upcoming sentences immediately so inter-sentence gap stays ~0.2-0.4s
  prefetchUpcomingSentences();

  if (settings.muted) {
    // Visual-only lip-sync when speaker is muted
    await new Promise((resolve) => {
      visemePlayer?.start(cleanText, {
        rate: 1.0,
        emotionCues: cues,
        onEmotionCue: onTimedCue,
        onComplete: resolve,
        onStop: resolve,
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
        window.__sentenceTimings = window.__sentenceTimings || [];
        window.__sentenceTimings.push({ ev: 'start', tMs: Math.round(performance.now()), text: cleanText.slice(0, 28), dur: +(audioEl?.duration || 0).toFixed(3) });
        hideBlockedAudioPrompt();
        visemePlayer?.startWithAudio(cleanText, audioEl, () => speech.getAudioLevel(), {
          emotionCues: cues,
          onEmotionCue: onTimedCue,
          audioWindow: speech.getAudioWindow(),
          audioEnvelope: speech.getAudioEnvelope(),
          envelopeFps: speech.getAudioEnvelopeFps(),
        });
      },
      onEnd: () => {
        window.__sentenceTimings = window.__sentenceTimings || [];
        window.__sentenceTimings.push({ ev: 'end', tMs: Math.round(performance.now()), text: cleanText.slice(0, 28) });
        if (myToken === turnToken) {
          visemePlayer?.stop();
        }
        playbackDoneResolve?.();
      },
      onError: () => {
        if (myToken === turnToken) {
          visemePlayer?.stop();
        }
        playbackDoneResolve?.();
      },
    });

    if (myToken !== turnToken) return;
    if (res.ok) {
      await playbackDone;
      return;
    }
    if (res.reason === "cancelled" || res.reason === "aborted") return;
    if (res.reason === "autoplay_blocked") {
      showBlockedAudioPrompt({ ...parsed, cleanText });
      showToast("Браузер заблокировал автовоспроизведение — нажмите кнопку на экране, чтобы услышать Джесс.", 4200);
      return;
    }
    // Otherwise fall through to browser SpeechSynthesis fallback!
  }

  // Browser SpeechSynthesis fallback (with visual viseme timer fallback if no browser voice fires)
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (myToken === turnToken) {
        visemePlayer?.stop();
      }
      resolve();
    };

    const br = speech.speakBrowser(cleanText, {
      onStart: () => {
        if (myToken !== turnToken) return finish();
        hideBlockedAudioPrompt();
        visemePlayer?.start(cleanText, {
          rate: 1.02,
          emotionCues: cues,
          onEmotionCue: onTimedCue,
        });
        visemePlayer?.setExternalEndControlled(true);
      },
      onBoundary: (charIndex) => {
        if (myToken === turnToken) {
          visemePlayer?.syncToCharIndex(charIndex);
        }
      },
      onEnd: finish,
      onError: (msg, meta) => {
        if (myToken === turnToken && meta?.blocked) {
          showBlockedAudioPrompt({ ...parsed, cleanText });
        } else if (myToken === turnToken && msg) {
          showToast(msg, 3600);
        }
        finish();
      },
    });

    if (!br || !br.started) {
      visemePlayer?.start(cleanText, {
        rate: 1.02,
        emotionCues: cues,
        onEmotionCue: onTimedCue,
        onComplete: finish,
      });
    }
  });
}

async function drainSpeechQueue(myToken) {
  if (myToken !== turnToken) return;
  if (activeDrainToken === myToken) return;
  activeDrainToken = myToken;

  try {
    while (myToken === turnToken) {
      if (speechQueue.length > 0) {
        const nextParsed = speechQueue.shift();
        await speakSingleSentence(nextParsed, myToken);
        if (myToken === turnToken && speechQueue.length > 0) {
          await new Promise((r) => setTimeout(r, 35));
        }
        continue;
      }
      if (streamFinished) break;
      await new Promise((r) => setTimeout(r, 35));
    }
  } finally {
    // Only clear activeDrainToken if THIS drain still owns it (prevents an interrupted old turn from clobbering a new turn)
    if (activeDrainToken === myToken) {
      activeDrainToken = 0;
    }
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
  activeDrainToken = 0;
  activeLlmAbort?.abort();
  activeLlmAbort = new AbortController();
  activePrefetchAbort?.abort();
  activePrefetchAbort = null;

  hideBlockedAudioPrompt();
  speech.cancel({ preserveUnlock: true });
  visemePlayer?.stop();
  speechQueue = [];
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
      maxTokens: 1536,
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
          prefetchUpcomingSentences();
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
  if (callActive || callStarting) return;
  if (!hasActiveKey()) {
    speech.unlock();
    openNoKeyModal();
    return;
  }
  callStarting = true;

  const sttMode = providerSupportsStt(settings.provider, settings.customBaseUrl) ? "stt" : "browser";

  // Synchronously set play-and-record, unlock playback, and create/resume capture AudioContext INSIDE the user tap!
  speech.setCallMode(true);
  speech.unlock();
  if (sttMode === "stt") {
    callMic.prepareAudioContext();
  }

  callActive = true;
  micMuted = false;
  userRecording = false;
  consecutiveSttFailures = 0;
  hideBlockedAudioPrompt();
  callMic.setVoiceBargeIn(Boolean(settings.voiceBargeIn));

  updateControlsUI();
  setCallState("listening");
  showCaption("", "");

  let started = false;
  try {
    started = await callMic.start(sttMode);
  } finally {
    callStarting = false;
  }
  if (!callActive) {
    // User ended call while microphone permission dialog was pending -> release stream cleanly
    callMic.stop();
    speech.setCallMode(false);
    return;
  }
  if (!started) {
    callActive = false;
    speech.setCallMode(false);
    updateControlsUI();
    setCallState("idle");
    return;
  }

  acquireWakeLock();
  startMeterLoop();

  // Brief greeting on connect so the user immediately hears that the call & audio work
  if (callActive) {
    const greeting = parseEmotionReply(CALL_GREETING_RAW);
    const myToken = ++turnToken;
    activeDrainToken = 0;
    speechQueue = [greeting];
    streamFinished = true;
    callMic.setProcessingTurn(true);
    appendChatMessage("assistant", greeting.cleanText);
    drainSpeechQueue(myToken);
  }
}

function endCall({ silentToast = false } = {}) {
  callActive = false;
  micMuted = false;
  userRecording = false;
  consecutiveSttFailures = 0;
  hideBlockedAudioPrompt();
  callMic.stop();
  interruptAssistant();
  speech.setCallMode(false);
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
  hideBlockedAudioPrompt();
  const raw = DEMO_SAMPLES[sampleKey] || DEMO_SAMPLES.acceptance;
  const parsed = parseEmotionReply(raw);
  const myToken = ++turnToken;
  activeDrainToken = 0;
  speech.cancel({ preserveUnlock: true });
  visemePlayer?.stop();
  speechQueue = [parsed];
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
  if (els.voiceBargeInToggle) {
    els.voiceBargeInToggle.checked = Boolean(settings.voiceBargeIn);
  }
  populateVoiceSelect();
  syncProviderFields();
  els.modal.classList.remove("hidden");
}

function persistSettingsFromModal() {
  const prevProvider = settings.provider;
  const prevCustomUrl = settings.customBaseUrl;
  const prevTtsMode = settings.ttsMode;
  const prevXaiVoice = settings.xaiVoice;
  const prevOpenaiVoice = settings.openaiVoice;

  const pid = els.providerSelect.value;
  settings.provider = pid;
  settings.apiKeys[pid] = cleanApiKey(els.apiKeyInput.value);
  settings.models[pid] = (els.modelInput.value || PROVIDERS[pid].defaultModel).trim();
  settings.customBaseUrl = els.customUrlInput.value.trim();
  settings.ttsMode = els.ttsModeSelect.value;
  if (pid === "xai" && els.providerVoiceSelect.value) settings.xaiVoice = els.providerVoiceSelect.value;
  if (pid === "openai" && els.providerVoiceSelect.value) settings.openaiVoice = els.providerVoiceSelect.value;
  settings.voiceURI = els.voiceSelect.value;
  if (els.voiceBargeInToggle) {
    settings.voiceBargeIn = Boolean(els.voiceBargeInToggle.checked);
  }

  speech.setVoiceURI(settings.voiceURI);
  callMic.setVoiceBargeIn(Boolean(settings.voiceBargeIn));
  saveSettings(settings);

  // Apply mid-call settings changes sanely without breaking the active call
  if (callActive) {
    if (!hasActiveKey()) {
      endCall({ silentToast: true });
      showToast("API-ключ очищен — звонок завершён.");
      return;
    }

    const voiceOrTtsChanged =
      prevProvider !== settings.provider ||
      prevTtsMode !== settings.ttsMode ||
      prevXaiVoice !== settings.xaiVoice ||
      prevOpenaiVoice !== settings.openaiVoice;
    if (voiceOrTtsChanged) {
      activePrefetchAbort?.abort();
      activePrefetchAbort = null;
    }

    const providerOrUrlChanged = prevProvider !== settings.provider || prevCustomUrl !== settings.customBaseUrl;
    if (providerOrUrlChanged) {
      consecutiveSttFailures = 0;
      const desiredSttMode = providerSupportsStt(settings.provider, settings.customBaseUrl) ? "stt" : "browser";
      if (desiredSttMode !== callMic.mode) {
        if (desiredSttMode === "browser") {
          callMic.switchToBrowserFallback();
        } else {
          callMic.prepareAudioContext();
          callMic.start("stt");
        }
      }
    }
  }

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

els.audioUnlockBtn?.addEventListener("click", () => {
  speech.unlock();
  const item = blockedAudioItem;
  hideBlockedAudioPrompt();
  if (item) {
    const myToken = ++turnToken;
    activeDrainToken = 0;
    speechQueue = [item];
    streamFinished = true;
    drainSpeechQueue(myToken);
  }
});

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

// Tapping avatar canvas or caption:
// - during speaking/thinking: interrupts Jess immediately
// - during listening (while speaking): flushes & sends utterance immediately
function handleStageTap() {
  if (callState === "speaking" || callState === "thinking") {
    interruptAssistant({ fromBargeIn: false });
  } else if (callActive && callState === "listening" && !micMuted) {
    callMic.flushUtteranceNow();
  }
}
els.canvas.addEventListener("click", handleStageTap);
els.captionBox.addEventListener("click", handleStageTap);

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
  if (callActive && pid === settings.provider) {
    endCall({ silentToast: true });
    showToast("Ключ очищен — звонок завершён");
  } else {
    updateControlsUI();
    showToast("Ключ очищен");
  }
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
  activeDrainToken = 0;
  speechQueue = [sample];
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
      voiceBargeIn: Boolean(settings.voiceBargeIn),
      userRecording,
      activeDrainToken,
      consecutiveSttFailures,
      audioSessionType: navigator.audioSession?.type ?? null,
      avatar: avatar?.getDebugState?.() || null,
      conversationLength: conversation.length,
    }),
    avatar,
    speech,
    callMic,
    visemePlayer,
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
