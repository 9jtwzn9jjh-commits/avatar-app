/**
 * Russian Speech Synthesis (provider neural TTS + browser SpeechSynthesis fallback)
 * and Speech Recognition (mic input) with iOS Safari / Android Chrome hardening.
 *
 * Key iOS fixes:
 * - Plays neural TTS audio directly from <audio> (NEVER via createMediaElementSource,
 *   which goes silent on iOS when AudioContext is suspended/interrupted).
 * - Computes lip-sync loudness envelope separately via decodeAudioData() and reads
 *   it by audioEl.currentTime.
 * - Sets navigator.audioSession.type = "playback" when supported so the iPhone silent
 *   switch doesn't mute TTS.
 * - Caches fetched neural audio so tapping Replay plays synchronously inside the tap
 *   even if initial autoplay was blocked.
 * - Never lets cancel() abort an in-flight audio/speechSynthesis unlock.
 */

const FEMALE_RU_HINTS = [
  "milena", "katya", "alena", "irina", "svetlana", "elena", "anna", "maria",
  "natalia", "tatyana", "olga", "darina", "oksana", "polina", "victoria",
  "ekaterina", "daria", "alina", "ksenia", "yulia", "sofia", "vera", "lyudmila",
  "милена", "катя", "алёна", "алена", "ирина", "светлана", "елена", "анна",
  "мария", "наталья", "татьяна", "ольга", "дарина", "оксана", "полина", "виктория",
  "екатерина", "дарья", "алина", "ксения", "юлия", "софия", "вера",
  "google русский", "yandex", "siri", "female", "woman", "женск",
];

const MALE_HINTS = [
  "yuri", "pavel", "dmitry", "dmitri", "maxim", "alex", "sergey", "ivan", "boris",
  "nikolai", "andrey", "oleg", "anton", "roman", "victor", "mikhail", "vladimir",
  "юрий", "павел", "дмитрий", "максим", "алекс", "сергей", "иван", "борис",
  "николай", "андрей", "олег", "антон", "роман", "виктор", "михаил", "владимир",
  "male", "man", "мужск",
];

// Tiny valid silent PCM WAV for synchronous mobile <audio> unlock on user tap
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

const TTS_TIMEOUT_MS = 25000;
const ENVELOPE_FPS = 50;
const MAX_AUDIO_CACHE = 20;

export function scoreRussianFemaleVoice(voice) {
  const lang = (voice.lang || "").toLowerCase();
  const name = (voice.name || "").toLowerCase();
  const uri = (voice.voiceURI || "").toLowerCase();
  const full = `${name} ${uri}`;

  let score = 0;
  if (lang === "ru-ru" || lang === "ru_ru") score += 100;
  else if (lang.startsWith("ru")) score += 80;
  else return -100;

  if (FEMALE_RU_HINTS.some((h) => full.includes(h))) score += 60;
  if (MALE_HINTS.some((h) => full.includes(h))) score -= 90;
  if (full.includes("enhanced") || full.includes("premium") || full.includes("natural") || full.includes("neural") || full.includes("online")) {
    score += 35;
  }
  if (full.includes("milena") || full.includes("милена")) score += 20;
  if (full.includes("svetlana") || full.includes("светлана")) score += 25;
  if (full.includes("google русский")) score += 15;
  if (voice.localService === false) score += 10;

  return score;
}

function setAudioSessionType(type) {
  try {
    if (typeof navigator !== "undefined" && navigator.audioSession) {
      navigator.audioSession.type = type;
    }
  } catch (_) {
    // ignore unsupported browsers/modes
  }
}

/**
 * Split long Russian text into <= maxLen chunks at sentence/clause boundaries
 * to avoid Android Chrome and iOS Safari SpeechSynthesis silent cutoffs.
 */
