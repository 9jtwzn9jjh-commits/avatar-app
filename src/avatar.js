/**
 * JESS v13 Full-Frame 24fps Video Playback Avatar Engine
 * - Whole-frame photographic 24fps playback of real living footage (idle + neutral speaking)
 *   with offline LivePortrait full-frame emotion variants baked onto identical source frames.
 * - Zero face patches, zero alpha crossfades, zero ghosting.
 * - Ahead-of-playback 24fps Viterbi contiguous-segment planner calibrated for moderate,
 *   varied conversational speech (rounded vowels, closures, no toothy grin outside happy).
 * - Smooth 0.33–0.42s full-frame emotion transitions & return-to-idle easing via pre-rendered
 *   33% and 67% LivePortrait intensity packs on matching frames.
 * - Thoughtful "thinking" dialogue state while waiting for LLM replies, occasional brief
 *   natural glance aside during idle, and pose-matched idle portals to prevent looped bobbing.
 * - Bounded memory on iPhone Safari: binary WebP frame packs decoded on-demand with lookahead
 *   into a strictly capped 24-frame ImageBitmap LRU cache (calling bitmap.close() on eviction).
 */

import {
  BehaviorDirector,
  MOTION_ACTIONS,
  ACTION_ALIASES,
  resolveCompatibleAction,
} from "./behavior_director.js?v=20261228g";

const ASSET_VERSION = "20261228g";

const VISEME_LIST = [
  "rest", "PBM", "A", "O", "U", "E", "IY", "FV", "SHZH", "SZC", "TDNL", "R", "KGH",
];

// Map any incoming emotion tag to one of our 6 full-frame emotion packs:
// calm | empathy | thinking | irony | surprise | happy
const EMOTION_MAP = {
  neutral:       "calm",
  calm:          "calm",
  warm:          "calm",
  friendly:      "calm",
  confident:     "calm",
  interest:      "calm",
  smile:         "happy",
  happy:         "happy",
  joy:           "happy",
  excited:       "happy",
  laughter:      "happy",
  thinking:      "thinking",
  focus:         "thinking",
  concentration: "thinking",
  frown:         "thinking",
  doubt:         "thinking",
  skeptical:     "irony",
  irony:         "irony",
  playful:       "irony",
  smirk:         "irony",
  empathy:       "empathy",
  compassion:    "empathy",
  sad:           "empathy",
  concern:       "empathy",
  apologetic:    "empathy",
  curious:       "surprise",
  surprise:      "surprise",
  surprised:     "surprise",
};

const ACTION_EMOTION_HINTS = {
  "brow.knit":      "thinking",
  "mouth.ponder":   "thinking",
  "brow.concern":   "empathy",
  "brow.arch":      "irony",
  "mouth.smirk":    "irony",
  "brow.flash":     "surprise",
  "smile.genuine":  "happy",
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Parse binary WebP frame pack: [u32 count, u32 offsets[count+1], webpBytes...]
 */
function parseFramePack(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const count = view.getUint32(0, true);
  const offsets = new Uint32Array(count + 1);
  for (let i = 0; i <= count; i++) {
    offsets[i] = view.getUint32(4 + i * 4, true);
  }
  const headerBytes = 4 + (count + 1) * 4;
  const data = new Uint8Array(arrayBuffer, headerBytes);
  return { count, offsets, data };
}

/**
 * Strictly bounded LRU cache of decoded ImageBitmaps (iPhone Safari memory safe).
 */
class FrameCache {
  constructor(maxEntries = 24) {
    this._max = maxEntries;
    this._map = new Map();
    this._inflight = new Map();
    this._useBitmap = typeof createImageBitmap === "function";
  }

  getSync(key) {
    const val = this._map.get(key);
    if (!val) return null;
    this._map.delete(key);
    this._map.set(key, val);
    return val;
  }

  preload(key, pack, index) {
    if (!pack || index < 0 || index >= pack.count) return;
    if (this._map.has(key) || this._inflight.has(key)) return;

    const start = pack.offsets[index];
    const end = pack.offsets[index + 1];
    const blob = new Blob([pack.data.subarray(start, end)], { type: "image/webp" });

    let prom;
    if (this._useBitmap) {
      prom = createImageBitmap(blob).catch(() => this._decodeViaImg(blob));
    } else {
      prom = this._decodeViaImg(blob);
    }

    const wrapped = prom
      .then((bmp) => {
        this._inflight.delete(key);
        if (!bmp) return null;
        this._put(key, bmp);
        return bmp;
      })
      .catch(() => {
        this._inflight.delete(key);
        return null;
      });

    this._inflight.set(key, wrapped);
  }

  _decodeViaImg(blob) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  }

  _put(key, bmp) {
    if (this._map.has(key)) {
      const old = this._map.get(key);
      this._map.delete(key);
      if (old && old !== bmp && typeof old.close === "function") {
        try { old.close(); } catch {}
      }
    }
    this._map.set(key, bmp);
    while (this._map.size > this._max) {
      const firstKey = this._map.keys().next().value;
      const evict = this._map.get(firstKey);
      this._map.delete(firstKey);
      if (evict && typeof evict.close === "function") {
        try { evict.close(); } catch {}
      }
    }
  }

  clear() {
    for (const bmp of this._map.values()) {
      if (bmp && typeof bmp.close === "function") {
        try { bmp.close(); } catch {}
      }
    }
    this._map.clear();
    this._inflight.clear();
  }
}

export class AvatarController {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this._assetBase = "./assets/jess_v13";
    this.manifest = null;

    this._ready = false;
    this._totalPackedFrames = 0;
    this._packs = {};
    this._neutralImg = null;
    this._torsoImg = null;
    this._cache = new FrameCache(56);
    this._lastDrawnFrame = null;

    // Live loop & timing (24 fps)
    this._running = false;
    this._rafId = null;
    this._lastTime = 0;
    this._fps = 24;
    this._frameAccum = 0;
    this._frameDt = 1 / 24;

