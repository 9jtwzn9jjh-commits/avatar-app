/**
 * Russian text-to-viseme mapping & audio-envelope-aligned multi-step lip-sync driver (v5.0).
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

export const VISEME_STEP_PEAKS = {
  rest: 0.0,
  PBM:  2.8,
  A:    2.55,
  O:    2.35,
  U:    2.15,
  E:    2.30,
  IY:   2.20,
  FV:   2.35,
  SHZH: 2.20,
  SZC:  1.95,
  TDNL: 2.05,
  R:    2.00,
  KGH:  2.10,
};

const VOWELS = new Set(["A", "O", "U", "E", "IY"]);

function charDurationUnit(ch, viseme) {
  if (viseme) {
    if (viseme === "PBM") return 1.05;
    if (viseme === "FV") return 0.90;
    if (VOWELS.has(viseme)) return 1.55;
    if (viseme === "SHZH" || viseme === "SZC") return 0.90;
    if (viseme === "R") return 0.78;
    return 0.72;
  }
  if (ch === "," || ch === ";" || ch === ":" || ch === "—") return 1.8;
  if (ch === "." || ch === "!" || ch === "?" || ch === "…") return 2.2;
  if (ch === " " || ch === "\n") return 0.30;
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
    end: cursor + 0.08,
    charStart: text.length,
    charEnd: text.length,
  });

  let cum = 0;
  for (const ev of raw) {
    ev.cumStart = cum;
    const weight = ev.viseme === "rest" ? 0.06 : (VOWELS.has(ev.viseme) ? 1.25 : 0.85);
    cum += (ev.end - ev.start) * weight;
    ev.cumEnd = cum;
  }

  return {
    text,
    events: raw,
    totalDuration: Math.max(0.25, cursor + 0.08),
    totalActivity: Math.max(0.01, cum),
  };
}

function buildCumulativeAudio(envelope, fps, winStart, winEnd) {
  if (!envelope || !envelope.length || !fps) return null;
  const i0 = Math.max(0, Math.floor(winStart * fps));
  const i1 = Math.min(envelope.length - 1, Math.ceil(winEnd * fps));
  if (i1 <= i0 + 2) return null;
  const len = i1 - i0 + 1;
  const cum = new Float32Array(len);
  let acc = 0;
  for (let i = 0; i < len; i++) {
    const v = Math.max(0, envelope[i0 + i] || 0);
    const w = v > 0.04 ? (0.18 + Math.pow(v, 0.65)) : 0.015;
    acc += w;
    cum[i] = acc;
  }
  if (acc <= 0.001) return null;
  for (let i = 0; i < len; i++) cum[i] /= acc;
  return { cum, i0, fps };
}

function mapActivityToTimelineTime(timeline, frac) {
  const target = Math.max(0, Math.min(1, frac)) * timeline.totalActivity;
  const events = timeline.events;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (target <= ev.cumEnd || i === events.length - 1) {
      const span = Math.max(1e-5, ev.cumEnd - ev.cumStart);
      const u = Math.max(0, Math.min(1, (target - ev.cumStart) / span));
      return ev.start + u * (ev.end - ev.start);
    }
  }
  return timeline.totalDuration;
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

  get isPlaying() { return this._playing; }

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

  startWithAudio(
    text,
    audioEl,
    getAudioLevel,
    {
      emotionCues = [],
      onEmotionCue = null,
      onComplete = null,
      onStop = null,
      audioWindow = null,
      audioEnvelope = null,
      envelopeFps = 50,
    } = {}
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
    this._smoothAudioLevel = 0;
    this.avatar?.setSpeechEnvelope?.(audioEnvelope, envelopeFps || 50, audioEl, audioWindow);

    let cumAudioCache = null;

    const tick = (nowMs) => {
      if (!this._playing) return;
      this._audioTicks++;

      const rawDur = audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0.12
        ? audioEl.duration : null;
      const winEndValid = audioWindow && Number.isFinite(audioWindow.endSec) && audioWindow.endSec > 0.12
        ? audioWindow.endSec : null;
      const dur = rawDur || winEndValid || this._timeline.totalDuration;

      const curTime = audioEl && Number.isFinite(audioEl.currentTime) && audioEl.currentTime > 0
        ? audioEl.currentTime : Math.max(0, (nowMs - this._startPerfMs) / 1000);

      const winStart = audioWindow && Number.isFinite(audioWindow.startSec) && audioWindow.startSec >= 0 && audioWindow.startSec < dur - 0.08
        ? audioWindow.startSec : 0;
      const winEnd = winEndValid && winEndValid > winStart + 0.08
        ? Math.min(dur, winEndValid) : dur;

      if (!cumAudioCache && audioEnvelope && audioEnvelope.length > 4) {
        cumAudioCache = buildCumulativeAudio(audioEnvelope, envelopeFps || 50, winStart, winEnd);
      }

      let level = typeof getAudioLevel === "function" ? getAudioLevel() : null;
      if (audioEl && (audioEl.paused || audioEl.ended)) level = 0;

      if (curTime < winStart - 0.03 || curTime > winEnd + 0.05) {
        this._lastWeights = { rest: 1.0 };
        this.avatar?.setSpeechEnergy?.(0);
        this.avatar?.setVisemeTarget?.({ viseme: "rest", step: 0, active: false });
        this.avatar?.setViseme?.("rest", 1.0);
      } else {
        let mappedT;
        if (cumAudioCache) {
          const idx = Math.max(0, Math.min(cumAudioCache.cum.length - 1, Math.round(curTime * cumAudioCache.fps) - cumAudioCache.i0));
          mappedT = mapActivityToTimelineTime(this._timeline, cumAudioCache.cum[idx]);
        } else {
          const activeSpan = Math.max(0.15, winEnd - winStart);
          const progress = Math.max(0, Math.min(1, (curTime - winStart) / activeSpan));
          mappedT = progress * this._timeline.totalDuration;
        }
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
      if (t < events[i].end) { idx = i; break; }
    }
    const cur = events[idx];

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

    if (hasAudio && audioLevel < 0.03) {
      this._smoothAudioLevel *= 0.6;
      this._lastWeights = { rest: 1.0 };
      this.avatar?.setSpeechEnergy?.(0);
      this.avatar?.setVisemeTarget?.({ viseme: "rest", step: 0, active: false });
      this.avatar?.setVisemeWeights?.({ rest: 1.0 });
      return;
    }

    if (hasAudio) {
      this._smoothAudioLevel += (audioLevel - this._smoothAudioLevel) * 0.30;
    } else {
      this._smoothAudioLevel = 0.62;
    }
    const energy = hasAudio ? Math.min(1.0, Math.pow(Math.max(0, this._smoothAudioLevel), 0.58)) : 0.72;
    this.avatar?.setSpeechEnergy?.(energy);

    let vis = cur.viseme;
    if (vis === "rest" && hasAudio && this._smoothAudioLevel > 0.12) {
      if (idx + 1 < events.length && events[idx + 1].viseme !== "rest") vis = events[idx + 1].viseme;
      else if (idx > 0 && events[idx - 1].viseme !== "rest") vis = events[idx - 1].viseme;
      else vis = "A";
    }

    const peak = VISEME_STEP_PEAKS[vis] ?? 0;
    let step = 0;
    if (vis === "PBM") {
      step = 2.8;
    } else if (vis !== "rest") {
      const envScale = hasAudio ? (0.38 + 0.62 * energy) : 0.82;
      step = Math.max(0.45, Math.min(2.75, peak * envScale));
    }

    this.avatar?.setVisemeTarget?.({ viseme: vis, step, active: vis !== "rest" });

    const weights = {};
    if (vis !== "rest") weights[vis] = Math.min(1, step / 3.0);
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
    this._smoothAudioLevel = 0;
    this._lastWeights = { rest: 1.0 };
    this.avatar?.clearSpeechEnvelope?.();
    this.avatar?.setSpeechEnergy?.(0);
    this.avatar?.setVisemeTarget?.({ viseme: "rest", step: 0, active: false });
    if (this.avatar) this.avatar.setViseme("rest", 1.0);
    if (onStop) onStop();
  }
}
