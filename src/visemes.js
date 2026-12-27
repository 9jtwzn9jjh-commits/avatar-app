/**
 * Russian text-to-viseme mapping & continuous coarticulated audio-aligned lip-sync driver (v4.0).
 * - Drives continuous 2D speech parameters (openness 0..4, shape 0..4, pbm 0..1, fv 0..1)
 *   for 60 FPS GPU optical-flow morphing with jaw/chin/cheek motion.
 * - Lookahead coarticulation blends smoothly between neighboring phonemes (zero sprite cuts!).
 * - Moderate conversational amplitude (no gaping A or fish-mouth O).
 * - Feeds smoothed speech energy & syllable emphasis to AvatarController for upper-face life & phrasing nods.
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
  a: "A", o: "O", u: "U", w: "U", e: "E", i: "IY", y: "IY",
  p: "PBM", b: "PBM", m: "PBM", f: "FV", v: "FV",
  s: "SZC", z: "SZC", c: "SZC", x: "SZC",
  t: "TDNL", d: "TDNL", n: "TDNL", l: "TDNL",
  r: "R", k: "KGH", g: "KGH", h: "KGH", q: "KGH", j: "SHZH",
};

// Coarticulated targets in our dense 8x5 parametric grid (open: 0..7, shape: 0..4):
// Distinct conversational vowel heights & shapes: rounded U/O vs neutral A vs spread E/IY
export const VISEME_TARGETS = {
  rest: { open: 0.0, shape: 2.0, pbm: 0, fv: 0 },
  PBM:  { open: 0.0, shape: 2.0, pbm: 1, fv: 0 },
  FV:   { open: 0.65, shape: 2.4, pbm: 0, fv: 1 },
  A:    { open: 6.4, shape: 2.0, pbm: 0, fv: 0 },
  O:    { open: 5.1, shape: 0.65, pbm: 0, fv: 0 },
  U:    { open: 3.5, shape: 0.0, pbm: 0, fv: 0 },
  E:    { open: 4.9, shape: 3.75, pbm: 0, fv: 0 },
  IY:   { open: 3.3, shape: 4.0, pbm: 0, fv: 0 },
  SHZH: { open: 2.0, shape: 0.25, pbm: 0, fv: 0 },
  SZC:  { open: 1.45, shape: 3.45, pbm: 0, fv: 0 },
  TDNL: { open: 2.15, shape: 2.6, pbm: 0, fv: 0 },
  R:    { open: 2.5, shape: 1.8, pbm: 0, fv: 0 },
  KGH:  { open: 2.7, shape: 2.0, pbm: 0, fv: 0 },
};

const VOWELS = new Set(["A", "O", "U", "E", "IY"]);

function charDurationUnit(ch, viseme) {
  if (viseme) {
    if (viseme === "PBM") return 1.02;
    if (viseme === "FV") return 0.90;
    if (VOWELS.has(viseme)) return 1.48;
    if (viseme === "SHZH" || viseme === "SZC") return 0.90;
    if (viseme === "R") return 0.78;
    return 0.72;
  }
  if (ch === "," || ch === ";" || ch === ":" || ch === "—") return 1.9;
  if (ch === "." || ch === "!" || ch === "?" || ch === "…") return 2.5;
  if (ch === " " || ch === "\n") return 0.34;
  return 0;
}

export function charToViseme(ch) {
  const lower = ch.toLowerCase();
  return CYR_TO_VISEME[lower] || LAT_TO_VISEME[lower] || null;
}

export function buildVisemeTimeline(text, rate = 1.0) {
  const safeRate = Math.max(0.6, Math.min(2.0, rate || 1.0));
  const secPerUnit = 1 / (14.0 * safeRate);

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
    end: cursor + 0.10,
    charStart: text.length,
    charEnd: text.length,
  });

  return {
    text,
    events: raw,
    totalDuration: Math.max(0.25, cursor + 0.10),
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
    this._startWithAudioCount = 0;
    this._audioTicks = 0;
    this._smoothAudioLevel = 0;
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
   * Drive continuous coarticulated mouth parameters synced to a real playing HTMLAudioElement + decoded RMS envelope.
   */
  startWithAudio(
    text,
    audioEl,
    getAudioLevel,
    { emotionCues = [], onEmotionCue = null, onComplete = null, onStop = null, audioWindow = null } = {}
  ) {
    this.stop();
    this._startWithAudioCount++;
    this._timeline = buildVisemeTimeline(text, 1.0);
    this._emotionCues = emotionCues;
    this._onEmotionCue = onEmotionCue;
    this._onComplete = onComplete;
    this._onStop = onStop;
    this._lastCueIndex = -1;
    this._playing = true;
    this._externalEndControlled = true;
    this._startPerfMs = performance.now();

    const tick = (nowMs) => {
      if (!this._playing) return;
      this._audioTicks++;

      const rawDur = audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0.12
        ? audioEl.duration
        : null;
      const winEndValid = audioWindow && Number.isFinite(audioWindow.endSec) && audioWindow.endSec > 0.12
        ? audioWindow.endSec
        : null;
      const dur = rawDur || winEndValid || this._timeline.totalDuration;

      const curTime = audioEl && Number.isFinite(audioEl.currentTime) && audioEl.currentTime > 0
        ? audioEl.currentTime
        : Math.max(0, (nowMs - this._startPerfMs) / 1000);

      const winStart = audioWindow && Number.isFinite(audioWindow.startSec) && audioWindow.startSec >= 0 && audioWindow.startSec < dur - 0.08
        ? audioWindow.startSec
        : 0;
      const winEnd = winEndValid && winEndValid > winStart + 0.08
        ? Math.min(dur, winEndValid)
        : dur;

      let level = typeof getAudioLevel === "function" ? getAudioLevel() : null;
      if (audioEl && (audioEl.paused || audioEl.ended)) level = 0;

      if (curTime < winStart - 0.04 || curTime > winEnd + 0.06) {
        this._lastWeights = { rest: 1.0 };
        this.avatar?.setSpeechEnergy?.(0);
        this.avatar?.setMouthTarget?.({ open: 0, shape: 2.0, pbm: 0, fv: 0, active: false });
        this.avatar?.setViseme?.("rest", 1.0);
      } else {
        const activeSpan = Math.max(0.15, winEnd - winStart);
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

    const hasAudio = typeof audioLevel === "number" && Number.isFinite(audioLevel);

    // True silence/pause in real audio -> smoothly close mouth to rest
    if (hasAudio && audioLevel < 0.025) {
      this._lastWeights = { rest: 1.0 };
      this.avatar?.setSpeechEnergy?.(0);
      this.avatar?.setMouthTarget?.({ open: 0, shape: 2.0, pbm: 0, fv: 0, active: false });
      this.avatar?.setVisemeWeights?.({ rest: 1.0 });
      return;
    }

    // Smooth audio RMS slightly to prevent micro-jitter flapping while keeping crisp syllable peaks
    if (hasAudio) {
      this._smoothAudioLevel += (audioLevel - this._smoothAudioLevel) * 0.38;
    } else {
      this._smoothAudioLevel = 0.65;
    }
    const energy = hasAudio ? Math.min(1.0, Math.pow(Math.max(0, this._smoothAudioLevel), 0.62)) : 0.75;
    this.avatar?.setSpeechEnergy?.(energy);

    // Anticipatory vowel coarticulation: consonants inherit 55% of the upcoming vowel's rounding/spread
    // so rounded O/U and spread E/IY hold long enough to read clearly in motion!
    const tCur = VISEME_TARGETS[cur.viseme] || VISEME_TARGETS.rest;
    const tNext = next ? (VISEME_TARGETS[next.viseme] || VISEME_TARGETS.rest) : VISEME_TARGETS.rest;
    let curShape = tCur.shape;
    if (!VOWELS.has(cur.viseme) && cur.viseme !== "rest" && cur.viseme !== "PBM") {
      for (let k = idx + 1; k <= Math.min(events.length - 1, idx + 2); k++) {
        if (VOWELS.has(events[k].viseme)) {
          const vTarget = VISEME_TARGETS[events[k].viseme];
          curShape = curShape + (vTarget.shape - curShape) * 0.55;
          break;
        }
      }
    }

    const coartBlend = localU > 0.72 ? (localU - 0.72) / 0.28 : 0;
    const sBlend = coartBlend * coartBlend * (3 - 2 * coartBlend);
    const targetShape = curShape + (tNext.shape - curShape) * (sBlend * 0.35);

    // Openness driven by both phoneme target AND smoothed live syllable RMS (0..7 dense grid)
    const audioOpenBoost = hasAudio ? (0.38 + 0.78 * energy) : 0.88;
    let targetOpen = (tCur.open + (tNext.open - tCur.open) * (sBlend * 0.25)) * audioOpenBoost;

    if (cur.viseme === "rest" && hasAudio && this._smoothAudioLevel > 0.14) {
      targetOpen = Math.max(targetOpen, 1.2 + energy * 1.8);
    }
    targetOpen = Math.max(0, Math.min(7.0, targetOpen));

    const pbm = cur.viseme === "PBM" ? (localU < 0.85 ? 1.0 : 1.0 - (localU - 0.85) / 0.15) : 0;
    const fv = cur.viseme === "FV" ? (localU < 0.82 ? 1.0 : 1.0 - (localU - 0.82) / 0.18) : 0;
    if (pbm > 0.35) targetOpen = 0;

    this.avatar?.setMouthTarget?.({
      open: targetOpen,
      shape: targetShape,
      pbm,
      fv,
      active: true,
    });

    // Also maintain viseme weights for telemetry / E2E compatibility
    const weights = {};
    if (pbm > 0.35) weights.PBM = pbm;
    else if (fv > 0.35) weights.FV = fv;
    else if (cur.viseme !== "rest") weights[cur.viseme] = Math.min(1, targetOpen / 5.5);
    else weights.rest = 1.0;
    this._lastWeights = weights;
    this.avatar?.setVisemeWeights?.(weights);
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
    this._lastWeights = { rest: 1.0 };
    this.avatar?.setSpeechEnergy?.(0);
    this.avatar?.setMouthTarget?.({ open: 0, shape: 2.0, pbm: 0, fv: 0, active: false });
    if (this.avatar) {
      this.avatar.setViseme("rest", 1.0);
    }
    if (onStop) onStop();
  }
}