    // Dialogue & playback state
    this._dialogueState = "idle"; // idle | listening | thinking | speaking
    this._mode = "idle";          // idle | speaking
    this._idleIdx = 0;
    this._spkIdx = 0;

    // Idle specials: thoughtful waiting & occasional brief glance aside + idle portals
    this._idleSpecial = null;     // { kind: "thinking"|"glance", phase?: "in"|"hold"|"out", idx: number, dir?: 1|-1 }
    this._idlePortalCooldown = 96;
    this._idleGlanceCooldown = 180;

    // Smooth multi-step full-frame emotion transitions (0.33–0.42s @ 24fps)
    this._curEmotion = "calm";
    this._targetEmotion = "calm";
    this._rawTargetEmotion = "calm";
    this._emoTrans = [];          // [{ pack: "trans33"|"trans67"|"calm", emo?: string, finalizeEmo?: string }]
    this._activeEmoStep = null;

    // Smooth return-to-idle easing queue
    this._exitToIdleQueue = [];   // [{ pack: string, emo?: string, spkIdx: number }]
    this._activeExitFrame = null;

    // Planned speech path (ahead-of-playback 24fps Viterbi)
    this._speechPlan = null;
    this._lastPlanSeg = -1;
    this._speechEnergy = 0;
    this._visCur = "rest";
    this._stepCur = 0;
    this._stepTarget = 0;
    this._curVisemes = {};
    this._audioEl = null;

    // Action log & compatibility director
    this._actionLog = [];
    this._headCur = { pitch: 0, yaw: 0, roll: 0 };
    this._transMap = new Map();   // "emo:spkIdx" -> idx in trans33 / trans67 pack
    this._transIndices = [];

    this.director = new BehaviorDirector({
      onAction: (id, opts) => this.playAction(id, opts),
    });