function splitIntoChunks(text, maxLen = 175) {
  const clean = (text || "").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [{ text: clean, charOffset: 0 }];

  const chunks = [];
  let offset = 0;
  while (offset < clean.length) {
    while (offset < clean.length && /\s/.test(clean[offset])) offset++;
    if (offset >= clean.length) break;

    const remaining = clean.length - offset;
    if (remaining <= maxLen) {
      chunks.push({ text: clean.slice(offset).trim(), charOffset: offset });
      break;
    }

    const slice = clean.slice(offset, offset + maxLen);
    let cut = -1;
    const sentMatch = slice.match(/^(.+[.!?…])\s+/);
    if (sentMatch && sentMatch[1].length >= 40) {
      cut = sentMatch[1].length;
    }
    if (cut < 0) {
      const clauseIdx = Math.max(slice.lastIndexOf(", "), slice.lastIndexOf("; "), slice.lastIndexOf(" — "));
      if (clauseIdx >= 40) cut = clauseIdx + 1;
    }
    if (cut < 0) {
      const spaceIdx = slice.lastIndexOf(" ");
      cut = spaceIdx >= 30 ? spaceIdx : maxLen;
    }

    const piece = clean.slice(offset, offset + cut).trim();
    if (piece) chunks.push({ text: piece, charOffset: offset });
    offset += cut;
  }
  return chunks;
}

/**
 * Compute a compact normalized RMS loudness envelope [0..1] at ENVELOPE_FPS
 * from decoded PCM AudioBuffer (completely separate from <audio> playback).
 */
function computeEnvelopeFromAudioBuffer(audioBuffer, fps = ENVELOPE_FPS) {
  const sampleRate = audioBuffer.sampleRate || 24000;
  const totalSamples = audioBuffer.length || 0;
  if (!totalSamples) return null;

  const hop = Math.max(1, Math.round(sampleRate / fps));
  const numFrames = Math.ceil(totalSamples / hop);
  const env = new Float32Array(numFrames);
  const ch0 = audioBuffer.getChannelData(0);

  let peak = 0;
  for (let f = 0; f < numFrames; f++) {
    const start = f * hop;
    const end = Math.min(totalSamples, start + hop);
    let sum = 0;
    for (let i = start; i < end; i++) {
      const s = ch0[i];
      sum += s * s;
    }
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    env[f] = rms;
    if (rms > peak) peak = rms;
  }

  // Normalize relative to speech peak with gentle noise floor
  const normScale = peak > 0.04 ? 1 / Math.max(0.14, peak * 0.85) : 5.2;
  for (let f = 0; f < numFrames; f++) {
    const v = Math.max(0, env[f] - 0.012) * normScale;
    env[f] = Math.min(1, v);
  }
  return env;
}

export class SpeechManager {
  constructor() {
    this.supported = typeof window !== "undefined" && "speechSynthesis" in window;
    this.voices = [];
    this.selectedVoiceURI = "";
    this.muted = false;
    this.rate = 1.0;
    this._onVoicesChangedCallbacks = [];
    this._activeUtterances = [];
    this._speakToken = 0;
    this._unlocked = false;
    this._unlockingAudio = false;
    this._unlockingUtterance = false;
    this._chromeWatchdog = null;
    this._startWatchdog = null;
    this._pendingDelayTimer = null;

    // Direct HTMLAudioElement playback (never routed through createMediaElementSource)
    this._audioEl = null;
    this._decodeCtx = null;
    this._currentEnvelope = null;
    this._currentEnvelopeFps = ENVELOPE_FPS;
    this._ttsAbort = null;

    // LRU cache of fetched provider audio for instant Replay / autoplay-blocked recovery
    this._audioCache = new Map();

    if (this.supported) {
      this._refreshVoices();
      window.speechSynthesis.addEventListener?.("voiceschanged", () => this._refreshVoices());
      if ("onvoiceschanged" in window.speechSynthesis) {
        window.speechSynthesis.onvoiceschanged = () => this._refreshVoices();
      }
      for (const delay of [150, 500, 1500, 3500]) {
        setTimeout(() => this._refreshVoices(), delay);
      }
    }
  }

