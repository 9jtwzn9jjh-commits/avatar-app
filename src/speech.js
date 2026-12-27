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

export function setAudioSessionType(type) {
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
    this._inCall = false;
    this._chromeWatchdog = null;
    this._startWatchdog = null;
    this._pendingDelayTimer = null;
    this._playbackStartWatchdog = null;
    this._playbackEndWatchdog = null;
    this._playbackStallInterval = null;
    this._activeSettle = null;

    // Direct HTMLAudioElement playback (never routed through createMediaElementSource)
    this._audioEl = null;
    this._decodeCtx = null;
    this._currentEnvelope = null;
    this._currentEnvelopeFps = ENVELOPE_FPS;
    this._currentAudioWindow = null;
    this._prefetchInFlight = new Map();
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

  _encodeTrimmedWav(audioBuffer, startSample, endSample) {
    const ch = audioBuffer.getChannelData(0);
    const len = Math.max(1, endSample - startSample);
    const sr = audioBuffer.sampleRate || 24000;
    const buf = new ArrayBuffer(44 + len * 2);
    const dv = new DataView(buf);
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, "RIFF");
    dv.setUint32(4, 36 + len * 2, true);
    ws(8, "WAVE");
    ws(12, "fmt ");
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true);
    dv.setUint32(24, sr, true);
    dv.setUint32(28, sr * 2, true);
    dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true);
    ws(36, "data");
    dv.setUint32(40, len * 2, true);
    const fadeSamples = Math.min(Math.round(sr * 0.008), Math.floor(len / 4));
    let off = 44;
    for (let i = startSample; i < endSample; i++) {
      const rel = i - startSample;
      let gain = 1.0;
      if (fadeSamples > 0) {
        if (rel < fadeSamples) gain = rel / fadeSamples;
        else if (rel > len - fadeSamples) gain = (len - rel) / fadeSamples;
      }
      const v = Math.max(-1, Math.min(1, ch[i] * gain));
      dv.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      off += 2;
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  async _decodeAndTrim(arrayBuffer, mimeType) {
    const fallbackBlob = new Blob([arrayBuffer], { type: mimeType || "audio/mpeg" });
    if (typeof window === "undefined" || !arrayBuffer || arrayBuffer.byteLength < 64) {
      return { blobUrl: URL.createObjectURL(fallbackBlob), envelope: null, audioWindow: null };
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      return { blobUrl: URL.createObjectURL(fallbackBlob), envelope: null, audioWindow: null };
    }
    try {
      if (!this._decodeCtx) {
        this._decodeCtx = new AudioCtx();
      }
      const copy = arrayBuffer.slice(0);
      const decoded = await new Promise((resolve, reject) => {
        const res = this._decodeCtx.decodeAudioData(copy, resolve, reject);
        if (res && typeof res.then === "function") res.then(resolve, reject);
      });
      const ch = decoded.getChannelData(0);
      const sr = decoded.sampleRate || 24000;
      const total = ch.length;
      // 10ms RMS-block silence detector (~ -36.5 dB) so trailing/leading silence trims reliably without clipping words
      const blockLen = Math.max(1, Math.round(sr * 0.010));
      const rmsThresh = 0.018;
      let first = total;
      let last = 0;
      for (let pos = 0; pos < total; pos += blockLen) {
        const end = Math.min(total, pos + blockLen);
        let sumSq = 0;
        for (let i = pos; i < end; i++) sumSq += ch[i] * ch[i];
        const rms = Math.sqrt(sumSq / Math.max(1, end - pos));
        if (rms >= rmsThresh) {
          if (first === total) first = pos;
          last = end - 1;
        }
      }
      if (first >= total) { first = 0; last = total - 1; }

      const leadPad = Math.round(sr * 0.020);
      const trailPad = Math.round(sr * 0.055);
      const trimStart = Math.max(0, first - leadPad);
      const trimEnd = Math.min(total, last + trailPad);
      const trimmedLen = trimEnd - trimStart;

      let blobUrl;
      let envBuffer = decoded;
      if (first < last && trimmedLen > sr * 0.15 && (total - trimmedLen) > sr * 0.04) {
        const wavBlob = this._encodeTrimmedWav(decoded, trimStart, trimEnd);
        blobUrl = URL.createObjectURL(wavBlob);
        const sub = ch.subarray(trimStart, trimEnd);
        envBuffer = { sampleRate: sr, length: sub.length, duration: sub.length / sr, getChannelData: () => sub };
      } else {
        blobUrl = URL.createObjectURL(fallbackBlob);
      }

      const envelope = computeEnvelopeFromAudioBuffer(envBuffer, ENVELOPE_FPS);
      const audioWindow = computeEnvelopeWindow(envelope, ENVELOPE_FPS);
      return { blobUrl, envelope, audioWindow };
    } catch (_) {
      return { blobUrl: URL.createObjectURL(fallbackBlob), envelope: null, audioWindow: null };
    }
  }

  async _decodeEnvelope(arrayBuffer) {
    const r = await this._decodeAndTrim(arrayBuffer, "audio/mpeg");
    try { URL.revokeObjectURL(r.blobUrl); } catch (_) {}
    return r.envelope;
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
  getAudioWindow() {
    return this._currentAudioWindow;
  }

  getAudioEnvelope() {
    return this._currentEnvelope || null;
  }

  getAudioEnvelopeFps() {
    return this._currentEnvelopeFps || ENVELOPE_FPS;
  }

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
  setCallMode(inCall) {
    this._inCall = !!inCall;
    this._applyAudioSession();
  }

  _applyAudioSession() {
    setAudioSessionType(this._inCall ? "play-and-record" : "playback");
  }

  recoverPlaybackIfStalled() {
    if (!this._audioEl || this.muted || !this._currentEnvelope) return;
    if (this._audioEl.paused && !this._audioEl.ended && this._audioEl.src && this._audioEl.src !== SILENT_WAV_DATA_URI) {
      this._applyAudioSession();
      this._audioEl.play().catch(() => {});
    }
  }

  unlock() {
    this._applyAudioSession();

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
    clearTimeout(this._playbackStartWatchdog);
    this._playbackStartWatchdog = null;
    clearTimeout(this._playbackEndWatchdog);
    this._playbackEndWatchdog = null;
    clearInterval(this._playbackStallInterval);
    this._playbackStallInterval = null;
  }

  /**
   * Cancel active TTS/audio playback without undoing an in-flight unlock().
   */
  cancel({ preserveUnlock = false } = {}) {
    this._speakToken++;
    this._clearTimers();
    this._currentEnvelope = null;
    const settle = this._activeSettle;
    this._activeSettle = null;
    if (settle) {
      try { settle(); } catch (_) {}
    }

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

  _playAudioEntry(entry, token, { onStart, onEnd, onError, textLength = 0 }) {
    this._applyAudioSession();
    const el = this._ensureAudioElement();
    this._unlockingAudio = false;
    this._currentEnvelope = entry.envelope || null;
    this._currentEnvelopeFps = entry.envelopeFps || ENVELOPE_FPS;
    this._currentAudioWindow = entry.audioWindow || null;

    return new Promise((resolve) => {
      let settled = false;
      let finished = false;

      const clearPlaybackWatchdogs = () => {
        clearTimeout(this._playbackStartWatchdog);
        this._playbackStartWatchdog = null;
        clearTimeout(this._playbackEndWatchdog);
        this._playbackEndWatchdog = null;
        clearInterval(this._playbackStallInterval);
        this._playbackStallInterval = null;
      };

      const done = ({ cancelled = false } = {}) => {
        if (finished) return;
        finished = true;
        clearPlaybackWatchdogs();
        if (this._activeSettle === cancelSettle) {
          this._activeSettle = null;
        }
        if (token === this._speakToken) {
          this._currentEnvelope = null;
        }
        onEnd?.({ cancelled });
      };

      const cancelSettle = () => {
        if (!settled) {
          settled = true;
          resolve({ ok: false, reason: "cancelled" });
        }
        done({ cancelled: true });
      };
      this._activeSettle = cancelSettle;

      const armPlaybackEndWatchdogs = () => {
        clearTimeout(this._playbackStartWatchdog);
        this._playbackStartWatchdog = null;

        let expectedMs = 0;
        if (entry.envelope && entry.envelope.length > 0) {
          expectedMs = (entry.envelope.length / (entry.envelopeFps || ENVELOPE_FPS)) * 1000;
        } else if (Number.isFinite(el.duration) && el.duration > 0) {
          expectedMs = el.duration * 1000;
        } else {
          expectedMs = Math.max(8000, textLength * 130);
        }
        const maxWaitMs = Math.min(60000, Math.max(6000, Math.round(expectedMs + 5000)));

        clearTimeout(this._playbackEndWatchdog);
        this._playbackEndWatchdog = setTimeout(() => {
          if (finished || token !== this._speakToken) return;
          try { el.pause(); } catch (_) {}
          done();
        }, maxWaitMs);

        let lastTime = el.currentTime || 0;
        let stallTicks = 0;
        clearInterval(this._playbackStallInterval);
        this._playbackStallInterval = setInterval(() => {
          if (finished || token !== this._speakToken) {
            clearInterval(this._playbackStallInterval);
            this._playbackStallInterval = null;
            return;
          }
          if (el.ended) {
            done();
            return;
          }
          if (typeof document !== "undefined" && document.visibilityState === "hidden") {
            return;
          }
          const cur = el.currentTime || 0;
          if (cur > lastTime + 0.01) {
            lastTime = cur;
            stallTicks = 0;
          } else {
            stallTicks++;
            if (stallTicks >= 5) {
              try { el.pause(); } catch (_) {}
              done();
            }
          }
        }, 1000);
      };

      // Startup watchdog: if el.play() hangs without resolving or firing onplay
      this._playbackStartWatchdog = setTimeout(() => {
        if (settled || token !== this._speakToken) return;
        settled = true;
        clearPlaybackWatchdogs();
        this._currentEnvelope = null;
        try { el.pause(); } catch (_) {}
        resolve({ ok: false, reason: "play_timeout" });
      }, 5000);

      el.onplay = () => {
        if (token !== this._speakToken) return;
        if (!settled) {
          settled = true;
          armPlaybackEndWatchdogs();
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
          clearPlaybackWatchdogs();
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
                clearPlaybackWatchdogs();
                resolve({ ok: false, reason: "cancelled" });
              }
              return;
            }
            if (!settled) {
              settled = true;
              armPlaybackEndWatchdogs();
              onStart?.(el);
              resolve({ ok: true, audioEl: el });
            }
          })
          .catch((err) => {
            if (!settled) {
              settled = true;
              clearPlaybackWatchdogs();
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
  /**
   * Prefetch & decode provider TTS for an upcoming sentence while the current sentence is playing.
   */
  async prefetchProviderTTS(
    text,
    { providerId, apiKey, xaiVoice = "ara", openaiVoice = "nova", signal } = {}
  ) {
    const clean = (text || "").trim();
    if (!clean || this.muted || !apiKey) return false;
    if (providerId !== "xai" && providerId !== "openai") return false;

    const voiceId = providerId === "xai" ? (xaiVoice || "ara") : (openaiVoice || "nova");
    const cacheKey = this._cacheKey(providerId, voiceId, clean);
    if (this._audioCache.has(cacheKey)) return true;
    if (this._prefetchInFlight.has(cacheKey)) {
      return await this._prefetchInFlight.get(cacheKey);
    }

    const promise = (async () => {
      try {
        const resp = await this._fetchTtsAudio({
          providerId,
          apiKey,
          voiceId,
          text: clean,
          signal,
        });
        if (!resp || !resp.ok) return false;
        const arrayBuffer = await resp.arrayBuffer();
        if (!arrayBuffer || arrayBuffer.byteLength < 64) return false;
        const mimeType = resp.headers.get("content-type") || "audio/mpeg";
        const { blobUrl, envelope, audioWindow } = await this._decodeAndTrim(arrayBuffer, mimeType);
        this._putCache(cacheKey, { blobUrl, envelope, envelopeFps: ENVELOPE_FPS, audioWindow });
        return true;
      } catch (_) {
        return false;
      } finally {
        this._prefetchInFlight.delete(cacheKey);
      }
    })();

    this._prefetchInFlight.set(cacheKey, promise);
    return await promise;
  }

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

    // Instant replay path: if audio is already cached, play immediately!
    if (this._audioCache.has(cacheKey)) {
      const cached = this._audioCache.get(cacheKey);
      return await this._playAudioEntry(cached, token, { onStart, onEnd, onError, textLength: clean.length });
    }

    // Reuse an in-flight prefetch instead of firing a duplicate TTS request!
    if (this._prefetchInFlight.has(cacheKey)) {
      try {
        await this._prefetchInFlight.get(cacheKey);
      } catch (_) {}
      if (token !== this._speakToken) return { ok: false, reason: "cancelled" };
      if (this._audioCache.has(cacheKey)) {
        const cached = this._audioCache.get(cacheKey);
        return await this._playAudioEntry(cached, token, { onStart, onEnd, onError, textLength: clean.length });
      }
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
    const { blobUrl, envelope, audioWindow } = await this._decodeAndTrim(arrayBuffer, mimeType);
    if (token !== this._speakToken) {
      try { URL.revokeObjectURL(blobUrl); } catch (_) {}
      return { ok: false, reason: "cancelled" };
    }
    const entry = { blobUrl, envelope, envelopeFps: ENVELOPE_FPS, audioWindow };
    this._putCache(cacheKey, entry);

    return await this._playAudioEntry(entry, token, { onStart, onEnd, onError, textLength: clean.length });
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

    this._applyAudioSession();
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

    const finishAll = ({ cancelled = false } = {}) => {
      if (finishedAll) return;
      finishedAll = true;
      this._clearTimers();
      this._activeUtterances = [];
      if (this._activeSettle === cancelSettle) {
        this._activeSettle = null;
      }
      onEnd?.({ cancelled });
    };

    const cancelSettle = () => finishAll({ cancelled: true });
    this._activeSettle = cancelSettle;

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
          let msg = "Не удалось озвучить ответ.";
          const blocked = errCode === "not-allowed";
          if (blocked) {
            msg = "Браузер заблокировал звук — нажмите, чтобы услышать Джесс.";
          } else if (errCode === "language-unavailable" || errCode === "voice-unavailable") {
            msg = "Русский голос не установлен на устройстве. Выберите голос ИИ в настройках.";
          }
          onError?.(msg, { blocked });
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

      let idleChecks = 0;
      this._chromeWatchdog = setInterval(() => {
        if (token !== this._speakToken || finishedAll) {
          clearInterval(this._chromeWatchdog);
          return;
        }
        if (window.speechSynthesis.paused) {
          try { window.speechSynthesis.resume(); } catch (_) {}
        }
        if (startedAny && !window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
          idleChecks++;
          if (idleChecks >= 2) {
            finishAll();
          }
        } else {
          idleChecks = 0;
        }
      }, 2000);

      this._startWatchdog = setTimeout(() => {
        if (token !== this._speakToken || startedAny || finishedAll) return;
        if (!window.speechSynthesis.speaking) {
          onError?.("Звук заблокирован браузером — нажмите, чтобы услышать Джесс.", { blocked: true });
          finishAll();
        }
      }, 2400);

      // Hard completion watchdog so missing onend events on iOS/Chrome can never hang the call
      const maxSpeechMs = Math.min(60000, Math.max(10000, clean.length * 140 + 5000));
      this._playbackEndWatchdog = setTimeout(() => {
        if (token !== this._speakToken || finishedAll) return;
        try { window.speechSynthesis.cancel(); } catch (_) {}
        finishAll();
      }, maxSpeechMs);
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


function computeEnvelopeWindow(envelope, fps = ENVELOPE_FPS) {
  if (!envelope || !envelope.length) return null;
  const threshold = 0.045;
  let first = -1;
  let last = -1;
  for (let i = 0; i < envelope.length; i++) {
    if (envelope[i] >= threshold) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0 || last <= first) return null;
  return {
    startSec: Math.max(0, (first - 1) / fps),
    endSec: Math.min(envelope.length / fps, (last + 2) / fps),
  };
}

/**
 * Downsample Float32 PCM to targetSampleRate (16kHz) and encode as standard 16-bit mono WAV Blob.
 * Universally accepted by xAI /v1/stt, OpenAI /v1/audio/transcriptions, and works on iOS Safari & Android Chrome.
 */
export function encodeWav16kMono(chunks, inputSampleRate, targetSampleRate = 16000) {
  let totalInput = 0;
  for (const c of chunks) totalInput += c.length;
  if (totalInput === 0) return null;

  const merged = new Float32Array(totalInput);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.length;
  }

  let samples;
  if (inputSampleRate === targetSampleRate) {
    samples = merged;
  } else {
    const ratio = inputSampleRate / targetSampleRate;
    const outLen = Math.max(1, Math.round(merged.length / ratio));
    samples = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const srcIdx = i * ratio;
      const i0 = Math.floor(srcIdx);
      const i1 = Math.min(merged.length - 1, i0 + 1);
      const frac = srcIdx - i0;
      samples[i] = merged[i0] * (1 - frac) + merged[i1] * frac;
    }
  }

  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // 16-bit
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);

  let pos = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * Hands-free voice call microphone manager.
 *
 * Two modes:
 *  - "stt" (preferred for Grok xAI, OpenAI, custom OpenAI-compatible):
 *      getUserMedia + Web Audio PCM capture + adaptive VAD + pre-roll buffer + WAV encoding.
 *      Robust on iOS Safari and Android Chrome. Never transcribes the avatar's own voice,
 *      and supports sustained-speech barge-in to interrupt the avatar.
 *  - "browser" (fallback for Anthropic, OpenRouter, or when STT fails):
 *      Continuous SpeechRecognition / webkitSpeechRecognition paused whenever avatar speaks.
 */
export class HandsFreeCallMic {
  constructor({
    onAudioUtterance,
    onTextUtterance,
    onInterimText,
    onBargeIn,
    onSpeechStart,
    onRecordingChange,
    onLevel,
    onError,
    onStatusWarning,
    getPlaybackLevel = null,
    voiceBargeIn = false,
  } = {}) {
    this.onAudioUtterance = onAudioUtterance;
    this.onTextUtterance = onTextUtterance;
    this.onInterimText = onInterimText;
    this.onBargeIn = onBargeIn;
    this.onSpeechStart = onSpeechStart;
    this.onRecordingChange = onRecordingChange;
    this.onLevel = onLevel;
    this.onError = onError;
    this.onStatusWarning = onStatusWarning;
    this.getPlaybackLevel = getPlaybackLevel;
    this.voiceBargeIn = !!voiceBargeIn;

    this.mode = "stt"; // "stt" | "browser"
    this.active = false;
    this.muted = false;
    this.avatarSpeaking = false;
    this.processingTurn = false;

    // Web Audio / VAD state
    this._stream = null;
    this._audioCtx = null;
    this._source = null;
    this._processor = null;
    this._zeroGain = null;
    this._sampleRate = 48000;

    this._noiseFloor = 0.004;
    this._preRoll = []; // ring buffer of recent Float32 chunks (~380ms)
    this._preRollSamples = 0;
    this._recording = false;
    this._recordedChunks = [];
    this._speechStartMs = 0;
    this._lastVoiceMs = 0;
    this._bargeInFrames = 0;
    this._recentPlaybackPeak = 0;
    this._cooldownUntilMs = 0;

    // Watchdog & recovery state
    this._captureStartedMs = 0;
    this._lastFrameMs = 0;
    this._frameCount = 0;
    this._frameWatchdog = null;
    this._frameRecoveryAttempts = 0;
    this._trackMuteTimer = null;
    this._recoveringStream = false;

    // Browser SpeechRecognition fallback state
    this._recognition = null;
    this._restartTimer = null;
  }

  get hasBrowserRecognition() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  get isRecording() {
    return this._recording;
  }

  setVoiceBargeIn(enabled) {
    this.voiceBargeIn = !!enabled;
    this._bargeInFrames = 0;
  }

  /**
   * MUST be called synchronously inside the user's «Позвонить» tap handler
   * BEFORE awaiting getUserMedia so iOS Safari does not leave the capture
   * AudioContext suspended.
   */
  prepareAudioContext() {
    setAudioSessionType("play-and-record");
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!this._audioCtx || this._audioCtx.state === "closed") {
        this._audioCtx = new AC();
      }
      if (this._audioCtx.state === "suspended" || this._audioCtx.state === "interrupted") {
        const p = this._audioCtx.resume();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
      return this._audioCtx;
    } catch (_) {
      return null;
    }
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (this.muted) {
      this._resetRecording();
      this.onLevel?.(0);
      if (this.mode === "browser") this._stopBrowserRecognition();
    } else if (this.active) {
      this._lastFrameMs = performance.now();
      if (this.mode === "browser" && !this.avatarSpeaking && !this.processingTurn) {
        this._startBrowserRecognition();
      } else if (this.mode === "stt") {
        this.ensureActive();
      }
    }
  }

  setAvatarSpeaking(speaking) {
    const wasSpeaking = this.avatarSpeaking;
    this.avatarSpeaking = !!speaking;
    this._bargeInFrames = 0;
    if (!this.avatarSpeaking) {
      this._recentPlaybackPeak = 0;
    }

    if (this.avatarSpeaking) {
      this._resetRecording();
      if (this.mode === "browser") this._stopBrowserRecognition();
    } else if (wasSpeaking) {
      // Post-speech echo cooldown so tail reverb isn't captured as user speech
      this._cooldownUntilMs = performance.now() + 300;
      if (this.active && !this.muted && !this.processingTurn && this.mode === "browser") {
        this._scheduleBrowserRestart(300);
      }
    }
  }

  setProcessingTurn(processing) {
    this.processingTurn = !!processing;
    if (this.processingTurn) {
      this._resetRecording();
      if (this.mode === "browser") this._stopBrowserRecognition();
    } else if (this.active && !this.muted && !this.avatarSpeaking && this.mode === "browser") {
      this._scheduleBrowserRestart(180);
    }
  }

  /**
   * Manually finalize and send the current utterance immediately (e.g. on user tap while listening).
   */
  flushUtteranceNow() {
    if (!this.active || this.muted || this.avatarSpeaking || this.processingTurn) return false;
    if (this.mode === "stt" && this._recording && this._recordedChunks.length > 0) {
      const now = performance.now();
      const chunks = this._recordedChunks;
      const speechDurMs = Math.max(150, now - this._speechStartMs);
      this._resetRecording();
      const wavBlob = encodeWav16kMono(chunks, this._sampleRate, 16000);
      if (wavBlob) {
        this.onAudioUtterance?.(wavBlob, speechDurMs);
        return true;
      }
      return false;
    }
    if (this.mode === "browser" && this._recognition) {
      try {
        this._recognition.stop();
        return true;
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  /**
   * Recover audio capture after returning from background or OS audio interruption.
   */
  async ensureActive() {
    if (!this.active) return;
    setAudioSessionType("play-and-record");
    if (this.mode === "stt") {
      if (this._audioCtx && (this._audioCtx.state === "suspended" || this._audioCtx.state === "interrupted")) {
        try {
          await this._audioCtx.resume();
        } catch (_) {}
      }
      const tracks = this._stream ? this._stream.getAudioTracks() : [];
      const hasLiveTrack = tracks.some((t) => t.readyState === "live");
      if (!hasLiveTrack && !this._recoveringStream) {
        await this._recoverMicStream();
      }
    } else if (this.mode === "browser") {
      if (!this.muted && !this.avatarSpeaking && !this.processingTurn && !this._recognition) {
        this._startBrowserRecognition();
      }
    }
  }

  async start(mode = "stt") {
    this._stopFrameWatchdog();
    clearTimeout(this._trackMuteTimer);
    this._trackMuteTimer = null;
    this._resetRecording();
    this._stopBrowserRecognition();
    this._teardownStreamAndNodes();

    this.mode = mode;
    this.active = true;
    this.muted = false;
    this.avatarSpeaking = false;
    this.processingTurn = false;
    this._noiseFloor = 0.004;
    this._recentPlaybackPeak = 0;
    this._cooldownUntilMs = 0;
    this._frameCount = 0;
    this._lastFrameMs = 0;
    this._frameRecoveryAttempts = 0;

    setAudioSessionType("play-and-record");

    if (mode === "stt") {
      return await this._startSttCapture();
    }
    // Close any unused pre-warmed AudioContext when running browser SpeechRecognition mode
    this._closeAudioContext();
    return this._startBrowserMode();
  }

  async switchToBrowserFallback() {
    if (!this.active) return false;
    this._stopFrameWatchdog();
    this._teardownAudioGraph();
    this.mode = "browser";
    return this._startBrowserMode();
  }

  async _acquireMicStream() {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  }

  _bindTrackListeners(stream) {
    if (!stream) return;
    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        if (!this.active || this.mode !== "stt" || this._recoveringStream) return;
        this._recoverMicStream();
      };
      track.onmute = () => {
        if (!this.active || this.mode !== "stt" || this.muted) return;
        clearTimeout(this._trackMuteTimer);
        this._trackMuteTimer = setTimeout(() => {
          this._trackMuteTimer = null;
          if (!this.active || this.mode !== "stt" || this.muted) return;
          if (track.muted || track.readyState !== "live") {
            this.onStatusWarning?.("Микрофон временно заглушён системой — пробую восстановить…");
            this._recoverMicStream();
          }
        }, 2500);
      };
      track.onunmute = () => {
        clearTimeout(this._trackMuteTimer);
        this._trackMuteTimer = null;
        if (this._audioCtx && (this._audioCtx.state === "suspended" || this._audioCtx.state === "interrupted")) {
          this._audioCtx.resume().catch(() => {});
        }
      };
    }
  }

  async _connectStreamToGraph(stream) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!this._audioCtx || this._audioCtx.state === "closed") {
      this._audioCtx = new AC();
    }
    this._audioCtx.onstatechange = () => {
      if (!this.active || this.mode !== "stt" || !this._audioCtx) return;
      const st = this._audioCtx.state;
      if (st === "suspended" || st === "interrupted") {
        setAudioSessionType("play-and-record");
        this._audioCtx.resume().catch(() => {});
      }
    };
    if (this._audioCtx.state === "suspended" || this._audioCtx.state === "interrupted") {
      await this._audioCtx.resume().catch(() => {});
    }

    this._sampleRate = this._audioCtx.sampleRate || 48000;
    this._source = this._audioCtx.createMediaStreamSource(stream);
    this._processor = this._audioCtx.createScriptProcessor(4096, 1, 1);
    this._zeroGain = this._audioCtx.createGain();
    this._zeroGain.gain.value = 0;

    this._processor.onaudioprocess = (ev) => {
      this._handleAudioFrame(ev.inputBuffer.getChannelData(0));
    };

    this._source.connect(this._processor);
    this._processor.connect(this._zeroGain);
    this._zeroGain.connect(this._audioCtx.destination);
    this._captureStartedMs = performance.now();
    this._lastFrameMs = 0;
    this._frameCount = 0;
  }

  async _recoverMicStream() {
    if (!this.active || this.mode !== "stt" || this._recoveringStream) return false;
    this._recoveringStream = true;
    try {
      setAudioSessionType("play-and-record");
      this._teardownStreamAndNodes();
      const newStream = await this._acquireMicStream();
      if (!this.active || this.mode !== "stt") {
        for (const t of newStream.getTracks()) {
          try { t.stop(); } catch (_) {}
        }
        return false;
      }
      this._stream = newStream;
      this._bindTrackListeners(this._stream);
      await this._connectStreamToGraph(this._stream);
      return true;
    } catch (_) {
      if (this.active && this.mode === "stt") {
        this.active = false;
        this._stopFrameWatchdog();
        this._teardownAudioGraph();
        this.onError?.("Микрофон отключился и не удалось восстановить его автоматически. Нажмите «Позвонить» снова.");
      }
      return false;
    } finally {
      this._recoveringStream = false;
    }
  }

  _startFrameWatchdog() {
    this._stopFrameWatchdog();
    this._frameWatchdog = setInterval(async () => {
      if (!this.active || this.mode !== "stt") {
        this._stopFrameWatchdog();
        return;
      }
      if (this.muted || this._recoveringStream) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;

      const now = performance.now();
      const noInitialFrames = this._frameCount === 0 && now - this._captureStartedMs >= 2400;
      const stalledFrames = this._frameCount > 0 && now - this._lastFrameMs >= 3000;
      if (!noInitialFrames && !stalledFrames) return;

      this._frameRecoveryAttempts++;
      if (this._frameRecoveryAttempts === 1) {
        setAudioSessionType("play-and-record");
        try {
          await this._audioCtx?.resume();
        } catch (_) {}
        return;
      }
      if (this._frameRecoveryAttempts === 2) {
        await this._recoverMicStream();
        return;
      }

      // Still no audio frames after resume + stream recovery: do not silently listen forever
      this._stopFrameWatchdog();
      if (this.hasBrowserRecognition) {
        this.onStatusWarning?.("Аудиозахват не отвечает — переключаюсь на распознавание браузера.");
        await this.switchToBrowserFallback();
      } else {
        this.active = false;
        this._teardownAudioGraph();
        this.onError?.("С микрофона не поступает звук. Проверьте доступ к микрофону и начните звонок заново.");
      }
    }, 2200);
  }

  _stopFrameWatchdog() {
    if (this._frameWatchdog) {
      clearInterval(this._frameWatchdog);
      this._frameWatchdog = null;
    }
  }

  async _startSttCapture() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (this.hasBrowserRecognition) {
        this.mode = "browser";
        return this._startBrowserMode();
      }
      this.onError?.("Браузер не поддерживает доступ к микрофону. Используйте текстовый чат.");
      this.active = false;
      return false;
    }

    try {
      this._stream = await this._acquireMicStream();
    } catch (err) {
      this.active = false;
      this._closeAudioContext();
      const name = err?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        this.onError?.("Доступ к микрофону запрещён. Разрешите микрофон в настройках браузера и попробуйте снова.");
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        this.onError?.("Микрофон не найден на этом устройстве.");
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        this.onError?.("Микрофон занят другим приложением. Закройте его и попробуйте снова.");
      } else {
        this.onError?.("Не удалось включить микрофон. Проверьте разрешения браузера.");
      }
      return false;
    }

    if (!this.active) {
      this._teardownAudioGraph();
      return false;
    }

    try {
      this._bindTrackListeners(this._stream);
      await this._connectStreamToGraph(this._stream);
      this._startFrameWatchdog();
      return true;
    } catch (err) {
      this._teardownAudioGraph();
      this.active = false;
      this.onError?.("Не удалось запустить обработку звука с микрофона.");
      return false;
    }
  }

  _handleAudioFrame(float32) {
    if (!this.active) return;

    const now = performance.now();
    this._lastFrameMs = now;
    this._frameCount++;
    this._frameRecoveryAttempts = 0;

    if (this.muted) {
      this.onLevel?.(0);
      return;
    }

    // Compute frame RMS
    let sumSq = 0;
    for (let i = 0; i < float32.length; i++) {
      const s = float32[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / float32.length);
    const normLevel = Math.min(1, rms * 7.5);
    this.onLevel?.(normLevel);

    // Maintain ~380ms pre-roll ring buffer
    const copy = new Float32Array(float32);
    this._preRoll.push(copy);
    this._preRollSamples += copy.length;
    const maxPreRoll = Math.round(this._sampleRate * 0.38);
    while (this._preRollSamples > maxPreRoll && this._preRoll.length > 1) {
      const dropped = this._preRoll.shift();
      this._preRollSamples -= dropped.length;
    }

    if (now < this._cooldownUntilMs) return;

    // While avatar is speaking: NEVER capture normal audio.
    // Only trigger voice barge-in if enabled AND mic energy stays clearly above Jess's playback echo.
    if (this.avatarSpeaking) {
      const pb = this.getPlaybackLevel ? this.getPlaybackLevel() : null;
      const hasEnvelope = typeof pb === "number" && Number.isFinite(pb);
      if (hasEnvelope) {
        this._recentPlaybackPeak = Math.max(pb, this._recentPlaybackPeak * 0.82);
      } else {
        this._recentPlaybackPeak *= 0.85;
      }

      if (!this.voiceBargeIn) {
        this._bargeInFrames = 0;
        return;
      }

      const expectedEcho = hasEnvelope ? this._recentPlaybackPeak * 0.28 : 0.14;
      const bargeInThreshold = Math.max(0.11, this._noiseFloor * 5.5, expectedEcho + 0.085);
      const frameMs = (float32.length / Math.max(8000, this._sampleRate)) * 1000;
      const neededFrames = Math.max(4, Math.ceil(380 / Math.max(20, frameMs)));

      if (rms >= bargeInThreshold) {
        this._bargeInFrames++;
        if (this._bargeInFrames >= neededFrames) {
          this._bargeInFrames = 0;
          this._recentPlaybackPeak = 0;
          this.avatarSpeaking = false;
          this.processingTurn = false;
          this.onBargeIn?.();
          this._beginRecording(now);
        }
      } else {
        this._bargeInFrames = 0;
      }
      return;
    }

    if (this.processingTurn) return;

    // Adaptive thresholds supporting quiet phone microphones
    const speechThreshold = Math.max(0.0075, this._noiseFloor * 2.6);
    const keepThreshold = Math.max(0.005, speechThreshold * 0.6);

    if (!this._recording) {
      if (rms >= speechThreshold) {
        this._beginRecording(now);
      } else {
        // Slowly adapt ambient noise floor while quiet
        this._noiseFloor = Math.max(0.0015, this._noiseFloor * 0.95 + Math.min(rms, 0.035) * 0.05);
      }
    } else {
      this._recordedChunks.push(copy);
      if (rms >= keepThreshold) {
        this._lastVoiceMs = now;
      }

      const elapsedMs = now - this._speechStartMs;
      const silenceMs = now - this._lastVoiceMs;

      // 1150ms end-of-speech pause so users aren't cut off mid-thought
      if (silenceMs >= 1150 || elapsedMs >= 24000) {
        const chunks = this._recordedChunks;
        const speechDurMs = this._lastVoiceMs - this._speechStartMs;
        this._resetRecording();

        // Ignore tiny accidental clicks/taps (< 220ms of speech)
        if (speechDurMs >= 220 && chunks.length > 0) {
          const wavBlob = encodeWav16kMono(chunks, this._sampleRate, 16000);
          if (wavBlob) {
            this.onAudioUtterance?.(wavBlob, speechDurMs);
          }
        }
      }
    }
  }

  _beginRecording(now) {
    const wasRec = this._recording;
    this._recording = true;
    this._speechStartMs = now;
    this._lastVoiceMs = now;
    this._recordedChunks = this._preRoll.map((c) => new Float32Array(c));
    this.onSpeechStart?.();
    if (!wasRec) this.onRecordingChange?.(true);
  }

  _resetRecording() {
    const wasRec = this._recording;
    this._recording = false;
    this._recordedChunks = [];
    this._bargeInFrames = 0;
    if (wasRec) this.onRecordingChange?.(false);
  }

  _startBrowserMode() {
    if (!this.hasBrowserRecognition) {
      this.onError?.(
        "Этот провайдер не поддерживает прямое распознавание речи, а в вашем браузере нет встроенного голосового ввода. Используйте Grok/OpenAI или текстовый чат."
      );
      this.active = false;
      return false;
    }
    this._startBrowserRecognition();
    return true;
  }

  _startBrowserRecognition() {
    if (!this.active || this.muted || this.avatarSpeaking || this.processingTurn) return;
    if (this._recognition) return;

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;

    const rec = new SR();
    rec.lang = "ru-RU";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    let finalTranscript = "";

    rec.onresult = (event) => {
      if (!this.active || this.muted || this.avatarSpeaking) return;
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = res[0]?.transcript || "";
        if (res.isFinal) finalTranscript += txt + " ";
        else interim += txt;
      }
      if (interim.trim()) {
        this.onSpeechStart?.();
        this.onRecordingChange?.(true);
        this.onInterimText?.(interim.trim());
      }
    };

    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        this.active = false;
        this.onError?.("Доступ к микрофону запрещён. Разрешите микрофон в настройках браузера.");
      } else if (e.error === "audio-capture") {
        this.active = false;
        this.onError?.("Микрофон не найден на этом устройстве.");
      }
    };

    rec.onend = () => {
      this._recognition = null;
      this.onRecordingChange?.(false);
      const text = finalTranscript.trim();
      if (text && this.active && !this.muted && !this.avatarSpeaking) {
        this.onTextUtterance?.(text);
      } else if (this.active && !this.muted && !this.avatarSpeaking && !this.processingTurn) {
        this._scheduleBrowserRestart(320);
      }
    };

    this._recognition = rec;
    try {
      rec.start();
    } catch (_) {
      this._recognition = null;
      this._scheduleBrowserRestart(500);
    }
  }

  _scheduleBrowserRestart(delayMs) {
    clearTimeout(this._restartTimer);
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      if (this.active && !this.muted && !this.avatarSpeaking && !this.processingTurn && this.mode === "browser") {
        this._startBrowserRecognition();
      }
    }, delayMs);
  }

  _stopBrowserRecognition() {
    clearTimeout(this._restartTimer);
    this._restartTimer = null;
    if (this._recognition) {
      const r = this._recognition;
      this._recognition = null;
      try { r.onend = null; r.abort(); } catch (_) {}
      this.onRecordingChange?.(false);
    }
  }

  _teardownStreamAndNodes() {
    clearTimeout(this._trackMuteTimer);
    this._trackMuteTimer = null;
    try { this._processor?.disconnect(); } catch (_) {}
    try { this._source?.disconnect(); } catch (_) {}
    try { this._zeroGain?.disconnect(); } catch (_) {}
    if (this._processor) this._processor.onaudioprocess = null;
    this._processor = null;
    this._source = null;
    this._zeroGain = null;
    if (this._stream) {
      for (const track of this._stream.getTracks()) {
        track.onended = null;
        track.onmute = null;
        track.onunmute = null;
        try { track.stop(); } catch (_) {}
      }
      this._stream = null;
    }
  }

  _closeAudioContext() {
    if (this._audioCtx) {
      this._audioCtx.onstatechange = null;
      try { this._audioCtx.close(); } catch (_) {}
      this._audioCtx = null;
    }
  }

  _teardownAudioGraph() {
    this._teardownStreamAndNodes();
    this._closeAudioContext();
  }

  stop() {
    this.active = false;
    this.avatarSpeaking = false;
    this.processingTurn = false;
    this._stopFrameWatchdog();
    this._resetRecording();
    this._stopBrowserRecognition();
    this._teardownAudioGraph();
    this.onLevel?.(0);
  }
}
