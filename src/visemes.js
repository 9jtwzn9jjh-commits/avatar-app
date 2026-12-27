/**
 * Russian text-to-viseme mapping & real-time audio-aligned lip-sync driver (v2.3).
 * - Crisp single-mouth phoneme transitions (zero translucent double-mouth alpha ghosting)
 * - Clean rest closure during audio silences and pauses
 * - Distinct vowel/consonant mouth shapes, crisp full lip closure on м/п/б, visible teeth on ф/в
 * - Audio-envelope alignment (stripping leading/trailing TTS silence) and synchronized emotion/action cues
 */

export const CYR_TO_VISEME = {
  а: "A", я: "A",
  о: "O", ё: "O",
  у: "U", ю: "U",
  э: "E", е: "E",
  и: "IY", ы: "IY", й: "IY",
  п: "PBM", б: "PBM", м: "PBM",
  ф: "FV", в: "FV",
  ш: "SHZH", ж: "SHZH", ч: "SHZH", щ: "SHZH",
  с: "SZC", з: "SZC", ц: "SZC",
  т: "TDNL", д: "TDNL", н: "TDNL", л: "TDNL",
  р: "R",
  к: "KGH", г: "KGH", х: "KGH",
};

const LAT_TO_VISEME = {
  a: "A",
  o: "O",
  u: "U", w: "U",
  e: "E",
  i: "IY", y: "IY",
  p: "PBM", b: "PBM", m: "PBM",
  f: "FV", v: "FV",
  s: "SZC", z: "SZC", c: "SZC", x: "SZC",
  t: "TDNL", d: "TDNL", n: "TDNL", l: "TDNL",
  r: "R",
  k: "KGH", g: "KGH", h: "KGH", q: "KGH",
  j: "SHZH",
};

const VOWELS = new Set(["A", "O", "U", "E", "IY"]);

function charDurationUnit(ch, viseme) {
  if (viseme) {
    // Give bilabials (м/п/б) and labiodentals (ф/в) enough hold to read crisply on screen
    if (viseme === "PBM") return 1.15;
    if (viseme === "FV") return 0.96;
    if (VOWELS.has(viseme)) return 1.38;
    if (viseme === "SHZH" || viseme === "SZC") return 0.98;
    if (viseme === "R") return 0.78;
    return 0.74;
  }
  if (ch === "," || ch === ";" || ch === ":" || ch === "—") return 2.2;
  if (ch === "." || ch === "!" || ch === "?" || ch === "…") return 3.2;
  if (ch === " " || ch === "\n") return 0.48;
  return 0;
}

export function charToViseme(ch) {
  const lower = ch.toLowerCase();
  return CYR_TO_VISEME[lower] || LAT_TO_VISEME[lower] || null;
}

export function buildVisemeTimeline(text, rate = 1.0) {
  const safeRate = Math.max(0.6, Math.min(2.0, rate || 1.0));
  const secPerUnit = 1 / (14.2 * safeRate);

  const raw = [];
  let cursor = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const vis = charToViseme(ch);
    const units = charDurationUnit(ch, vis);
    if (units <= 0) continue;

    const dur = units * secPerUnit;
    const targetVis = vis || "rest";

    const prev = raw[raw.length - 1];
    if (prev && prev.viseme === targetVis && targetVis === "rest") {
      prev.end = cursor + dur;
      prev.charEnd = i + 1;
    } else if (
      prev &&
      prev.viseme === targetVis &&
      targetVis !== "PBM" &&
      targetVis !== "FV" &&
      dur < 0.085
    ) {
      prev.end = cursor + dur;
      prev.charEnd = i + 1;
    } else {
      raw.push({
        viseme: targetVis,
        start: cursor,
        end: cursor + dur,
        charStart: i,
        charEnd: i + 1,
      });
    }
    cursor += dur;
  }

  raw.push({
    viseme: "rest",
    start: cursor,
    end: cursor + 0.12,
    charStart: text.length,
    charEnd: text.length,
  });

  return {
    text,
    events: raw,
    totalDuration: Math.max(0.25, cursor + 0.12),
  };
}

