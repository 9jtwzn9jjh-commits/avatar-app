/**
 * Unified mobile-safe Speech & Audio engine:
 * 1. Provider Neural Female Russian TTS (xAI /v1/tts, OpenAI /v1/audio/speech)
 *    with real-time Web Audio AnalyserNode lip-sync.
 * 2. Browser SpeechSynthesis (female ru-RU preferred) with iOS Safari & Android Chrome
 *    gesture unlock, late-loading voices polling, safe cancel(), Chrome stall watchdog,
 *    long-text chunking, and plain-Russian error reporting.
 * 3. Browser SpeechRecognition (ru-RU) for microphone input.
 */

const FEMALE_RU_PATTERNS = [
  /svetlana/i, /светлана/i,
  /milena/i, /милена/i,
  /katya/i, /катя/i,
  /irina/i, /ирина/i,
  /elena/i, /елена/i,
  /tat[iy]ana/i, /татьяна/i,
  /alena/i, /алёна/i, /алена/i,
  /anna/i, /анна/i,
  /dariya|daria/i, /дарья/i,
  /maria/i, /мария/i,
  /siri.*(female|1|3|4)/i,
  /female|женск/i,
  /google русский/i,
];

const MALE_RU_PATTERNS = [
  /yuri/i, /юрий/i,
  /dmitry|dmitri/i, /дмитрий/i,
  /pavel/i, /павел/i,
  /maxim|maksim/i, /максим/i,
  /aleksandr|alexander/i, /александр/i,
  /artem|artyom/i, /артём|артем/i,
  /ivan/i, /иван/i,
  /boris/i, /борис/i,
  /male|мужск/i,
];

// Tiny valid 1-sample silent WAV for unlocking HTMLAudioElement on iOS Safari
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export function scoreRussianFemaleVoice(voice) {
  const lang = (voice.lang || "").toLowerCase();
  const name = voice.name || "";
  let score = 0;

  if (lang === "ru-ru" || lang === "ru_ru") score += 100;
  else if (lang.startsWith("ru")) score += 85;
  else return -100;

  if (/natural|neural|enhanced|premium|online|siri/i.test(name)) score += 30;
  if (/google русский/i.test(name)) score += 22;

  for (let i = 0; i < FEMALE_RU_PATTERNS.length; i++) {
    if (FEMALE_RU_PATTERNS[i].test(name)) {
      score += 40 - Math.min(20, i * 2);
      break;
    }
  }
  for (const pat of MALE_RU_PATTERNS) {
    if (pat.test(name)) {
      score -= 60;
      break;
    }
  }
  return score;
}

/**
 * Split long Russian text into mobile-safe chunks (~170 chars) on sentence/clause boundaries,
 * returning { text, charOffset } so boundary sync maps back to the full reply.
 */