  _ensureAudioElement() {
    if (this._audioEl || typeof document === "undefined") return this._audioEl;
    const el = document.createElement("audio");
    el.setAttribute("playsinline", "");
    el.setAttribute("webkit-playsinline", "");
    el.preload = "auto";
    this._audioEl = el;
    return el;
  }

  async _decodeEnvelope(arrayBuffer) {
    if (typeof window === "undefined" || !arrayBuffer || arrayBuffer.byteLength < 64) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      if (!this._decodeCtx) {
        this._decodeCtx = new AudioCtx();
      }
      const copy = arrayBuffer.slice(0);
      const decoded = await new Promise((resolve, reject) => {
        const res = this._decodeCtx.decodeAudioData(copy, resolve, reject);
        if (res && typeof res.then === "function") {
          res.then(resolve, reject);
        }
      });
      return computeEnvelopeFromAudioBuffer(decoded, ENVELOPE_FPS);
    } catch (_) {
      return null;
    }
  }

  _cacheKey(providerId, voiceId, text) {
    return `${providerId}:${voiceId}:${text}`;
  }

  _putCache(key, entry) {
    if (this._audioCache.has(key)) {
      const old = this._audioCache.get(key);
      if (old?.blobUrl && old.blobUrl !== entry.blobUrl) {
        try { URL.revokeObjectURL(old.blobUrl); } catch (_) {}
      }
      this._audioCache.delete(key);
    }
    this._audioCache.set(key, entry);
    while (this._audioCache.size > MAX_AUDIO_CACHE) {
      const oldestKey = this._audioCache.keys().next().value;
      const oldest = this._audioCache.get(oldestKey);
      this._audioCache.delete(oldestKey);
      if (oldest?.blobUrl && this._audioEl?.src !== oldest.blobUrl) {
        try { URL.revokeObjectURL(oldest.blobUrl); } catch (_) {}
      }
    }
  }

  /**
   * Real-time normalized loudness level [0..1] for lip-sync, read from
   * the pre-decoded RMS envelope by audioEl.currentTime (zero Web Audio routing).
   */
  getAudioLevel() {
    if (!this._currentEnvelope || !this._audioEl || this._audioEl.paused) {
      return null;
    }
    const idx = Math.floor(Math.max(0, this._audioEl.currentTime || 0) * this._currentEnvelopeFps);
    if (idx < 0 || idx >= this._currentEnvelope.length) return 0;
    return this._currentEnvelope[idx];
  }

  /**
   * MUST be called synchronously inside a user tap/click/submit handler
   * (AFTER any cancel() of prior speech) so iOS Safari and Android Chrome allow
   * audio & speechSynthesis after async fetch().
   */
  unlock() {
    setAudioSessionType("playback");

    // 1. Unlock persistent <audio> element once with silent WAV
    try {
      const el = this._ensureAudioElement();
      if (el && !this._unlocked && el.paused) {
        this._unlockingAudio = true;
        el.src = SILENT_WAV_DATA_URI;
        el.volume = 0;
        const p = el.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            this._unlockingAudio = false;
            if (el.src === SILENT_WAV_DATA_URI) {
              el.pause();
            }
            el.volume = 1;
          }).catch(() => {
            this._unlockingAudio = false;
            el.volume = 1;
          });
        } else {
          this._unlockingAudio = false;
          el.volume = 1;
        }
      }
    } catch (_) {
      this._unlockingAudio = false;
    }

    // 2. Unlock speechSynthesis on iOS Safari / Android Chrome
    if (this.supported) {
      try {
        window.speechSynthesis.resume();
        if (!this._unlocked && !window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
          this._unlockingUtterance = true;
          const silent = new SpeechSynthesisUtterance("");
          silent.lang = "ru-RU";
          silent.volume = 0;
          silent.onend = () => { this._unlockingUtterance = false; };
          silent.onerror = () => { this._unlockingUtterance = false; };
          window.speechSynthesis.speak(silent);
          setTimeout(() => { this._unlockingUtterance = false; }, 600);
        }
      } catch (_) {
        this._unlockingUtterance = false;
      }
    }

    this._unlocked = true;
  }

  _refreshVoices() {
    if (!this.supported) return;
    let raw = [];
    try {
      raw = window.speechSynthesis.getVoices() || [];
    } catch (_) {
      return;
    }
    if (!raw.length) return;

    this.voices = [...raw].sort((a, b) => {
      const sa = scoreRussianFemaleVoice(a);
      const sb = scoreRussianFemaleVoice(b);
      if (sa !== sb) return sb - sa;
      return (a.name || "").localeCompare(b.name || "");
    });

    if (!this.selectedVoiceURI || !this.voices.some((v) => v.voiceURI === this.selectedVoiceURI)) {
      const best = this.pickBestFemaleRussianVoice();
      this.selectedVoiceURI = best ? best.voiceURI : "";
    }

    for (const cb of this._onVoicesChangedCallbacks) {
      cb(this.voices, this.selectedVoiceURI);
    }
  }

  onVoicesChanged(cb) {
    this._onVoicesChangedCallbacks.push(cb);
    if (this.voices.length) cb(this.voices, this.selectedVoiceURI);
  }

  hasRussianVoice() {
    return this.voices.some((v) => (v.lang || "").toLowerCase().startsWith("ru"));
  }

  pickBestFemaleRussianVoice() {
    if (!this.voices.length) return null;
    const ruVoices = this.voices.filter((v) => (v.lang || "").toLowerCase().startsWith("ru"));
    if (ruVoices.length) return ruVoices[0];
    return this.voices[0];
  }

  getSelectedVoice() {
    if (!this.voices.length) this._refreshVoices();
    if (this.selectedVoiceURI) {
      const match = this.voices.find((v) => v.voiceURI === this.selectedVoiceURI);
      if (match) return match;
    }
    return this.pickBestFemaleRussianVoice();
  }

  setVoiceURI(uri) {
    this.selectedVoiceURI = uri || "";
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (this.muted) this.cancel();
  }

  _clearTimers() {
    clearInterval(this._chromeWatchdog);
    this._chromeWatchdog = null;
    clearTimeout(this._startWatchdog);
    this._startWatchdog = null;
    clearTimeout(this._pendingDelayTimer);
    this._pendingDelayTimer = null;
  }

  /**
   * Cancel active TTS/audio playback without undoing an in-flight unlock().
   */
  cancel({ preserveUnlock = false } = {}) {
    this._speakToken++;
    this._clearTimers();
    this._currentEnvelope = null;

    if (this._ttsAbort) {
      try { this._ttsAbort.abort(); } catch (_) {}
      this._ttsAbort = null;
    }

    if (this._audioEl) {
      const isUnlockAudio = this._unlockingAudio || this._audioEl.src === SILENT_WAV_DATA_URI;
      if (!isUnlockAudio) {
        try {
          this._audioEl.onended = null;
          this._audioEl.onerror = null;
          this._audioEl.onplay = null;
          this._audioEl.pause();
          this._audioEl.currentTime = 0;
        } catch (_) {}
      }
    }

    if (this.supported) {
      const hasRealUtterances = this._activeUtterances.length > 0;
      const shouldCancelSynth =
        hasRealUtterances ||
        (!preserveUnlock && !this._unlockingUtterance && (window.speechSynthesis.speaking || window.speechSynthesis.pending));
      if (shouldCancelSynth) {
        try {
          window.speechSynthesis.cancel();
        } catch (_) {}
      }
    }
    this._activeUtterances = [];
  }

  _playAudioEntry(entry, token, { onStart, onEnd, onError }) {
    setAudioSessionType("playback");
    const el = this._ensureAudioElement();
    this._unlockingAudio = false;
    this._currentEnvelope = entry.envelope || null;
    this._currentEnvelopeFps = entry.envelopeFps || ENVELOPE_FPS;

    return new Promise((resolve) => {
      let settled = false;
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        if (token === this._speakToken) {
          this._currentEnvelope = null;
          onEnd?.();
        }
      };

      el.onplay = () => {
        if (token !== this._speakToken) return;
        if (!settled) {
          settled = true;
          onStart?.(el);
          resolve({ ok: true, audioEl: el });
        }
      };
      el.onended = () => {
        done();
      };
      el.onerror = () => {
        if (token !== this._speakToken) return;
        if (!settled) {
          settled = true;
          this._currentEnvelope = null;
          resolve({ ok: false, reason: "audio_decode_error" });
        } else {
          onError?.("Ошибка воспроизведения аудио.");
          done();
        }
      };

      el.volume = 1;
      el.src = entry.blobUrl;
      el.currentTime = 0;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            if (token !== this._speakToken) {
              try { el.pause(); } catch (_) {}
              if (!settled) {
                settled = true;
                resolve({ ok: false, reason: "cancelled" });
              }
              return;
            }
            if (!settled) {
              settled = true;
              onStart?.(el);
              resolve({ ok: true, audioEl: el });
            }
          })
          .catch((err) => {
            if (!settled) {
              settled = true;
              this._currentEnvelope = null;
              resolve({
                ok: false,
                reason: err?.name === "NotAllowedError" ? "autoplay_blocked" : "play_failed",
              });
            }
          });
      }
    });
  }

  async _fetchTtsAudio({ providerId, apiKey, voiceId, text, signal }) {
    const cleanKey = apiKey.trim();
    if (providerId === "xai") {
      return await fetch("https://api.x.ai/v1/tts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cleanKey}`,
        },
        body: JSON.stringify({
          text,
          voice_id: voiceId || "ara",
          language: "ru",
        }),
        signal,
      });
    }

    if (providerId === "openai") {
      const doOpenAiTts = (ttsModel) =>
        fetch("https://api.openai.com/v1/audio/speech", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cleanKey}`,
          },
          body: JSON.stringify({
            model: ttsModel,
            voice: voiceId || "nova",
            input: text,
            response_format: "mp3",
          }),
          signal,
        });

      // gpt-4o-mini-tts supports all listed voices (nova, shimmer, coral, sage) with higher quality
      let resp = await doOpenAiTts("gpt-4o-mini-tts");
      if (!resp.ok && (resp.status === 404 || resp.status === 400)) {
        resp = await doOpenAiTts("tts-1");
      }
      return resp;
    }

    return null;
  }

  /**
   * Fetch (or reuse cached) provider neural female Russian TTS (xAI /v1/tts or OpenAI /v1/audio/speech)
   * and play directly through <audio> with pre-decoded loudness envelope for lip-sync.
   */
  async speakWithProviderTTS(
    text,
    { providerId, apiKey, xaiVoice = "ara", openaiVoice = "nova", onStart, onEnd, onError } = {}
  ) {
    const clean = (text || "").trim();
    if (!clean || this.muted || !apiKey) return { ok: false, reason: "skipped" };
    if (providerId !== "xai" && providerId !== "openai") return { ok: false, reason: "unsupported" };

    const voiceId = providerId === "xai" ? (xaiVoice || "ara") : (openaiVoice || "nova");
    const cacheKey = this._cacheKey(providerId, voiceId, clean);
    const token = ++this._speakToken;
    this._clearTimers();

    // Instant replay path: if audio is already cached, call play() synchronously inside the tap!
    if (this._audioCache.has(cacheKey)) {
      const cached = this._audioCache.get(cacheKey);
      return await this._playAudioEntry(cached, token, { onStart, onEnd, onError });
    }

    const abortCtrl = new AbortController();
    this._ttsAbort = abortCtrl;
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      abortCtrl.abort();
    }, TTS_TIMEOUT_MS);

    let resp;
    try {
      resp = await this._fetchTtsAudio({
        providerId,
        apiKey,
        voiceId,
        text: clean,
        signal: abortCtrl.signal,
      });
    } catch (err) {
      clearTimeout(timeoutId);
      if (timedOut) return { ok: false, reason: "timeout" };
      if (err?.name === "AbortError") return { ok: false, reason: "aborted" };
      return { ok: false, reason: "network" };
    }
    clearTimeout(timeoutId);

    if (token !== this._speakToken) return { ok: false, reason: "cancelled" };
    if (!resp || !resp.ok) {
      return { ok: false, reason: resp ? `http_${resp.status}` : "unsupported" };
    }

    let arrayBuffer;
    try {
      arrayBuffer = await resp.arrayBuffer();
    } catch (_) {
      return { ok: false, reason: "blob_error" };
    }
    if (token !== this._speakToken || !arrayBuffer || arrayBuffer.byteLength < 64) {
      return { ok: false, reason: "empty_audio" };
    }

    const mimeType = resp.headers.get("content-type") || "audio/mpeg";
    const blob = new Blob([arrayBuffer], { type: mimeType });
    const blobUrl = URL.createObjectURL(blob);

    // Decode loudness envelope separately without routing <audio> through AudioContext
    const envelope = await this._decodeEnvelope(arrayBuffer);
    if (token !== this._speakToken) {
      try { URL.revokeObjectURL(blobUrl); } catch (_) {}
      return { ok: false, reason: "cancelled" };
    }

    const entry = { blobUrl, envelope, envelopeFps: ENVELOPE_FPS };
    this._putCache(cacheKey, entry);

    return await this._playAudioEntry(entry, token, { onStart, onEnd, onError });
  }

  /**
   * Speak Russian text via browser SpeechSynthesis with chunking, safe cancel,
   * Chrome stall watchdog, and mobile startup watchdog.
   */
  speakBrowser(text, { onStart, onBoundary, onEnd, onError } = {}) {
    const clean = (text || "").trim();
    if (!clean) return { started: false };

    if (this.muted || !this.supported) {
      return { started: false };
    }

    setAudioSessionType("playback");
    const token = ++this._speakToken;
    this._clearTimers();

    const wasBusy =
      this._activeUtterances.length > 0 ||
      (!this._unlockingUtterance && (window.speechSynthesis.speaking || window.speechSynthesis.pending));

    if (wasBusy) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }

    const chunks = splitIntoChunks(clean, 175);
    if (!chunks.length) return { started: false };

    const voice = this.getSelectedVoice();
    const warning = !this.hasRussianVoice() && this.voices.length > 0
      ? "На устройстве не найден русский голос — используется голос по умолчанию."
      : undefined;

    let startedAny = false;
    let completedChunks = 0;
    let finishedAll = false;

    const finishAll = () => {
      if (finishedAll) return;
      finishedAll = true;
      this._clearTimers();
      this._activeUtterances = [];
      if (token === this._speakToken) {
        onEnd?.();
      }
    };

    const enqueueAll = () => {
      if (token !== this._speakToken) return;
      try {
        window.speechSynthesis.resume();
      } catch (_) {}

      const utterances = chunks.map((chunk) => {
        const utt = new SpeechSynthesisUtterance(chunk.text);
        utt.lang = "ru-RU";
        if (voice && (voice.lang || "").toLowerCase().startsWith("ru")) {
          try { utt.voice = voice; } catch (_) {}
        }
        utt.rate = this.rate;
        utt.pitch = 1.0;
        utt.volume = 1.0;

        utt.onstart = () => {
          if (token !== this._speakToken) return;
          if (!startedAny) {
            startedAny = true;
            clearTimeout(this._startWatchdog);
            onStart?.();
          }
        };

        utt.onboundary = (ev) => {
          if (token !== this._speakToken) return;
          if (typeof ev.charIndex === "number") {
            onBoundary?.(chunk.charOffset + ev.charIndex, ev);
          }
        };

        utt.onend = () => {
          if (token !== this._speakToken) return;
          completedChunks++;
          if (completedChunks >= chunks.length) {
            finishAll();
          }
        };

        utt.onerror = (ev) => {
          if (token !== this._speakToken) return;
          const errCode = ev?.error || "";
          if (errCode === "canceled" || errCode === "interrupted") return;
          let msg = "Не удалось озвучить ответ. Нажмите 🔊 на сообщении, чтобы повторить.";
          if (errCode === "not-allowed") {
            msg = "Браузер заблокировал звук — нажмите 🔊 на сообщении.";
          } else if (errCode === "language-unavailable" || errCode === "voice-unavailable") {
            msg = "Русский голос не установлен на устройстве. Выберите голос ИИ в настройках.";
          }
          onError?.(msg);
          finishAll();
        };

        return utt;
      });

      this._activeUtterances = utterances;

      for (const utt of utterances) {
        try {
          window.speechSynthesis.speak(utt);
        } catch (_) {
          onError?.("Не удалось запустить озвучку. Нажмите 🔊 на сообщении.");
          finishAll();
          return;
        }
      }

      this._chromeWatchdog = setInterval(() => {
        if (token !== this._speakToken) {
          clearInterval(this._chromeWatchdog);
          return;
        }
        if (window.speechSynthesis.paused) {
          try { window.speechSynthesis.resume(); } catch (_) {}
        }
      }, 3000);

      this._startWatchdog = setTimeout(() => {
        if (token !== this._speakToken || startedAny || finishedAll) return;
        if (!window.speechSynthesis.speaking) {
          onError?.("Звук заблокирован браузером — нажмите 🔊 на сообщении, чтобы прослушать.");
        }
      }, 2400);
    };

    if (wasBusy) {
      this._pendingDelayTimer = setTimeout(enqueueAll, 70);
    } else {
      enqueueAll();
    }

    return { started: true, warning };
  }
}

export class VoiceInputManager {
  constructor({ onInterim, onResult, onStateChange, onError } = {}) {
    const SR = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
    this.SR = SR || null;
    this.supported = Boolean(this.SR);
    this.listening = false;
    this._recognition = null;
    this.onInterim = onInterim;
    this.onResult = onResult;
    this.onStateChange = onStateChange;
    this.onError = onError;
  }

  toggle() {
    if (this.listening) {
      this.stop();
    } else {
      this.start();
    }
  }

  start() {
    if (!this.supported) {
      this.onError?.("Голосовой ввод не поддерживается этим браузером. Введите текст вручную.");
      return false;
    }
    if (this.listening) return true;

    try {
      // Allow iOS microphone capture cleanly without playback-only audioSession conflict
      setAudioSessionType("play-and-record");
      const rec = new this.SR();
      rec.lang = "ru-RU";
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        this.listening = true;
        this.onStateChange?.(true);
      };

      rec.onresult = (event) => {
        let interim = "";
        let finalText = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcript = event.results[i][0]?.transcript || "";
          if (event.results[i].isFinal) finalText += transcript;
          else interim += transcript;
        }
        if (interim && this.onInterim) this.onInterim(interim.trim());
        if (finalText && this.onResult) this.onResult(finalText.trim());
      };

      rec.onerror = (event) => {
        const code = event.error;
        let msg = "Ошибка распознавания речи. Попробуйте ещё раз или введите текст.";
        if (code === "not-allowed" || code === "service-not-allowed") {
          msg = "Доступ к микрофону запрещён. Разрешите микрофон в настройках браузера.";
        } else if (code === "no-speech") {
          msg = "Речь не распознана. Нажмите на микрофон и скажите чуть громче.";
        } else if (code === "network") {
          msg = "Нет соединения с сервисом распознавания речи.";
        } else if (code === "aborted") {
          msg = "";
        }
        if (msg) this.onError?.(msg);
      };

      rec.onend = () => {
        this.listening = false;
        this._recognition = null;
        setAudioSessionType("playback");
        this.onStateChange?.(false);
      };

      this._recognition = rec;
      rec.start();
      return true;
    } catch (_) {
      setAudioSessionType("playback");
      this.onError?.("Не удалось запустить микрофон. Проверьте разрешения браузера.");
      return false;
    }
  }

  stop() {
    if (this._recognition) {
      try {
        this._recognition.stop();
      } catch (_) {}
    }
    this.listening = false;
    setAudioSessionType("playback");
    this.onStateChange?.(false);
  }
}
