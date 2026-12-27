/**
 * JESS v12 Full-Frame Video Playback Avatar Engine
 * - Whole-frame photographic playback of real living footage (idle + speaking) with
 *   offline LivePortrait full-frame emotion variants baked onto identical source frames.
 * - Zero face patches, zero alpha crossfades between mismatched faces, zero ghosting.
 * - Ahead-of-playback Viterbi contiguous-segment planner aligns speaking footage to
 *   the decoded audio RMS envelope, cutting only at pose-matched non-blinking portals.
 * - Emotion transitions step through pre-rendered 50% intermediate full-frame intensity
 *   frames so every rendered frame is a single coherent photograph.
 * - Bounded memory on iPhone Safari: binary WebP frame packs (~15 MB total) decoded
 *   on-demand with lookahead into a strictly capped 18-frame ImageBitmap LRU cache
 *   (calling bitmap.close() on eviction) rendered onto a 2D canvas with torso extension.
 */

import {
  BehaviorDirector,
  MOTION_ACTIONS,
  ACTION_ALIASES,
  resolveCompatibleAction,
} from "./behavior_director.js?v=20261228d";

const ASSET_VERSION = "20261228d";

const VISEME_LIST = [
  "rest", "PBM", "A", "O", "U", "E", "IY", "FV", "SHZH", "SZC", "TDNL", "R", "KGH",
];