export function splitIntoSpeechChunks(text, maxLen = 175) {
  const clean = (text || "").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [{ text: clean, charOffset: 0 }];

  const chunks = [];
  let pos = 0;

  while (pos < clean.length) {
    // Skip leading whitespace
    while (pos < clean.length && /\s/.test(clean[pos])) pos++;
    if (pos >= clean.length) break;

    if (clean.length - pos <= maxLen) {
      chunks.push({ text: clean.slice(pos).trim(), charOffset: pos });
      break;
    }

    const slice = clean.slice(pos, pos + maxLen);
    // Prefer sentence ending, then clause punctuation, then whitespace
    let cut = -1;
    const sentMatch = slice.match(/^(.+[.!?…])(?:\s|$)/);
    if (sentMatch && sentMatch[1].length >= 24) {
      cut = sentMatch[1].length;
    } else {
      const clauseIdx = Math.max(slice.lastIndexOf(", "), slice.lastIndexOf("; "), slice.lastIndexOf(": "), slice.lastIndexOf(" — "));
      if (clauseIdx >= 30) {
        cut = clauseIdx + 1;
      } else {
        const spaceIdx = slice.lastIndexOf(" ");
        cut = spaceIdx >= 20 ? spaceIdx : maxLen;
      }
    }

    const piece = clean.slice(pos, pos + cut).trim();
    if (piece) chunks.push({ text: piece, charOffset: pos });
    pos += cut;
  }

  return chunks;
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
    this._chromeWatchdog = null;
    this._startWatchdog = null;
    this._pendingDelayTimer = null;

    // Shared HTMLAudioElement + Web Audio Analyser for provider neural TTS
    this._audioEl = null;
    this._audioCtx = null;
    this._analyser = null;
    this._audioData = null;
    this._audioSource = null;
    this._currentBlobUrl = null;
    this._ttsAbort = null;

    if (this.supported) {
      this._refreshVoices();
      window.speechSynthesis.addEventListener?.("voiceschanged", () => this._refreshVoices());
      if ("onvoiceschanged" in window.speechSynthesis) {
        window.speechSynthesis.onvoiceschanged = () => this._refreshVoices();
      }
      // Mobile Safari / Android WebView sometimes populate getVoices() lazily without firing voiceschanged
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

  _ensureAudioContext() {
    if (typeof window === "undefined") return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this._audioCtx) {
      this._audioCtx = new AudioCtx();
    }
    if (this._audioCtx.state === "suspended") {
      this._audioCtx.resume().catch(() => {});
    }
    const el = this._ensureAudioElement();
    if (el && !this._audioSource) {
      try {
        this._analyser = this._audioCtx.createAnalyser();
        this._analyser.fftSize = 256;
        this._analyser.smoothingTimeConstant = 0.55;
        this._audioData = new Uint8Array(this._analyser.frequencyBinCount);
        this._audioSource = this._audioCtx.createMediaElementSource(el);
        this._audioSource.connect(this._analyser);
        this._analyser.connect(this._audioCtx.destination);
      } catch (_) {
        this._analyser = null;
      }
    }
    return this._audioCtx;
  }

  /**
   * Real-time normalized RMS audio level [0..1] from playing neural TTS audio.
   */
  getAudioLevel() {
    if (!this._analyser || !this._audioData || !this._audioEl || this._audioEl.paused) {
      return 0;
    }
    this._analyser.getByteTimeDomainData(this._audioData);
    let sum = 0;
    for (let i = 0; i < this._audioData.length; i++) {
      const s = (this._audioData[i] - 128) / 128;
      sum += s * s;
    }
    const rms = Math.sqrt(sum / this._audioData.length);
    return Math.min(1, Math.max(0, (rms - 0.014) * 5.2));
  }

  /**
   * MUST be called synchronously inside a user tap/click/submit handler
   * so iOS Safari and Android Chrome allow audio & speechSynthesis after async fetch().
   */
  unlock() {
    // 1. Unlock Web Audio API
    try {
      const ctx = this._ensureAudioContext();
      if (ctx) {
        if (ctx.state === "suspended") ctx.resume().catch(() => {});
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      }
    } catch (_) {
      // ignore
    }

    // 2. Unlock persistent <audio> element once with silent WAV
    try {
      const el = this._ensureAudioElement();
      if (el && !this._unlocked && el.paused) {
        el.src = SILENT_WAV_DATA_URI;
        el.volume = 0;
        const p = el.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            if (el.src === SILENT_WAV_DATA_URI) el.pause();
            el.volume = 1;
          }).catch(() => {
            el.volume = 1;
          });
        } else {
          el.volume = 1;
        }
      }
    } catch (_) {
      // ignore
    }

    // 3. Unlock speechSynthesis on iOS Safari / Android Chrome
    if (this.supported) {
      try {
        window.speechSynthesis.resume();
        if (!this._unlocked && !window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
          const silent = new SpeechSynthesisUtterance("");
          silent.lang = "ru-RU";
          silent.volume = 0;
          window.speechSynthesis.speak(silent);
        }
      } catch (_) {
        // ignore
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
      if (best) this.selectedVoiceURI = best.voiceURI;
    }

    for (const cb of this._onVoicesChangedCallbacks) cb(this.voices, this.selectedVoiceURI);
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

  cancel() {
    this._speakToken++;
    this._clearTimers();

    if (this._ttsAbort) {
      try { this._ttsAbort.abort(); } catch (_) {}
      this._ttsAbort = null;
    }

    if (this._audioEl) {
      try {
        this._audioEl.onended = null;
        this._audioEl.onerror = null;
        this._audioEl.onplay = null;
        this._audioEl.pause();
        this._audioEl.removeAttribute("src");
        this._audioEl.load();
      } catch (_) {}
    }

    if (this._currentBlobUrl) {
      try { URL.revokeObjectURL(this._currentBlobUrl); } catch (_) {}
      this._currentBlobUrl = null;
    }

    if (this.supported) {
      try {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          window.speechSynthesis.cancel();
        }
      } catch (_) {}
    }
    this._activeUtterances = [];
  }

  /**
   * Fetch and play provider neural female Russian TTS (xAI /v1/tts or OpenAI /v1/audio/speech).
   * Returns { ok: true, audioEl } once playback starts, or { ok: false, reason } to allow fallback.
   */
  async speakWithProviderTTS(
    text,
    { providerId, apiKey, xaiVoice = "ara", openaiVoice = "nova", onStart, onEnd, onError } = {}
  ) {
    const clean = (text || "").trim();
    if (!clean || this.muted || !apiKey) return { ok: false, reason: "skipped" };
    if (providerId !== "xai" && providerId !== "openai") return { ok: false, reason: "unsupported" };

    const token = ++this._speakToken;
    this._clearTimers();
    const abortCtrl = new AbortController();
    this._ttsAbort = abortCtrl;

    let url = "";
    let body = null;
    if (providerId === "xai") {
      url = "https://api.x.ai/v1/tts";
      body = JSON.stringify({
        text: clean,
        voice_id: xaiVoice || "ara",
        language: "ru",
      });
    } else if (providerId === "openai") {
      url = "https://api.openai.com/v1/audio/speech";
      body = JSON.stringify({
        model: "tts-1",
        voice: openaiVoice || "nova",
        input: clean,
        response_format: "mp3",
      });
    }

    let resp;
    try {
      resp = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body,
        signal: abortCtrl.signal,
      });
    } catch (err) {
      if (err?.name === "AbortError") return { ok: false, reason: "aborted" };
      return { ok: false, reason: "network" };
    }

    if (token !== this._speakToken) return { ok: false, reason: "cancelled" };
    if (!resp.ok) {
      return { ok: false, reason: `http_${resp.status}` };
    }

    let blob;
    try {
      blob = await resp.blob();
    } catch (_) {
      return { ok: false, reason: "blob_error" };
    }
    if (token !== this._speakToken || !blob || blob.size < 64) {
      return { ok: false, reason: "empty_audio" };
    }

    const el = this._ensureAudioElement();
    this._ensureAudioContext();
    if (this._currentBlobUrl) {
      try { URL.revokeObjectURL(this._currentBlobUrl); } catch (_) {}
    }
    const blobUrl = URL.createObjectURL(blob);
    this._currentBlobUrl = blobUrl;

    return await new Promise((resolve) => {
      let settled = false;
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        if (token === this._speakToken) onEnd?.();
      };

      el.onplay = () => {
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
        if (!settled) {
          settled = true;
          resolve({ ok: false, reason: "audio_decode_error" });
        } else {
          onError?.("Ошибка воспроизведения аудио.");
          done();
        }
      };

      el.volume = 1;
      el.src = blobUrl;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            if (!settled) {
              settled = true;
              onStart?.(el);
              resolve({ ok: true, audioEl: el });
            }
          })
          .catch((err) => {
            if (!settled) {
              settled = true;
              resolve({ ok: false, reason: err?.name === "NotAllowedError" ? "autoplay_blocked" : "play_failed" });
            }
          });
      }
    });
  }

  /**
   * Speak Russian text via browser SpeechSynthesis with chunking, safe cancel,
   * Chrome stall watchdog, and mobile startup watchdog.
   * Returns { started: boolean, warning?: string }.
   */
  speakBrowser(text, { onStart, onBoundary, onEnd, onError } = {}) {
    const clean = (text || "").trim();
    if (!clean || this.muted) return { started: false };
    if (!this.supported) {
      return {
        started: false,
        warning: "В этом браузере нет встроенного синтеза речи (SpeechSynthesis). Используйте Safari или Chrome.",
      };
    }

    this._refreshVoices();
    const wasSpeaking = window.speechSynthesis.speaking || window.speechSynthesis.pending;
    this.cancel();
    const token = this._speakToken;

    const voice = this.getSelectedVoice();
    const chunks = splitIntoSpeechChunks(clean, 175);
    if (!chunks.length) return { started: false };

    let warning = "";
    if (this.voices.length > 0 && !this.hasRussianVoice()) {
      warning = "На телефоне не найден русский системный голос — озвучка может звучать с акцентом или молчать.";
    }

    const startQueue = () => {
      if (token !== this._speakToken || this.muted) return;
      try {
        window.speechSynthesis.resume();
      } catch (_) {}

      let startedAny = false;
      let finished = false;
      let completedChunks = 0;

      const finishAll = () => {
        if (finished) return;
        finished = true;
        this._clearTimers();
        this._activeUtterances = [];
        if (token === this._speakToken) onEnd?.();
      };

      // Watchdog: if mobile Safari/Chrome silently dropped speechSynthesis.speak()
      this._startWatchdog = setTimeout(() => {
        if (token !== this._speakToken || startedAny || finished) return;
        if (!window.speechSynthesis.speaking) {
          onError?.(
            "Браузер не запустил озвучку (ограничение автовоспроизведения на телефоне или нет голоса). Нажмите значок 🔊 на сообщении."
          );
          finishAll();
        }
      }, 2600);

      // Chrome long-utterance pause bug workaround
      this._chromeWatchdog = setInterval(() => {
        if (token !== this._speakToken || finished) {
          clearInterval(this._chromeWatchdog);
          return;
        }
        try {
          if (window.speechSynthesis.paused) {
            window.speechSynthesis.resume();
          }
        } catch (_) {}
      }, 3500);

      const utterances = chunks.map((chunk) => {
        const utt = new SpeechSynthesisUtterance(chunk.text);
        utt.lang = voice?.lang && voice.lang.toLowerCase().startsWith("ru") ? voice.lang : "ru-RU";
        if (voice && voice.lang.toLowerCase().startsWith("ru")) {
          try { utt.voice = voice; } catch (_) {}
        } else if (voice && !this.hasRussianVoice()) {
          // Leave voice unset so OS picks default ru-RU if available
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
          let msg = "Ошибка озвучки в браузере. Нажмите 🔊 на сообщении, чтобы повторить.";
          if (errCode === "not-allowed") {
            msg = "Браузер заблокировал автозапуск звука. Нажмите 🔊 на сообщении аватара.";
          } else if (errCode === "language-unavailable" || errCode === "voice-unavailable") {
            msg = "Русский голос не установлен на устройстве. Выберите другой голос в настройках или используйте голос провайдера.";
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
          onError?.("Не удалось запустить озвучку в браузере.");
          finishAll();
          break;
        }
      }
    };

    // Delay slightly after cancel() to prevent iOS Safari / Android Chrome from dropping the new utterance
    if (wasSpeaking) {
      this._pendingDelayTimer = setTimeout(startQueue, 60);
    } else {
      startQueue();
    }

    return { started: true, warning };
  }
}

export class VoiceInputManager {
  constructor({ onInterim, onResult, onStateChange, onError } = {}) {
    const SR = typeof window !== "undefined"
      ? (window.SpeechRecognition || window.webkitSpeechRecognition)
      : null;
    this.supported = !!SR;
    this._SR = SR;
    this._recognition = null;
    this.listening = false;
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
      this.onError?.(
        "Голосовой ввод не поддерживается в этом браузере. Используйте Chrome или Safari по HTTPS, либо напишите текст."
      );
      return false;
    }

    try {
      const rec = new this._SR();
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
        this.onStateChange?.(false);
      };

      this._recognition = rec;
      rec.start();
      return true;
    } catch (_) {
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
    this.onStateChange?.(false);
  }
}