    if (options.width && options.height) {
      this.resize(options.width, options.height);
    }
  }

  _assetUrl(rel) {
    const sep = rel.includes("?") ? "&" : "?";
    return `${this._assetBase}/${rel}${sep}v=${ASSET_VERSION}`;
  }

  _loadImg(relPath) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = (e) => reject(new Error(`Failed to load ${relPath}: ${e?.message || ""}`));
      img.src = this._assetUrl(relPath);
    });
  }

  async _loadPack(relPath) {
    const resp = await fetch(this._assetUrl(relPath));
    if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${relPath}`);
    const buf = await resp.arrayBuffer();
    return parseFramePack(buf);
  }

  async load(modelOrBaseUrl, _expressionsUrl, onProgress) {
    return this.loadModel(modelOrBaseUrl, onProgress);
  }

  getAvailableVisemes() {
    return [...VISEME_LIST];
  }

  getAvailableEmotions() {
    return Object.keys(EMOTION_MAP);
  }

  async loadModel(assetBase, onProgress) {
    this._assetBase = assetBase || "./assets/jess_v13";
    onProgress?.(0.05);

    const manResp = await fetch(this._assetUrl("manifest.json"));
    if (!manResp.ok) throw new Error(`Manifest HTTP ${manResp.status}`);
    this.manifest = await manResp.json();
    this._fps = this.manifest.fps || 24;
    this._frameDt = 1 / this._fps;

    // Build trans33 / trans67 lookup map (both share identical emo x frameIndices layout)
    const tr = this.manifest.trans;
    if (tr && Array.isArray(tr.emotions) && Array.isArray(tr.frameIndices)) {
      this._transIndices = tr.frameIndices;
      let k = 0;
      for (const emo of tr.emotions) {
        for (const spkIdx of tr.frameIndices) {
          this._transMap.set(`${emo}:${spkIdx}`, k++);
        }
      }
    }

    onProgress?.(0.15);

    // Paint neutral + torso immediately for zero-blank startup
    const [neutralImg, torsoImg] = await Promise.all([
      this._loadImg("neutral.webp"),
      this._loadImg("torso_ext.webp").catch(() => null),
    ]);
    this._neutralImg = neutralImg;
    this._torsoImg = torsoImg;
    this._lastDrawnFrame = neutralImg;
    this._drawFrame(neutralImg);
    onProgress?.(0.28);

    // Fetch all frame packs in parallel
    const packEntries = Object.entries(this.manifest.packs || {});
    let doneCount = 0;
    await Promise.all(
      packEntries.map(async ([name, file]) => {
        const pack = await this._loadPack(file);
        this._packs[name] = pack;
        this._totalPackedFrames += pack.count;
        doneCount++;
        onProgress?.(0.28 + 0.68 * (doneCount / Math.max(1, packEntries.length)));
      })
    );

    // Pre-decode first 5 idle frames so 24fps loop starts seamlessly on tick 1
    for (let i = 0; i < 5; i++) {
      this._cache.preload(`idle:${i}`, this._packs.idle, i);
    }

    this._ready = true;
    onProgress?.(1.0);
    this._renderCurrent();
  }

  resize(width, height) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this._renderCurrent();
    }
  }

  startLiveLoop() {
    if (this._running) return;
    this._running = true;
    this._lastTime = performance.now();
    const loop = (now) => {
      if (!this._running) return;
      const dt = Math.min(0.1, Math.max(0, (now - this._lastTime) / 1000));
      this._lastTime = now;
      this._step(dt, now);
      this._rafId = requestAnimationFrame(loop);
    };
    this._rafId = requestAnimationFrame(loop);
  }

  stopLiveLoop() {
    this._running = false;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  dispose() {
    this.stopLiveLoop();
    this._cache.clear();
    this._packs = {};
    this._ready = false;
  }

  setDialogueState(state) {
    const prev = this._dialogueState;
    this._dialogueState = state || "idle";
    if (this.director) this.director.setDialogueState(this._dialogueState);

    if (this._dialogueState === "speaking") {
      this._exitToIdleQueue = [];
      this._activeExitFrame = null;
      this._idleSpecial = null;
      if (this._mode !== "speaking") {
        this._enterSpeakingMode();
      }
    } else if (this._dialogueState === "thinking") {
      if (this._mode === "speaking") {
        this._exitSpeakingToIdle();
      }
      // Smoothly ramp into thoughtful waiting expression
      if (this._packs.idleThinking && (!this._idleSpecial || this._idleSpecial.kind !== "thinking")) {
        this._idleSpecial = { kind: "thinking", phase: "in", idx: 0, dir: 1 };
        for (let i = 0; i < 6; i++) {
          this._cache.preload(`idleThinking:${i}`, this._packs.idleThinking, i);
        }
      }
    } else if (this._dialogueState === "listening" || this._dialogueState === "idle") {
      if (this._mode === "speaking" || prev === "speaking") {
        this._exitSpeakingToIdle();
      }
      // Smoothly ramp out of thoughtful waiting if active
      if (this._idleSpecial && this._idleSpecial.kind === "thinking" && this._idleSpecial.phase !== "out") {
        const ramp = this.manifest?.idle?.thinkingRamp || 6;
        this._idleSpecial.phase = "out";
        this._idleSpecial.idx = Math.min(ramp - 1, this._idleSpecial.idx);
      }
      if (this._targetEmotion !== "calm") {
        this.setEmotion("calm", 1.0);
      }
    }
  }

  interrupt() {
    this.clearSpeechEnvelope();
    this._speechEnergy = 0;
    this._visCur = "rest";
    this._stepCur = 0;
    this._stepTarget = 0;
    this._curVisemes = { rest: 1.0 };
    this._idleSpecial = null;
    this._exitSpeakingToIdle();
    this.setEmotion("calm", 1.0);
  }

  setUserSpeechLevel(level) {
    if (this.director) this.director.setUserSpeechLevel(level);
  }

  setSpeechEnergy(level) {
    this._speechEnergy = clamp(Number(level) || 0, 0, 1);
  }

  /**
   * Called by VisemePlayer.startWithAudio with the decoded audio RMS envelope ahead of playback.
   * Plans a contiguous 24fps full-frame speaking path via Viterbi DP in ~1ms.
   */
  setSpeechEnvelope(envelope, envelopeFps = 50, audioEl = null, audioWindow = null) {
    this._audioEl = audioEl || this._audioEl;
    if (!this._ready || !this.manifest?.speaking || !envelope || envelope.length < 2) {
      this._speechPlan = null;
      return;
    }

    this._exitToIdleQueue = [];
    this._activeExitFrame = null;
    this._idleSpecial = null;

    const winStart = audioWindow && Number.isFinite(audioWindow.startSec) && audioWindow.startSec >= 0
      ? audioWindow.startSec : 0;
    const rawDur = audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0.1
      ? audioEl.duration : (envelope.length / envelopeFps);
    const winEnd = audioWindow && Number.isFinite(audioWindow.endSec) && audioWindow.endSec > winStart + 0.08
      ? Math.min(rawDur, audioWindow.endSec) : rawDur;

    const fps = this._fps;
    const nFrames = Math.max(2, Math.ceil((winEnd - winStart) * fps) + 1);
    const envF = new Float32Array(nFrames);

    const envArr = envelope;
    let maxVal = 0.05;
    for (let i = 0; i < envArr.length; i++) {
      if (envArr[i] > maxVal) maxVal = envArr[i];
    }
    const normScale = Math.max(0.05, maxVal * 0.92);

    for (let k = 0; k < nFrames; k++) {
      const t0 = winStart + k / fps;
      const t1 = winStart + (k + 1) / fps;
      const i0 = Math.max(0, Math.floor(t0 * envelopeFps));
      const i1 = Math.min(envArr.length, Math.max(i0 + 1, Math.ceil(t1 * envelopeFps)));
      let pk = 0;
      for (let i = i0; i < i1; i++) {
        if (envArr[i] > pk) pk = envArr[i];
      }
      envF[k] = clamp((pk - 0.015) / (normScale - 0.015), 0, 1);
    }

    const startSpkIdx = this._mode === "speaking"
      ? this._spkIdx
      : (this.manifest.speaking.idleToSpk?.[this._idleIdx]?.[0] ?? 0);

    const path = this._planViterbiPath(envF, startSpkIdx, this._targetEmotion);
    this._speechPlan = {
      path,
      fps,
      audioEl,
      winStart,
      startPerfMs: performance.now(),
    };

    // Track dominant speaking segment so next utterance prefers variety
    const segs = this.manifest.speaking.segments || [];
    const midIdx = path[Math.floor(path.length * 0.5)] || 0;
    for (let si = 0; si < segs.length; si++) {
      if (midIdx >= segs[si][0] && midIdx <= segs[si][1]) {
        this._lastPlanSeg = si;
        break;
      }
    }

    if (this._mode !== "speaking") {
      this._mode = "speaking";
      this._spkIdx = path[0];
    }
    this._predecodeUpcoming(0);
  }

  clearSpeechEnvelope() {
    this._speechPlan = null;
  }

  /**
   * 24fps Viterbi DP planner calibrated for natural moderate conversational speech.
   */
  _planViterbiPath(envF, startIdx, emotion = "calm") {
    const allowBroadSmile = emotion === "happy";
    const isIrony = emotion === "irony";
    const spk = this.manifest.speaking;
    const N = spk.count;
    const T = envF.length;
    const jaws = spk.jaw;
    const smiles = spk.smile;
    const blinks = spk.blink;
    const portals = spk.portals;
    const segments = spk.segments || [];

    const segEnd = new Uint8Array(N);
    const segOf = new Int8Array(N).fill(-1);
    for (let si = 0; si < segments.length; si++) {
      const [s, e] = segments[si];
      for (let k = s; k <= e && k < N; k++) segOf[k] = si;
      if (e >= 0 && e < N) segEnd[e] = 1;
    }

    const INF = 1e9;
    let prevDp = new Float32Array(N).fill(INF);
    let curDp = new Float32Array(N);
    const parent = new Int16Array(T * N).fill(-1);

    prevDp[clamp(startIdx, 0, N - 1)] = 0;
    for (let j = 0; j < N; j++) {
      if (j !== startIdx && jaws[j] < 0.03 && blinks[j] < 0.2) {
        const varBonus = (this._lastPlanSeg > 0 && segOf[j] === this._lastPlanSeg) ? 0.35 : 0.0;
        prevDp[j] = 0.45 + varBonus;
      }
    }

    for (let t = 1; t < T; t++) {
      curDp.fill(INF);
      const e = envF[t];
      const isSilent = e < 0.065;
      // Calibrated moderate conversational jaw target (irony biased toward tighter, knowing mouth openings)
      const targetJaw = isSilent
        ? 0.0
        : (isIrony ? (0.025 + 0.14 * Math.pow(e, 0.85)) : (0.04 + 0.23 * Math.pow(e, 0.85)));
      const rowOff = t * N;

      // 1) Contiguous 24fps forward step within same segment: i -> i+1 (cost 0.0)
      for (let i = 0; i < N - 1; i++) {
        if (segEnd[i]) continue;
        const c = prevDp[i];
        if (c < curDp[i + 1]) {
          curDp[i + 1] = c;
          parent[rowOff + i + 1] = i;
        }
      }

      // 2) Gentle 1-frame hold during silence or pause: i -> i (cost 0.38)
      for (let i = 0; i < N; i++) {
        const c = prevDp[i] + 0.38;
        if (c < curDp[i]) {
          curDp[i] = c;
          parent[rowOff + i] = i;
        }
      }

      // 3) Pose-matched portal jumps
      for (let i = 0; i < N; i++) {
        const pi = prevDp[i];
        if (pi >= INF * 0.5) continue;
        const plist = portals[i];
        if (!plist) continue;
        for (let p = 0; p < plist.length; p++) {
          const j = plist[p][0];
          const l1 = plist[p][1];
          const c = pi + 0.55 + 0.12 * l1;
          if (c < curDp[j]) {
            curDp[j] = c;
            parent[rowOff + j] = i;
          }
        }
      }

      // Add emission cost
      for (let j = 0; j < N; j++) {
        if (curDp[j] >= INF * 0.5) continue;
        let emis = Math.abs(jaws[j] - targetJaw) * 4.5;
        if (isSilent) {
          if (jaws[j] > 0.04) emis += 3.2;
        } else {
          if (jaws[j] < 0.03 && e > 0.25) emis += 1.6 * e;
        }
        // Keep calm/empathy/thinking/surprise unsmiling, and bias irony away from wide open / smiley frames
        if (isIrony) {
          if (jaws[j] > 0.16) emis += (jaws[j] - 0.16) * 9.0;
          if (smiles[j] > 0.55) emis += (smiles[j] - 0.55) * 6.5;
        } else if (!allowBroadSmile && smiles[j] > 0.72) {
          emis += (smiles[j] - 0.72) * 5.0;
        }
        if (blinks[j] > 0.30) emis += 1.5;
        curDp[j] += emis;
      }

      const tmp = prevDp;
      prevDp = curDp;
      curDp = tmp;
    }

    // Backtrack from best closed-mouth, open-eyed end frame
    let bestLast = 0;
    let bestScore = INF;
    const s2i = spk.spkToIdle;
    for (let j = 0; j < N; j++) {
      const idleL1 = s2i?.[j]?.[1] ?? 4.0;
      const s = prevDp[j] + (jaws[j] < 0.03 ? 0 : 2.2) + (blinks[j] < 0.2 ? 0 : 5.0) + idleL1 * 0.22;
      if (s < bestScore) {
        bestScore = s;
        bestLast = j;
      }
    }

    const path = new Int16Array(T);
    path[T - 1] = bestLast;
    for (let t = T - 1; t > 0; t--) {
      const p = parent[t * N + path[t]];
      path[t - 1] = p >= 0 ? p : path[t];
    }
    return path;
  }

  _enterSpeakingMode() {
    this._mode = "speaking";
    this._exitToIdleQueue = [];
    this._activeExitFrame = null;
    this._idleSpecial = null;
    if (this.manifest?.speaking?.idleToSpk) {
      const entry = this.manifest.speaking.idleToSpk[this._idleIdx];
      if (entry) this._spkIdx = entry[0];
    }
  }

  _exitSpeakingToIdle() {
    if (this._mode !== "speaking") return;
    this._speechPlan = null;
    this._emoTrans = [];
    this._activeEmoStep = null;

    // Pick a closed-mouth speaking frame near current _spkIdx (preferring closer pose match to idle)
    const jaws = this.manifest?.speaking?.jaw || [];
    const s2i = this.manifest?.speaking?.spkToIdle || [];
    let exitSpk = this._spkIdx;
    if ((jaws[exitSpk] || 0) >= 0.04) {
      let bestScore = 1e9;
      for (let j = 0; j < jaws.length; j++) {
        if (jaws[j] < 0.03) {
          const dist = Math.abs(j - this._spkIdx);
          const l1 = s2i[j]?.[1] ?? 4.0;
          const sc = dist * 0.65 + l1 * 1.4;
          if (sc < bestScore) {
            bestScore = sc;
            exitSpk = j;
          }
        }
      }
    }

    const idleCount = this._packs.idle?.count || 240;
    const targetIdleStart = s2i[exitSpk] ? s2i[exitSpk][0] : this._idleIdx;

    // Smooth return-to-idle: ease emotion down to calm, then 4-frame advancing blend into living idle
    const q = [];
    const emo = this._curEmotion;
    if (emo !== "calm" && this._packs.trans67 && this._packs.trans33) {
      for (let k = 0; k < 3; k++) q.push({ pack: "full", emo, spkIdx: exitSpk });
      for (let k = 0; k < 6; k++) q.push({ pack: "trans67", emo, spkIdx: exitSpk });
      for (let k = 0; k < 6; k++) q.push({ pack: "trans33", emo, spkIdx: exitSpk });
      q.push({ pack: "calm", spkIdx: exitSpk });
      q.push({ pack: "calm", spkIdx: exitSpk });
    }
    const exitL1 = s2i[exitSpk]?.[1] ?? 5.0;
    let idleAdvance = 0;
    if (exitL1 < 1.5) {
      // Exact pose match (Seg 0 -> idle[0], L1 ~0.8): 2-frame seamless handoff with zero ghosting
      for (const a of [0.35, 0.72]) {
        const iIdx = (targetIdleStart + idleAdvance) % idleCount;
        q.push({ pack: "calm", spkIdx: exitSpk, blendIdleIdx: iIdx, blendAlpha: a });
        idleAdvance++;
      }
    } else {
      // Avoid alpha-blending across slightly different brow/head poses; settle briefly on calm then enter living idle cleanly
      if (emo === "calm") {
        q.push({ pack: "calm", spkIdx: exitSpk });
        q.push({ pack: "calm", spkIdx: exitSpk });
      } else {
        q.push({ pack: "calm", spkIdx: exitSpk });
      }
    }

    // Immediately preload all exit frames + upcoming idle frames (zero cache misses on handoff!)
    if (this._packs.calm) this._cache.preload(`calm:${exitSpk}`, this._packs.calm, exitSpk);
    if (emo !== "calm") {
      if (this._packs[emo]) this._cache.preload(`${emo}:${exitSpk}`, this._packs[emo], exitSpk);
      const ti = this._transIdxFor(emo, exitSpk);
      if (ti >= 0) {
        if (this._packs.trans67) this._cache.preload(`trans67:${ti}`, this._packs.trans67, ti);
        if (this._packs.trans33) this._cache.preload(`trans33:${ti}`, this._packs.trans33, ti);
      }
    }
    if (this._packs.idle) {
      for (let k = 0; k < 8; k++) {
        const fi = (targetIdleStart + k) % idleCount;
        this._cache.preload(`idle:${fi}`, this._packs.idle, fi);
      }
    }

    this._exitToIdleQueue = q;
    this._curEmotion = "calm";
    this._idleIdx = (targetIdleStart + idleAdvance) % idleCount;
    this._mode = "idle";
  }

  /**
   * Find the exact (or 1-frame-nearest) pre-rendered transition index in trans33/trans67
   * for a given emotion and live speaking frame index.
   */
  _transIdxFor(emo, spkIdx) {
    if (!emo || emo === "calm" || !this._transIndices.length) return -1;
    // Direct hit for even indices (0, 2, 4, ...)
    const exact = this._transMap.get(`${emo}:${spkIdx}`);
    if (exact !== undefined) return exact;
    // Nearest pre-rendered transition index (at most 1 frame = 41ms away, same phrase!)
    let bestSpk = this._transIndices[0];
    let bestDist = Math.abs(bestSpk - spkIdx);
    for (let i = 1; i < this._transIndices.length; i++) {
      const d = Math.abs(this._transIndices[i] - spkIdx);
      if (d < bestDist) {
        bestDist = d;
        bestSpk = this._transIndices[i];
      }
    }
    const near = this._transMap.get(`${emo}:${bestSpk}`);
    return near !== undefined ? near : -1;
  }

  setEmotion(emotionName, intensity = 1.0, _opts = {}) {
    const raw = String(emotionName || "calm").toLowerCase();
    this._rawTargetEmotion = raw;
    const mapped = EMOTION_MAP[raw] || "calm";
    const nextEmo = intensity < 0.25 ? "calm" : mapped;
    this._targetEmotion = nextEmo;

    if (nextEmo === this._curEmotion && this._emoTrans.length === 0) return;

    // Build smooth 0.33–0.42s full-frame transition queue at 24fps on live matching frames!
    const fromEmo = this._curEmotion;
    const q = [];

    if (fromEmo === "calm" && nextEmo !== "calm") {
      // calm -> B: 3f @ 33% + 3f @ 67% = 6 frames (0.25s)
      for (let k = 0; k < 3; k++) q.push({ pack: "trans33", emo: nextEmo });
      for (let k = 0; k < 3; k++) q.push({ pack: "trans67", emo: nextEmo, finalizeEmo: k === 2 ? nextEmo : undefined });
    } else if (fromEmo !== "calm" && nextEmo === "calm") {
      // A -> calm: 3f @ 67% + 3f @ 33% = 6 frames (0.25s)
      for (let k = 0; k < 3; k++) q.push({ pack: "trans67", emo: fromEmo });
      for (let k = 0; k < 3; k++) q.push({ pack: "trans33", emo: fromEmo, finalizeEmo: k === 2 ? "calm" : undefined });
    } else if (fromEmo !== nextEmo) {
      // A -> B: direct 8-frame (0.33s) transition with NO dip through calm
      for (let k = 0; k < 2; k++) q.push({ pack: "trans67", emo: fromEmo });
      for (let k = 0; k < 2; k++) q.push({ pack: "trans33", emo: fromEmo });
      for (let k = 0; k < 2; k++) q.push({ pack: "trans33", emo: nextEmo });
      for (let k = 0; k < 2; k++) q.push({ pack: "trans67", emo: nextEmo, finalizeEmo: k === 1 ? nextEmo : undefined });
    }

    if (q.length && this._packs.trans33 && this._packs.trans67) {
      this._emoTrans = q;
      // Immediately preload upcoming transition + target emotion frames to prevent tick-0 cache misses
      const plan = this._speechPlan;
      let basePlanIdx = 0;
      if (plan && plan.path.length > 0) {
        const aEl = plan.audioEl;
        const curT = (aEl && Number.isFinite(aEl.currentTime) && aEl.currentTime > 0)
          ? (aEl.currentTime - plan.winStart)
          : ((performance.now() - plan.startPerfMs) / 1000);
        basePlanIdx = clamp(Math.round((curT + 0.070) * plan.fps), 0, plan.path.length - 1);
      }
      const nSpk = this.manifest?.speaking?.count || 68;
      const nextPack = this._packs[nextEmo] || this._packs.calm;
      const nextPackName = this._packs[nextEmo] ? nextEmo : "calm";
      for (let a = 0; a < Math.min(8, q.length + 2); a++) {
        const fi = (plan && plan.path.length > 0)
          ? plan.path[Math.min(plan.path.length - 1, basePlanIdx + a)]
          : ((this._spkIdx + a) % nSpk);
        if (nextPack) this._cache.preload(`${nextPackName}:${fi}`, nextPack, fi);
        if (a < q.length) {
          const st = q[a];
          if (st.pack === "calm") {
            this._cache.preload(`calm:${fi}`, this._packs.calm, fi);
          } else {
            const ti = this._transIdxFor(st.emo, fi);
            if (ti >= 0) this._cache.preload(`${st.pack}:${ti}`, this._packs[st.pack], ti);
          }
        }
      }
    } else {
      this._curEmotion = nextEmo;
      this._emoTrans = [];
    }
  }

  setEmotionWeights(weightsMap, opts = {}) {
    if (!weightsMap) return;
    let best = "calm";
    let bestW = 0.2;
    for (const [k, v] of Object.entries(weightsMap)) {
      if (v > bestW) {
        bestW = v;
        best = k;
      }
    }
    this.setEmotion(best, bestW, opts);
  }

  setVisemeTarget({ viseme = "rest", step = 0, active = false } = {}) {
    this._visCur = viseme || "rest";
    this._stepTarget = active ? clamp(Number(step) || 0, 0, 3) : 0;
    this._stepCur += (this._stepTarget - this._stepCur) * 0.55;
  }

  setMouthTarget({ open = 0, pbm = 0, active = false } = {}) {
    this._visCur = pbm > 0.45 ? "PBM" : (open > 0.08 ? "A" : "rest");
    this._stepTarget = active ? clamp(open * 3.0, 0, 3) : 0;
    this._stepCur = this._stepTarget;
  }

  setViseme(visemeName, weight = 1.0) {
    this._visCur = visemeName || "rest";
    this._curVisemes = { [this._visCur]: clamp(Number(weight) || 0, 0, 1) };
    if (this._visCur === "rest") {
      this._stepTarget = 0;
      this._stepCur = 0;
    }
  }

  setVisemeWeights(weightsMap = {}) {
    this._curVisemes = { ...weightsMap };
  }

  playAction(actionId, options = {}) {
    const resolved = ACTION_ALIASES[actionId] || actionId;
    const compat = resolveCompatibleAction ? resolveCompatibleAction(resolved) : resolved;
    const id = typeof compat === "string" ? compat : (compat?.id || resolved);
    this._actionLog.push({ id, at: performance.now(), source: options.source || "api" });
    if (this._actionLog.length > 40) this._actionLog.shift();

    const hint = ACTION_EMOTION_HINTS[id];
    if (hint && options.source === "cue" && this._targetEmotion === "calm") {
      this.setEmotion(hint, 0.8);
    }
  }

  stopAllActions() {}
  setIdleEnabled(enabled) { if (this.director) this.director.setIdleEnabled(enabled); }
  setExtraShapes() {}
  setHeadTarget() {}
  setGazeTarget() {}
  glance() {}
  triggerBlink() {}
  nod() { this.playAction("head.nod"); }
  setMouthFromAudioLevel(level) { this.setSpeechEnergy(level); }
  attachAudioElement(audioEl) { this._audioEl = audioEl; }
  composeShapes({ visemeWeights = {}, emotionWeights = {} } = {}) {
    this.setVisemeWeights(visemeWeights);
    this.setEmotionWeights(emotionWeights);
  }
  applyFrame() {}
  getActionLog() { return [...this._actionLog]; }

  getDebugState() {
    const v = this._curVisemes;
    const isPbm = this._visCur === "PBM" && (this._stepCur > 0.35 || this._stepTarget > 0.5);
    const frameJaw = (this._mode === "speaking" && this.manifest?.speaking?.jaw)
      ? (this.manifest.speaking.jaw[this._spkIdx] || 0)
      : 0;
    const jawOpen = isPbm
      ? 0.02
      : clamp(Math.max(frameJaw, this._stepCur / 3.0), 0, 1);
    const pbmPress = clamp(
      Math.max(isPbm ? Math.max(this._stepCur, this._stepTarget) / 3.0 : 0, (v.PBM || 0) * 0.92),
      0,
      1
    );
    return {
      ready: this._ready,
      engine: "jess-v14-fullframe-24fps",
      mode: this._mode,
      idleSpecial: this._idleSpecial?.kind || null,
      fps: this._fps,
      loadedImages: this._totalPackedFrames,
      loadedTiles: this._totalPackedFrames,
      dialogueState: this._dialogueState,
      emotion: this._curEmotion,
      targetEmotion: this._targetEmotion,
      targetEmotions: {
        [this._rawTargetEmotion]: this._rawTargetEmotion === "calm" || this._rawTargetEmotion === "neutral" ? 0 : 1,
        [this._targetEmotion]: this._targetEmotion === "calm" ? 0 : 1,
      },
      frameIdx: this._mode === "speaking" ? this._spkIdx : this._idleIdx,
      lastActionId: this._actionLog.length ? this._actionLog[this._actionLog.length - 1].id : null,
      appliedShapes: {
        jawOpen: Number(jawOpen.toFixed(3)),
        mouthPress_L: Number(pbmPress.toFixed(3)),
        mouthPress_R: Number(pbmPress.toFixed(3)),
      },
      head: { ...this._headCur },
    };
  }

  _step(dt, nowMs) {
    if (!this._ready) return;

    this._frameAccum += dt;
    if (this._frameAccum < this._frameDt) return;
    const ticks = Math.min(2, Math.floor(this._frameAccum / this._frameDt));
    this._frameAccum -= ticks * this._frameDt;

    for (let t = 0; t < ticks; t++) {
      this._advanceOneFrame(nowMs);
    }
    this._renderCurrent();
  }

  _advanceOneFrame(nowMs) {
    // 1) Smooth return-to-idle easing queue (takes priority right after speech ends)
    if (this._exitToIdleQueue.length > 0) {
      this._activeExitFrame = this._exitToIdleQueue.shift();
      this._activeEmoStep = null;
      return;
    }
    this._activeExitFrame = null;

    // 2) Speaking mode
    if (this._mode === "speaking") {
      this._advanceSpeakingIndex(nowMs);
      if (this._emoTrans.length > 0) {
        const step = this._emoTrans.shift();
        this._activeEmoStep = step;
        if (step.finalizeEmo) this._curEmotion = step.finalizeEmo;
      } else {
        this._activeEmoStep = null;
        this._curEmotion = this._targetEmotion;
      }
      return;
    }

    // 3) Idle mode: thoughtful waiting ("thinking") or occasional brief glance aside
    this._activeEmoStep = null;
    this._curEmotion = this._targetEmotion;

    if (this._idleSpecial) {
      if (this._idleSpecial.kind === "thinking") {
        const pack = this._packs.idleThinking;
        const count = pack ? pack.count : 30;
        const ramp = this.manifest?.idle?.thinkingRamp || 6;
        if (this._idleSpecial.phase === "in") {
          this._idleSpecial.idx++;
          if (this._idleSpecial.idx >= ramp) {
            this._idleSpecial.idx = ramp;
            this._idleSpecial.phase = "hold";
            this._idleSpecial.dir = 1;
          }
        } else if (this._idleSpecial.phase === "hold") {
          this._idleSpecial.idx += this._idleSpecial.dir;
          if (this._idleSpecial.idx >= count - 1) {
            this._idleSpecial.idx = count - 1;
            this._idleSpecial.dir = -1;
          } else if (this._idleSpecial.idx <= ramp) {
            this._idleSpecial.idx = ramp;
            this._idleSpecial.dir = 1;
          }
        } else if (this._idleSpecial.phase === "out") {
          this._idleSpecial.idx--;
          if (this._idleSpecial.idx < 0) {
            this._idleSpecial = null;
            this._idleIdx = 0;
          }
        }
        return;
      }

      if (this._idleSpecial.kind === "glance") {
        const gCount = this._packs.idleGlance ? this._packs.idleGlance.count : 28;
        this._idleSpecial.idx++;
        if (this._idleSpecial.idx >= gCount) {
          const gStart = this.manifest?.idle?.glanceStart || 100;
          const idleCount = this._packs.idle?.count || 240;
          this._idleIdx = (gStart + gCount) % idleCount;
          this._idleSpecial = null;
          this._idleGlanceCooldown = 240 + Math.floor(Math.random() * 120);
        }
        return;
      }
    }

    // 4) Standard 24fps living idle with pose-matched portals (prevents looped bobbing)
    const idleCount = this._packs.idle?.count || 240;
    this._idleIdx = (this._idleIdx + 1) % idleCount;

    // Trigger occasional brief glance aside at exact pose-matched glanceStart
    if (this._packs.idleGlance && this._dialogueState !== "thinking") {
      this._idleGlanceCooldown--;
      const gStart = this.manifest?.idle?.glanceStart ?? 100;
      if (this._idleGlanceCooldown <= 0 && this._idleIdx === gStart) {
        this._idleSpecial = { kind: "glance", idx: 0 };
        for (let a = 0; a < 5; a++) {
          this._cache.preload(`idleGlance:${a}`, this._packs.idleGlance, a);
        }
        return;
      }
    }

    // Occasional pose-matched idle portal to vary sub-segments
    this._idlePortalCooldown--;
    const iPortals = this.manifest?.idle?.portals;
    if (this._idlePortalCooldown <= 0 && iPortals && iPortals[this._idleIdx]?.length) {
      const cands = iPortals[this._idleIdx];
      this._idleIdx = cands[Math.floor(Math.random() * cands.length)];
      this._idlePortalCooldown = 84 + Math.floor(Math.random() * 72);
    }
  }

  _advanceSpeakingIndex(nowMs) {
    const spk = this.manifest?.speaking;
    if (!spk) return;

    if (this._speechPlan && this._speechPlan.path.length > 0) {
      const plan = this._speechPlan;
      const aEl = plan.audioEl;
      let curT;
      if (aEl && Number.isFinite(aEl.currentTime) && aEl.currentTime > 0) {
        curT = aEl.currentTime - plan.winStart;
      } else {
        curT = (nowMs - plan.startPerfMs) / 1000;
      }
      const pIdx = clamp(Math.round((curT + 0.070) * plan.fps), 0, plan.path.length - 1);
      this._spkIdx = plan.path[pIdx];
      this._predecodeUpcoming(pIdx);
      return;
    }

    // Live reactive contiguous fallback
    const N = spk.count;
    const jaws = spk.jaw;
    const wantOpen = this._speechEnergy > 0.14 || (this._visCur !== "rest" && this._visCur !== "PBM" && this._stepTarget > 0.4);
    const nextContig = this._spkIdx + 1;
    let inSameSeg = false;
    for (const [s, e] of spk.segments) {
      if (this._spkIdx >= s && nextContig <= e) {
        inSameSeg = true;
        break;
      }
    }
    if (inSameSeg) {
      const nextJaw = jaws[nextContig];
      const nextMatches = wantOpen ? nextJaw >= 0.03 : nextJaw < 0.05;
      if (nextMatches || Math.random() < 0.72) {
        this._spkIdx = nextContig;
        return;
      }
    }
    const plist = spk.portals?.[this._spkIdx] || [];
    if (plist.length) {
      let bestJ = plist[0][0];
      let bestScore = 1e9;
      for (const [j, l1] of plist) {
        const jJaw = jaws[j];
        const diff = wantOpen ? Math.abs(jJaw - 0.18) : jJaw;
        const sc = diff * 10 + l1 * 0.25;
        if (sc < bestScore) {
          bestScore = sc;
          bestJ = j;
        }
      }
      this._spkIdx = bestJ;
      return;
    }
    this._spkIdx = wantOpen ? 4 : 0;
  }

  _predecodeUpcoming(planIdx) {
    const emoPackName = this._packs[this._targetEmotion] ? this._targetEmotion : "calm";
    const emoPack = this._packs[emoPackName];
    if (this._mode === "speaking" && this._speechPlan && emoPack) {
      const path = this._speechPlan.path;
      const curPackName = this._packs[this._curEmotion] ? this._curEmotion : "calm";
      const curPack = this._packs[curPackName];
      for (let ahead = 0; ahead <= 6; ahead++) {
        const k = Math.min(path.length - 1, planIdx + ahead);
        const fi = path[k];
        this._cache.preload(`${emoPackName}:${fi}`, emoPack, fi);
        if (curPack && curPackName !== emoPackName) {
          this._cache.preload(`${curPackName}:${fi}`, curPack, fi);
        }
        // Preload upcoming transition frames too
        if (ahead < this._emoTrans.length) {
          const st = this._emoTrans[ahead];
          if (st.pack === "calm") {
            this._cache.preload(`calm:${fi}`, this._packs.calm, fi);
          } else {
            const ti = this._transIdxFor(st.emo, fi);
            if (ti >= 0) this._cache.preload(`${st.pack}:${ti}`, this._packs[st.pack], ti);
          }
        }
      }
    }
  }

  _renderCurrent() {
    if (!this.ctx) return;

    let packName;
    let idx;

    if (this._activeExitFrame) {
      const ex = this._activeExitFrame;
      if (ex.pack === "calm") {
        packName = "calm";
        idx = ex.spkIdx;
      } else if (ex.pack === "full") {
        packName = this._packs[ex.emo] ? ex.emo : "calm";
        idx = ex.spkIdx;
      } else {
        const ti = this._transIdxFor(ex.emo, ex.spkIdx);
        packName = ti >= 0 ? ex.pack : "calm";
        idx = ti >= 0 ? ti : ex.spkIdx;
      }
    } else if (this._mode === "speaking") {
      if (this._activeEmoStep) {
        const st = this._activeEmoStep;
        if (st.pack === "calm") {
          packName = "calm";
          idx = this._spkIdx;
        } else {
          const ti = this._transIdxFor(st.emo, this._spkIdx);
          packName = ti >= 0 ? st.pack : (this._packs[this._curEmotion] ? this._curEmotion : "calm");
          idx = ti >= 0 ? ti : this._spkIdx;
        }
      } else {
        packName = this._packs[this._curEmotion] ? this._curEmotion : "calm";
        idx = this._spkIdx;
      }
    } else if (this._idleSpecial) {
      if (this._idleSpecial.kind === "thinking" && this._packs.idleThinking) {
        packName = "idleThinking";
        idx = clamp(this._idleSpecial.idx, 0, this._packs.idleThinking.count - 1);
      } else if (this._idleSpecial.kind === "glance" && this._packs.idleGlance) {
        packName = "idleGlance";
        idx = clamp(this._idleSpecial.idx, 0, this._packs.idleGlance.count - 1);
      } else {
        packName = "idle";
        idx = this._idleIdx;
      }
    } else {
      packName = "idle";
      idx = this._idleIdx;
    }

    const pack = this._packs[packName];
    const key = `${packName}:${idx}`;
    let bmp = this._cache.getSync(key);
    if (!bmp && pack) {
      this._cache.preload(key, pack, idx);
    }

    // 5-frame lookahead at 24fps
    if (this._mode === "idle" && !this._idleSpecial && this._packs.idle) {
      const n = this._packs.idle.count;
      for (let a = 1; a <= 5; a++) {
        const fi = (this._idleIdx + a) % n;
        this._cache.preload(`idle:${fi}`, this._packs.idle, fi);
      }
    } else if (this._idleSpecial && pack) {
      for (let a = 1; a <= 4; a++) {
        const fi = clamp(idx + a, 0, pack.count - 1);
        this._cache.preload(`${packName}:${fi}`, pack, fi);
      }
    } else if (this._mode === "speaking" && !this._speechPlan && pack) {
      const n = pack.count;
      for (let a = 1; a <= 3; a++) {
        const fi = (idx + a) % n;
        this._cache.preload(`${packName}:${fi}`, pack, fi);
      }
    }

    const frameToDraw = bmp || this._lastDrawnFrame || this._neutralImg;
    if (frameToDraw) {
      this._lastDrawnFrame = frameToDraw;
      let blendImg = null;
      let blendAlpha = 0;
      if (this._activeExitFrame && this._activeExitFrame.blendIdleIdx !== undefined && this._packs.idle) {
        const iKey = `idle:${this._activeExitFrame.blendIdleIdx}`;
        blendImg = this._cache.getSync(iKey);
        if (!blendImg) this._cache.preload(iKey, this._packs.idle, this._activeExitFrame.blendIdleIdx);
        blendAlpha = this._activeExitFrame.blendAlpha || 0;
      }
      this._drawFrame(frameToDraw, blendImg, blendAlpha);
    }
  }

  /**
   * Draw one whole photographic frame + seamless torso extension onto the 2D canvas.
   */
  _drawFrame(frameImg, blendImg = null, blendAlpha = 0) {
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    if (cw <= 0 || ch <= 0) return;

    const fw = this.manifest?.width || frameImg.width || 432;
    const fh = this.manifest?.height || frameImg.height || 576;
    const torsoH = this._torsoImg ? (this.manifest?.torsoHeight || 180) : 0;
    const virtH = fh + torsoH;

    const scale = Math.max(cw / fw, ch / virtH);
    const drawW = fw * scale;
    const drawMainH = fh * scale;
    const drawTorsoH = torsoH * scale;
    const dx = (cw - drawW) * 0.5;
    const extraH = (drawMainH + drawTorsoH) - ch;
    const dy = -extraH * 0.14;

    ctx.fillStyle = "#181a1e";
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(frameImg, dx, dy, drawW, drawMainH);
    if (blendImg && blendAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = clamp(blendAlpha, 0, 1);
      ctx.drawImage(blendImg, dx, dy, drawW, drawMainH);
      ctx.restore();
    }
    if (this._torsoImg && drawTorsoH > 0) {
      ctx.drawImage(this._torsoImg, dx, dy + drawMainH - 1, drawW, drawTorsoH + 2);
    }
  }
}