// Map any incoming emotion tag to one of our 6 full-frame emotion packs:
// calm | empathy | thinking | irony | surprise | happy
const EMOTION_MAP = {
  neutral:       "calm",
  calm:          "calm",
  warm:          "calm",
  smile:         "calm",
  friendly:      "calm",
  confident:     "calm",
  interest:      "calm",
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
  constructor(maxEntries = 18) {
    this._max = maxEntries;
    this._map = new Map();       // key -> ImageBitmap | HTMLImageElement
    this._inflight = new Map();  // key -> Promise
    this._useBitmap = typeof createImageBitmap === "function";
  }

  getSync(key) {
    const val = this._map.get(key);
    if (!val) return null;
    // Refresh LRU order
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
    this._assetBase = "./assets/jess_v12";
    this.manifest = null;

    this._ready = false;
    this._totalPackedFrames = 0;
    this._packs = {};          // idle, calm, empathy, thinking, irony, surprise, happy, trans50
    this._neutralImg = null;
    this._torsoImg = null;
    this._cache = new FrameCache(18);
    this._lastDrawnFrame = null;

    // Live loop & timing
    this._running = false;
    this._rafId = null;
    this._lastTime = 0;
    this._fps = 12;
    this._frameAccum = 0;
    this._frameDt = 1 / 12;

    // Dialogue & playback state
    this._dialogueState = "idle"; // idle | listening | thinking | speaking
    this._mode = "idle";          // idle | speaking
    this._idleIdx = 0;
    this._spkIdx = 0;

    // Emotion state (zero-ghosting 50% intermediate step queue)
    this._curEmotion = "calm";
    this._targetEmotion = "calm";
    this._rawTargetEmotion = "calm";
    this._emoStepQueue = [];      // array of { pack: string, idx: number, nextEmo?: string }

    // Planned speech path (ahead-of-playback Viterbi)
    this._speechPlan = null;      // { path: Int16Array, fps: number, audioEl, startPerfMs, winStart }
    this._speechEnergy = 0;
    this._visCur = "rest";
    this._stepCur = 0;
    this._stepTarget = 0;
    this._curVisemes = {};
    this._audioEl = null;

    // Action log & compatibility director
    this._actionLog = [];
    this._headCur = { pitch: 0, yaw: 0, roll: 0 };
    this._trans50Map = new Map(); // "emo:spkIdx" -> idx in trans50 pack
    this._trans50Indices = [];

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
    this._assetBase = assetBase || "./assets/jess_v12";
    onProgress?.(0.05);

    const manResp = await fetch(this._assetUrl("manifest.json"));
    if (!manResp.ok) throw new Error(`Manifest HTTP ${manResp.status}`);
    this.manifest = await manResp.json();
    this._fps = this.manifest.fps || 12;
    this._frameDt = 1 / this._fps;

    // Build trans50 lookup map
    const t50 = this.manifest.trans50;
    if (t50 && Array.isArray(t50.emotions) && Array.isArray(t50.frameIndices)) {
      this._trans50Indices = t50.frameIndices;
      let k = 0;
      for (const emo of t50.emotions) {
        for (const spkIdx of t50.frameIndices) {
          this._trans50Map.set(`${emo}:${spkIdx}`, k++);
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

    // Pre-decode first 4 idle frames so loop starts seamlessly on tick 1
    for (let i = 0; i < 4; i++) {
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
      if (this._mode !== "speaking") {
        this._enterSpeakingMode();
      }
    } else if (this._dialogueState === "listening" || this._dialogueState === "idle") {
      if (this._mode === "speaking" || prev === "speaking") {
        this._exitSpeakingToIdle();
      }
      // Gently return emotion to calm when listening so Jess never holds a post-speech grin
      if (this._targetEmotion !== "calm") {
        this.setEmotion("calm", 1.0);
      }
    } else if (this._dialogueState === "thinking") {
      if (this._mode === "speaking") {
        this._exitSpeakingToIdle();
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
   * Plans a contiguous full-frame speaking path via Viterbi DP in ~1ms.
   */
  setSpeechEnvelope(envelope, envelopeFps = 50, audioEl = null, audioWindow = null) {
    this._audioEl = audioEl || this._audioEl;
    if (!this._ready || !this.manifest?.speaking || !envelope || envelope.length < 2) {
      this._speechPlan = null;
      return;
    }

    const winStart = audioWindow && Number.isFinite(audioWindow.startSec) && audioWindow.startSec >= 0
      ? audioWindow.startSec : 0;
    const rawDur = audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0.1
      ? audioEl.duration : (envelope.length / envelopeFps);
    const winEnd = audioWindow && Number.isFinite(audioWindow.endSec) && audioWindow.endSec > winStart + 0.08
      ? Math.min(rawDur, audioWindow.endSec) : rawDur;

    const fps = this._fps;
    const nFrames = Math.max(2, Math.ceil((winEnd - winStart) * fps) + 1);
    const env12 = new Float32Array(nFrames);

    // Resample envelope to 12fps using max-RMS in each 83ms bin (keeps syllable peaks crisp!)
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
      env12[k] = clamp((pk - 0.014) / (normScale - 0.014), 0, 1);
    }

    const startSpkIdx = this._mode === "speaking"
      ? this._spkIdx
      : (this.manifest.speaking.idleToSpk?.[this._idleIdx]?.[0] ?? 0);

    const path = this._planViterbiPath(env12, startSpkIdx, this._targetEmotion === "happy");
    this._speechPlan = {
      path,
      fps,
      audioEl,
      winStart,
      startPerfMs: performance.now(),
    };

    if (this._mode !== "speaking") {
      this._mode = "speaking";
      this._spkIdx = path[0];
    }
    // Pre-decode first 4 planned frames immediately
    this._predecodeUpcoming(0);
  }

  clearSpeechEnvelope() {
    this._speechPlan = null;
  }

  /**
   * Viterbi DP planner over the 79 curated 12fps speaking frames.
   * Strongly prefers contiguous forward runs (i -> i+1) within segments,
   * cutting only at pose-matched low-L1 portals when needed to match audio openness/pauses.
   */
  _planViterbiPath(env12, startIdx, allowBroadSmile) {
    const spk = this.manifest.speaking;
    const N = spk.count;
    const T = env12.length;
    const jaws = spk.jaw;
    const smiles = spk.smile;
    const blinks = spk.blink;
    const portals = spk.portals;

    // Build segment-end lookup so we don't step across non-contiguous segment boundaries
    const segEnd = new Uint8Array(N);
    for (const [, end] of spk.segments) {
      if (end >= 0 && end < N) segEnd[end] = 1;
    }

    const INF = 1e9;
    let prevDp = new Float32Array(N).fill(INF);
    let curDp = new Float32Array(N);
    const parent = new Int16Array(T * N).fill(-1);

    // Initialize at startIdx (and closely matched neutral frames)
    prevDp[clamp(startIdx, 0, N - 1)] = 0;
    for (let j = 0; j < N; j++) {
      if (j !== startIdx && jaws[j] < 0.03 && blinks[j] < 0.2) {
        prevDp[j] = 0.6;
      }
    }

    for (let t = 1; t < T; t++) {
      curDp.fill(INF);
      const e = env12[t];
      const isSilent = e < 0.06;
      const targetJaw = isSilent ? 0.0 : (0.10 + 0.34 * Math.pow(e, 0.7));
      const rowOff = t * N;

      // 1) Contiguous forward step within same segment: i -> i+1 (cost 0.0)
      for (let i = 0; i < N - 1; i++) {
        if (segEnd[i]) continue;
        const c = prevDp[i];
        if (c < curDp[i + 1]) {
          curDp[i + 1] = c;
          parent[rowOff + i + 1] = i;
        }
      }

      // 2) Gentle 1-frame hold during silence or peak: i -> i (cost 0.34)
      for (let i = 0; i < N; i++) {
        const c = prevDp[i] + 0.34;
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
          const c = pi + 0.48 + 0.11 * l1;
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
          if (jaws[j] < 0.06) emis += 2.4 * e;
        }
        if (!allowBroadSmile && smiles[j] > 0.80) {
          emis += (smiles[j] - 0.80) * 6.0;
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
    for (let j = 0; j < N; j++) {
      const s = prevDp[j] + (jaws[j] < 0.03 ? 0 : 2.2) + (blinks[j] < 0.2 ? 0 : 5.0);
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
    if (this.manifest?.speaking?.idleToSpk) {
      const entry = this.manifest.speaking.idleToSpk[this._idleIdx];
      if (entry) this._spkIdx = entry[0];
    }
  }

  _exitSpeakingToIdle() {
    if (this._mode !== "speaking") return;
    this._speechPlan = null;
    // Queue a clean 1-frame 50% step back to calm if currently in a strong emotion
    if (this._curEmotion !== "calm") {
      const tIdx = this._nearestTrans50Idx(this._curEmotion, this._spkIdx, true);
      if (tIdx >= 0) {
        this._emoStepQueue = [{ pack: "trans50", idx: tIdx, nextEmo: "calm" }];
      } else {
        this._curEmotion = "calm";
      }
    }
    // Jump via spkToIdle to the best pose-matched OPEN-EYED idle frame (never closed eyes!)
    if (this.manifest?.speaking?.spkToIdle) {
      const exit = this.manifest.speaking.spkToIdle[this._spkIdx];
      if (exit) {
        this._idleIdx = exit[0];
      }
    }
    this._mode = "idle";
  }

  _nearestTrans50Idx(emo, spkIdx, forceClosed = false) {
    if (emo === "calm" || !this._trans50Indices.length) return -1;
    const jaws = this.manifest?.speaking?.jaw || [];
    const wantOpen = !forceClosed && (jaws[spkIdx] || 0) >= 0.05;
    let bestSpk = this._trans50Indices[0];
    let bestDist = 1e9;
    for (const cand of this._trans50Indices) {
      const candOpen = (jaws[cand] || 0) >= 0.05;
      const pen = (candOpen !== wantOpen) ? 200 : 0;
      const dist = pen + Math.abs(cand - spkIdx);
      if (dist < bestDist) {
        bestDist = dist;
        bestSpk = cand;
      }
    }
    const packedIdx = this._trans50Map.get(`${emo}:${bestSpk}`);
    return packedIdx !== undefined ? packedIdx : -1;
  }

  setEmotion(emotionName, intensity = 1.0, _opts = {}) {
    const raw = String(emotionName || "calm").toLowerCase();
    this._rawTargetEmotion = raw;
    const mapped = EMOTION_MAP[raw] || "calm";
    const nextEmo = intensity < 0.25 ? "calm" : mapped;
    this._targetEmotion = nextEmo;

    if (nextEmo === this._curEmotion) return;

    // Build zero-ghosting whole-frame 50% intermediate step queue
    const q = [];
    if (this._curEmotion !== "calm") {
      const tOut = this._nearestTrans50Idx(this._curEmotion, this._spkIdx, this._mode !== "speaking");
      if (tOut >= 0) q.push({ pack: "trans50", idx: tOut, nextEmo: "calm" });
    }
    if (nextEmo !== "calm") {
      const tIn = this._nearestTrans50Idx(nextEmo, this._spkIdx, this._mode !== "speaking");
      if (tIn >= 0) q.push({ pack: "trans50", idx: tIn, nextEmo });
    }
    if (q.length) {
      this._emoStepQueue = q;
    } else {
      this._curEmotion = nextEmo;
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

    // Subtle emotion hint if an explicit facial action is requested during calm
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
      engine: "jess-v12-fullframe-video",
      mode: this._mode,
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
    // Cap catch-up to 2 ticks so tab-switch doesn't fast-forward
    const ticks = Math.min(2, Math.floor(this._frameAccum / this._frameDt));
    this._frameAccum -= ticks * this._frameDt;

    for (let t = 0; t < ticks; t++) {
      this._advanceOneFrame(nowMs);
    }
    this._renderCurrent();
  }

  _advanceOneFrame(nowMs) {
    // 1) If we have a queued 50% intermediate emotion step, play it for 1 tick!
    if (this._emoStepQueue.length > 0) {
      const step = this._emoStepQueue.shift();
      this._activeOverride = step;
      if (step.nextEmo) this._curEmotion = step.nextEmo;
      // Still advance underlying frame clock so motion stays continuous
      if (this._mode === "idle") {
        this._idleIdx = (this._idleIdx + 1) % (this._packs.idle?.count || 180);
      } else {
        this._advanceSpeakingIndex(nowMs);
      }
      return;
    }
    this._activeOverride = null;
    this._curEmotion = this._targetEmotion;

    if (this._mode === "speaking") {
      this._advanceSpeakingIndex(nowMs);
    } else {
      // Continuous living idle loop (180 frames @ 12fps = 15s seamless loop)
      const idleCount = this._packs.idle?.count || 180;
      this._idleIdx = (this._idleIdx + 1) % idleCount;
    }
  }

  _advanceSpeakingIndex(nowMs) {
    const spk = this.manifest?.speaking;
    if (!spk) return;

    // A) Ahead-of-playback Viterbi plan synchronized to audioEl.currentTime
    if (this._speechPlan && this._speechPlan.path.length > 0) {
      const plan = this._speechPlan;
      const aEl = plan.audioEl;
      let curT;
      if (aEl && Number.isFinite(aEl.currentTime) && aEl.currentTime > 0) {
        curT = aEl.currentTime - plan.winStart;
      } else {
        curT = (nowMs - plan.startPerfMs) / 1000;
      }
      const pIdx = clamp(Math.floor(curT * plan.fps), 0, plan.path.length - 1);
      this._spkIdx = plan.path[pIdx];
      this._predecodeUpcoming(pIdx);
      return;
    }

    // B) Live reactive contiguous fallback (when no decoded envelope is available)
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
      if ((wantOpen && nextJaw >= 0.05) || (!wantOpen && nextJaw < 0.08)) {
        this._spkIdx = nextContig;
        return;
      }
    }
    // Otherwise jump via cleanest portal matching wantOpen
    const plist = spk.portals[this._spkIdx] || [];
    let bestJ = inSameSeg ? nextContig : 4;
    let bestScore = 1e9;
    for (const [j, l1] of plist) {
      const jOpen = jaws[j] >= 0.10;
      const sc = l1 + (jOpen === wantOpen ? 0 : 12);
      if (sc < bestScore) {
        bestScore = sc;
        bestJ = j;
      }
    }
    this._spkIdx = clamp(bestJ, 0, N - 1);
  }

  _predecodeUpcoming(planIdx) {
    const emoPackName = this._packs[this._curEmotion] ? this._curEmotion : "calm";
    const emoPack = this._packs[emoPackName];
    if (this._mode === "speaking" && this._speechPlan && emoPack) {
      const path = this._speechPlan.path;
      for (let ahead = 1; ahead <= 3; ahead++) {
        const k = Math.min(path.length - 1, planIdx + ahead);
        const fi = path[k];
        this._cache.preload(`${emoPackName}:${fi}`, emoPack, fi);
      }
    }
    if (this._mode === "idle" && this._packs.idle) {
      const n = this._packs.idle.count;
      for (let ahead = 1; ahead <= 3; ahead++) {
        const fi = (this._idleIdx + ahead) % n;
        this._cache.preload(`idle:${fi}`, this._packs.idle, fi);
      }
    }
    // Also preload queued 50% transition frame
    if (this._emoStepQueue.length > 0 && this._packs.trans50) {
      const s = this._emoStepQueue[0];
      this._cache.preload(`trans50:${s.idx}`, this._packs.trans50, s.idx);
    }
  }

  _renderCurrent() {
    if (!this.ctx) return;

    let packName;
    let idx;
    if (this._activeOverride) {
      packName = this._activeOverride.pack;
      idx = this._activeOverride.idx;
    } else if (this._mode === "speaking") {
      packName = this._packs[this._curEmotion] ? this._curEmotion : "calm";
      idx = this._spkIdx;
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

    // Preload next 3 frames for smooth 12fps lookahead
    if (this._mode === "idle" && this._packs.idle) {
      const n = this._packs.idle.count;
      for (let a = 1; a <= 3; a++) {
        const fi = (this._idleIdx + a) % n;
        this._cache.preload(`idle:${fi}`, this._packs.idle, fi);
      }
    } else if (this._mode === "speaking" && !this._speechPlan && pack) {
      const n = pack.count;
      for (let a = 1; a <= 2; a++) {
        const fi = (idx + a) % n;
        this._cache.preload(`${packName}:${fi}`, pack, fi);
      }
    }

    const frameToDraw = bmp || this._lastDrawnFrame || this._neutralImg;
    if (frameToDraw) {
      this._lastDrawnFrame = frameToDraw;
      this._drawFrame(frameToDraw);
    }
  }

  /**
   * Draw one whole photographic frame + seamless torso extension onto the 2D canvas.
   * Uses exact cover framing anchored near the top so Jess's face fills tall phone screens
   * cleanly without cropping her forehead or chin.
   */
  _drawFrame(frameImg) {
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    if (cw <= 0 || ch <= 0) return;

    const fw = this.manifest?.width || frameImg.width || 432;
    const fh = this.manifest?.height || frameImg.height || 576;
    const torsoH = this._torsoImg ? (this.manifest?.torsoHeight || 180) : 0;
    const virtH = fh + torsoH;

    // Cover scaling of virtual portrait (fw x virtH) into canvas (cw x ch)
    const scale = Math.max(cw / fw, ch / virtH);
    const drawW = fw * scale;
    const drawMainH = fh * scale;
    const drawTorsoH = torsoH * scale;
    const dx = (cw - drawW) * 0.5;
    // Anchor top cleanly (same vertical framing as v11_phone_layout_check)
    const extraH = (drawMainH + drawTorsoH) - ch;
    const dy = -extraH * 0.14;

    ctx.fillStyle = "#181a1e";
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(frameImg, dx, dy, drawW, drawMainH);
    if (this._torsoImg && drawTorsoH > 0) {
      // Overlap 1px to guarantee zero subpixel seam
      ctx.drawImage(this._torsoImg, dx, dy + drawMainH - 1, drawW, drawTorsoH + 2);
    }
  }
}