export class VisemePlayer {
  constructor(avatar) {
    this.avatar = avatar;
    this._timeline = null;
    this._playing = false;
    this._startPerfMs = 0;
    this._timeOffsetSec = 0;
    this._rafId = null;
    this._safetyTimer = null;
    this._onComplete = null;
    this._onStop = null;
    this._onEmotionCue = null;
    this._emotionCues = [];
    this._lastCueIndex = -1;
    this._hasBoundarySync = false;
    this._lastWeights = {};
    this._externalEndControlled = false;
  }

  get isPlaying() {
    return this._playing;
  }

  start(text, { rate = 1.0, emotionCues = [], onEmotionCue = null, onComplete = null, onStop = null } = {}) {
    this.stop();
    this._timeline = buildVisemeTimeline(text, rate);
    this._emotionCues = emotionCues;
    this._onEmotionCue = onEmotionCue;
    this._onComplete = onComplete;
    this._onStop = onStop;
    this._lastCueIndex = -1;
    this._hasBoundarySync = false;
    this._timeOffsetSec = 0;
    this._startPerfMs = performance.now();
    this._playing = true;
    this._externalEndControlled = false;

    const tick = (nowMs) => {
      if (!this._playing) return;
      const elapsed = Math.max(0, (nowMs - this._startPerfMs) / 1000 + this._timeOffsetSec);
      this._applyAtTime(elapsed, null);

      if (!this._externalEndControlled && elapsed >= this._timeline.totalDuration) {
        const done = this._onComplete;
        this._onStop = null;
        this.stop();
        if (done) done();
        return;
      }
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
    return this._timeline;
  }

  /**
   * Drive visemes synced to a real playing HTMLAudioElement + decoded RMS envelope.
   * Optional audioWindow ({ startSec, endSec }) trims leading/trailing silence in TTS audio
   * so phonemes land right on the spoken syllables.
   */
  startWithAudio(
    text,
    audioEl,
    getAudioLevel,
    { emotionCues = [], onEmotionCue = null, onComplete = null, onStop = null, audioWindow = null } = {}
  ) {
    this.stop();
    this._timeline = buildVisemeTimeline(text, 1.0);
    this._emotionCues = emotionCues;
    this._onEmotionCue = onEmotionCue;
    this._onComplete = onComplete;
    this._onStop = onStop;
    this._lastCueIndex = -1;
    this._playing = true;
    this._externalEndControlled = true;

    const tick = () => {
      if (!this._playing) return;
      const dur =
        audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0.1
          ? audioEl.duration
          : this._timeline.totalDuration;
      const curTime = audioEl ? Math.max(0, audioEl.currentTime || 0) : 0;

      const winStart = audioWindow && Number.isFinite(audioWindow.startSec) ? audioWindow.startSec : 0;
      const winEnd =
        audioWindow && Number.isFinite(audioWindow.endSec) && audioWindow.endSec > winStart + 0.08
          ? Math.min(dur, audioWindow.endSec)
          : dur;

      let level = typeof getAudioLevel === "function" ? getAudioLevel() : null;
      // A paused or ended audio element produces no sound, so keep the mouth closed.
      if (audioEl && (audioEl.paused || audioEl.ended)) level = 0;

      // Before audio speech starts or after audio speech ends -> cleanly rest
      if (curTime < winStart - 0.03 || curTime > winEnd + 0.04) {
        this._lastWeights = { rest: 1.0 };
        this.avatar._visemeSpeed = 32.0;
        this.avatar.setViseme("rest", 1.0);
      } else {
        const activeSpan = Math.max(0.12, winEnd - winStart);
        const progress = Math.max(0, Math.min(1, (curTime - winStart) / activeSpan));
        const mappedT = progress * this._timeline.totalDuration;
        this._applyAtTime(mappedT, level);
      }

      if (audioEl && audioEl.ended) {
        const done = this._onComplete;
        this._onStop = null;
        this.stop();
        if (done) done();
        return;
      }
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
    return this._timeline;
  }

  setExternalEndControlled(flag) {
    this._externalEndControlled = !!flag;
    clearTimeout(this._safetyTimer);
    this._safetyTimer = null;
    if (this._externalEndControlled && this._playing && this._timeline) {
      const maxMs = Math.max(12000, Math.round((this._timeline.totalDuration * 2.2 + 5) * 1000));
      this._safetyTimer = setTimeout(() => {
        if (this._playing) {
          const done = this._onComplete;
          this._onStop = null;
          this.stop();
          done?.();
        }
      }, maxMs);
    }
  }

  syncToCharIndex(charIndex) {
    if (!this._playing || !this._timeline) return;
    const ev =
      this._timeline.events.find((e) => e.charStart <= charIndex && charIndex < e.charEnd) ||
      this._timeline.events.find((e) => e.charStart >= charIndex);
    if (!ev) return;

    this._hasBoundarySync = true;
    const nowElapsed = (performance.now() - this._startPerfMs) / 1000 + this._timeOffsetSec;
    const drift = ev.start - nowElapsed;
    if (Math.abs(drift) > 0.04) {
      this._timeOffsetSec += drift * 0.85;
    }
  }

  _applyAtTime(t, audioLevel) {
    const tl = this._timeline;
    if (!tl || !tl.events.length) return;

    const events = tl.events;
    let idx = events.length - 1;
    for (let i = 0; i < events.length; i++) {
      if (t < events[i].end) {
        idx = i;
        break;
      }
    }
    const cur = events[idx];
    const next = idx + 1 < events.length ? events[idx + 1] : null;
    const localU = Math.max(0, Math.min(1, (t - cur.start) / Math.max(0.015, cur.end - cur.start)));

    // Trigger emotion + action cue matching current spoken character
    if (this._emotionCues.length && this._onEmotionCue) {
      const cIdx = this._emotionCues.findIndex(
        (c) => cur.charStart >= c.startChar && cur.charStart <= c.endChar
      );
      if (cIdx >= 0 && cIdx !== this._lastCueIndex) {
        this._lastCueIndex = cIdx;
        this._onEmotionCue(this._emotionCues[cIdx]);
      }
    }

    const weights = {};
    const hasAudio = typeof audioLevel === "number" && Number.isFinite(audioLevel);

    // Silence/pause in actual audio -> cleanly close mouth to natural rest
    if (hasAudio && audioLevel < 0.032) {
      weights.rest = 1.0;
      this.avatar._visemeSpeed = 30.0;
      this._lastWeights = weights;
      this.avatar.setVisemeWeights(weights);
      return;
    }

    const energyScale = hasAudio
      ? Math.min(1.18, 0.72 + audioLevel * 0.68)
      : 1.0;

    // Single-mouth crisp articulation: never overlap two different open vowels (prevents double-mouth ghosting!)
    // Use tight early handoff (localU > 0.80) so mouth snaps crisply into the next phoneme.
    const activeVis =
      next && next.viseme !== cur.viseme && localU > 0.80
        ? next.viseme
        : cur.viseme;

    if (activeVis === "PBM") {
      weights.PBM = 1.0;
    } else if (activeVis === "FV") {
      weights.FV = Math.min(1.0, 0.96 * Math.max(0.75, energyScale));
    } else if (activeVis !== "rest") {
      // Smooth opening/closing envelope on vowels so A/O pass naturally through their _50 intermediate
      const env = localU < 0.16 ? 0.55 + 0.45 * (localU / 0.16) : localU > 0.84 ? 0.62 : 1.0;
      const baseGain = VOWELS.has(activeVis) ? 0.96 : 0.88;
      weights[activeVis] = Math.min(1.0, baseGain * energyScale * env);
    } else if (hasAudio && audioLevel > 0.22) {
      // Audible tail during short punctuation slot -> gentle half-open vowel
      weights.TDNL = Math.min(0.45, audioLevel * 0.55);
    } else {
      weights.rest = 1.0;
    }

    if (weights.PBM > 0.35 || (this._lastWeights.PBM || 0) > 0.35) {
      this.avatar._visemeSpeed = 48.0;
    } else {
      this.avatar._visemeSpeed = 36.0;
    }
    this._lastWeights = weights;
    this.avatar.setVisemeWeights(weights);
  }

  stop() {
    const onStop = this._onStop;
    this._playing = false;
    this._externalEndControlled = false;
    this._onStop = null;
    clearTimeout(this._safetyTimer);
    this._safetyTimer = null;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._lastWeights = {};
    if (this.avatar) {
      this.avatar._visemeSpeed = 24.0;
      this.avatar.setViseme("rest", 1.0);
    }
    if (onStop) {
      try { onStop(); } catch {}
    }
  }
}
