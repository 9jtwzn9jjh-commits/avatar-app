/**
 * Browser SpeechSynthesis (female ru-RU preferred, normal speed)
 * and SpeechRecognition (ru-RU) with graceful fallbacks.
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

export function scoreRussianFemaleVoice(voice) {
  const lang = (voice.lang || "").toLowerCase();
  const name = voice.name || "";
  let score = 0;

  if (lang === "ru-ru" || lang === "ru_ru") score += 100;
  else if (lang.startsWith("ru")) score += 85;
  else return -100;

  // Prefer higher-quality / natural / enhanced voices
  if (/natural|neural|enhanced|premium|online/i.test(name)) score += 30;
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

export class SpeechManager {
  constructor() {
    this.supported = typeof window !== "undefined" && "speechSynthesis" in window;
    this.voices = [];
    this.selectedVoiceURI = "";
    this.muted = false;
    this.rate = 1.0;
    this._onVoicesChangedCallbacks = [];
    this._activeUtterance = null;

    if (this.supported) {
      this._refreshVoices();
      window.speechSynthesis.addEventListener?.("voiceschanged", () => this._refreshVoices());
      // Fallback for Safari where onvoiceschanged is a property
      if ("onvoiceschanged" in window.speechSynthesis) {
        window.speechSynthesis.onvoiceschanged = () => this._refreshVoices();
      }
    }
  }

  _refreshVoices() {
    if (!this.supported) return;
    const raw = window.speechSynthesis.getVoices() || [];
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

  cancel() {
    if (this.supported) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {
        // ignore
      }
    }
    this._activeUtterance = null;
  }

  /**
   * Speak Russian text. Returns true if speechSynthesis actually started an utterance,
   * or false if muted / unsupported / no voices available (caller should still animate visemes).
   */
  speak(text, { onStart, onBoundary, onEnd, onError } = {}) {
    const clean = (text || "").trim();
    if (!clean || this.muted || !this.supported) {
      return false;
    }

    this._refreshVoices();
    this.cancel();

    const voice = this.getSelectedVoice();
    // In headless browsers without TTS engine voices, avoid hanging on silent utterance
    if (!voice && this.voices.length === 0) {
      return false;
    }

    try {
      const utt = new SpeechSynthesisUtterance(clean);
      utt.lang = voice?.lang || "ru-RU";
      if (voice) utt.voice = voice;
      utt.rate = this.rate;
      utt.pitch = 1.0;
      utt.volume = 1.0;

      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        if (this._activeUtterance === utt) this._activeUtterance = null;
        if (onEnd) onEnd();
      };

      utt.onstart = () => {
        if (onStart) onStart();
      };
      utt.onboundary = (ev) => {
        if (onBoundary && typeof ev.charIndex === "number") {
          onBoundary(ev.charIndex, ev);
        }
      };
      utt.onend = done;
      utt.onerror = (ev) => {
        if (onError) onError(ev);
        done();
      };

      this._activeUtterance = utt;
      window.speechSynthesis.speak(utt);
      return true;
    } catch (err) {
      if (onError) onError(err);
      return false;
    }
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
        "Голосовой ввод не поддерживается в этом браузере. Используйте Chrome или Safari по HTTPS, либо напишите сообщение текстом."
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
          msg = "Речь не распознана. Нажмите на микрофон и попробуйте сказать чуть громче.";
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
      } catch (_) {
        // ignore
      }
    }
    this.listening = false;
    this.onStateChange?.(false);
  }
}
