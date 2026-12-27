/**
 * JESS v9 Living-Video + Tracked Symmetric Optical-Flow Avatar Engine
 * - Base: 15s seamless-loop 720p living video of Jess (real breathing, shoulders, auburn hair,
 *   organic micro head motion, steady eye contact, zero lighting flicker), with automatic
 *   static neutral.webp fallback & 2D Canvas fallback for older browsers / WebGL context loss.
 * - Tracking: Per-frame MediaPipe 478-pt similarity transform locked via requestVideoFrameCallback
 *   (fallback to video.currentTime) so facial overlays stay pixel-locked onto her moving head.
 * - Expressions & Lip-Sync: Symmetric 2-sided GPU DIS optical-flow morphing across recalibrated
 *   LivePortrait upper-face emotions & emotion-tinted viseme tiles (ZERO ghosting, ZERO seams).
 * - Blink Lock: Synchronizes overlay eyelids with real video blink timestamps (zero double-blinks).
 */

import {
  BehaviorDirector,
  MOTION_ACTIONS,
  ACTION_ALIASES,
  resolveCompatibleAction,
} from "./behavior_director.js?v=20261228c";

const ASSET_VERSION = "20261228c";

const VISEME_LIST = [
  "rest", "PBM", "A", "O", "U", "E", "IY", "FV", "SHZH", "SZC", "TDNL", "R", "KGH",
];

// Emotion -> upper tile, resting lower tile, speaking tint family, subtle natural posture bias
const EMOTION_MAP = {
  neutral:       { base: "calm",     upper: "neutral",      restLower: "rest",            tint: "neutral", roll:  0.000, zoom: 1.000 },
  calm:          { base: "calm",     upper: "neutral",      restLower: "rest",            tint: "neutral", roll:  0.000, zoom: 1.000 },
  warm:          { base: "warm",     upper: "warm",         restLower: "warm_smile",      tint: "warm",    roll:  0.012, zoom: 1.004 },
  smile:         { base: "warm",     upper: "warm",         restLower: "warm_smile",      tint: "warm",    roll:  0.012, zoom: 1.004 },
  friendly:      { base: "warm",     upper: "warm",         restLower: "warm_smile",      tint: "warm",    roll:  0.008, zoom: 1.004 },
  confident:     { base: "warm",     upper: "warm",         restLower: "warm_smile",      tint: "warm",    roll:  0.006, zoom: 1.006 },
  happy:         { base: "happy",    upper: "happy",        restLower: "happy_smile",     tint: "warm",    roll:  0.008, zoom: 1.008 },
  joy:           { base: "happy",    upper: "happy",        restLower: "happy_smile",     tint: "warm",    roll:  0.008, zoom: 1.008 },
  excited:       { base: "happy",    upper: "happy",        restLower: "happy_smile",     tint: "warm",    roll:  0.008, zoom: 1.010 },
  laughter:      { base: "happy",    upper: "happy",        restLower: "happy_smile",     tint: "warm",    roll:  0.008, zoom: 1.010 },
  thinking:      { base: "thinking", upper: "thinking",     restLower: "thinking_ponder", tint: "serious", roll: -0.008, zoom: 1.012 },
  focus:         { base: "thinking", upper: "brow_knit",    restLower: "thinking_ponder", tint: "serious", roll: -0.010, zoom: 1.014 },
  concentration: { base: "thinking", upper: "brow_knit",    restLower: "thinking_ponder", tint: "serious", roll: -0.012, zoom: 1.014 },
  frown:         { base: "thinking", upper: "brow_knit",    restLower: "empathy_soft",    tint: "serious", roll: -0.010, zoom: 1.010 },
  doubt:         { base: "thinking", upper: "brow_arch",    restLower: "thinking_ponder", tint: "serious", roll: -0.008, zoom: 1.008 },
  skeptical:     { base: "irony",    upper: "irony",        restLower: "irony_smirk",     tint: "irony",   roll: -0.008, zoom: 1.006 },
  irony:         { base: "irony",    upper: "irony",        restLower: "irony_smirk",     tint: "irony",   roll: -0.008, zoom: 1.006 },
  playful:       { base: "irony",    upper: "irony",        restLower: "irony_smirk",     tint: "irony",   roll: -0.012, zoom: 1.006 },
  smirk:         { base: "irony",    upper: "irony",        restLower: "irony_smirk",     tint: "irony",   roll: -0.008, zoom: 1.006 },
  empathy:       { base: "empathy",  upper: "empathy",      restLower: "empathy_soft",    tint: "serious", roll:  0.008, zoom: 1.014 },
  compassion:    { base: "empathy",  upper: "empathy",      restLower: "empathy_soft",    tint: "serious", roll:  0.008, zoom: 1.014 },
  sad:           { base: "empathy",  upper: "brow_concern", restLower: "empathy_soft",    tint: "serious", roll:  0.008, zoom: 1.010 },
  concern:       { base: "empathy",  upper: "brow_concern", restLower: "empathy_soft",    tint: "serious", roll:  0.008, zoom: 1.012 },
  curious:       { base: "surprise", upper: "brow_flash",   restLower: "warm_smile",      tint: "neutral", roll:  0.008, zoom: 1.010 },
  surprise:      { base: "surprise", upper: "surprise",     restLower: "surprise_open",   tint: "neutral", roll:  0.008, zoom: 1.012 },
  surprised:     { base: "surprise", upper: "surprise",     restLower: "surprise_open",   tint: "neutral", roll:  0.008, zoom: 1.012 },
};

const UPPER_ACTIONS = {
  "brow.flash":      { tile: "brow_flash",   dur: 0.60, strength: 0.85 },
  "brow.arch":       { tile: "brow_arch",    dur: 1.05, strength: 0.90 },
  "brow.knit":       { tile: "brow_knit",    dur: 1.05, strength: 0.88 },
  "brow.concern":    { tile: "brow_concern", dur: 1.15, strength: 0.90 },
  "eyes.inspect":    { tile: "eyes_inspect", dur: 0.95, strength: 0.85 },
  "eyes.soft":       { tile: "eyes_soft",    dur: 1.15, strength: 0.85 },
  "eyes.wink":       { tile: "wink",         dur: 0.55, strength: 0.95 },
  "gaze.left":       { tile: "gaze_left",    dur: 0.72, strength: 0.78 },
  "gaze.right":      { tile: "gaze_right",   dur: 0.72, strength: 0.78 },
  "gaze.recall":     { tile: "gaze_up",      dur: 0.82, strength: 0.78 },
  "gaze.down_soft":  { tile: "gaze_down",    dur: 0.78, strength: 0.78 },
};

const LOWER_ACTIONS = {
  "smile.polite":    { tile: "warm_smile",      dur: 1.15, strength: 0.85 },
  "smile.genuine":   { tile: "happy_smile",     dur: 1.25, strength: 0.90 },
  "mouth.ponder":    { tile: "thinking_ponder", dur: 1.10, strength: 0.85 },
  "mouth.smirk":     { tile: "irony_smirk",     dur: 1.10, strength: 0.90 },
};

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;

uniform sampler2D u_baseTex;   // Living video (or neutral.webp fallback) 768x1024 space
uniform sampler2D u_torsoTex;  // 768x320 lower torso extension for tall mobile screens
uniform sampler2D u_upperTex;
uniform sampler2D u_upperFlow;
uniform sampler2D u_lowerTex;

uniform vec2  u_canvasSize;
uniform vec2  u_imgSize;       // 768, 1344 (virtual portrait height)
uniform float u_maxFlowPx;     // 24.0

// Whole-frame subtle posture: zoom, nodYpx, rollRad
uniform vec3  u_posture;
uniform float u_breath;

// Per-frame MediaPipe similarity track: (dx, dy, scale, angle) + refCenter (cx, cy)
uniform vec4  u_track;
uniform vec2  u_refCenter;

// Upper-face uniforms
uniform vec4  u_uBoxPx;        // x, y, w, h in 768x1024 canonical px
uniform vec2  u_uGrid;         // cols, rows
uniform vec4  u_uMorph;        // idxA, idxB, tAB, ovIdx
uniform vec4  u_uState;        // ovWeight, speechBrowW, blinkPos (0..1), upperAlpha (0..1)
uniform float u_blink25Idx;

// Lower-face uniforms
uniform vec4  u_lBoxPx;        // x, y, w, h in 768x1024 canonical px
uniform vec2  u_lGrid;         // cols, rows
uniform vec4  u_lRest;         // restA, restB, restT, speechBlend
uniform vec4  u_lSpeakA;       // curIdx0, curIdx1, curT, visBlend
uniform vec4  u_lSpeakB;       // prevIdx0, prevIdx1, prevT, lowerAlpha (0..1)

varying vec2 v_uv;

vec2 tileUv(vec2 grid, float idx, vec2 loc, vec2 pad) {
  float c = mod(idx, grid.x);
  float r = floor(idx / grid.x);
  vec2 cl = clamp(loc, pad, 1.0 - pad);
  return (vec2(c, r) + cl) / grid;
}

vec2 decodeFlow(sampler2D fTex, vec2 grid, float idx, vec2 loc, vec2 boxPx) {
  vec2 enc = texture2D(fTex, tileUv(grid, idx, loc, vec2(0.015, 0.020))).rg;
  vec2 px = (enc - 0.5019608) * 2.0 * u_maxFlowPx;
  return px / boxPx;
}

// Symmetric 2-sided optical-flow morph between ANY two tiles A and B (ZERO ghosting!)
vec3 flowMorphPair(
  sampler2D cTex, sampler2D fTex, vec2 grid, vec2 boxPx,
  float iA, float iB, float t, float sLo, float sHi, vec2 loc, out vec2 fOut
) {
  vec2 pad = 1.0 / boxPx;
  if (t <= 0.002 || abs(iA - iB) < 0.5) {
    fOut = decodeFlow(fTex, grid, iA, loc, boxPx);
    return texture2D(cTex, tileUv(grid, iA, loc, pad)).rgb;
  }
  if (t >= 0.998) {
    fOut = decodeFlow(fTex, grid, iB, loc, boxPx);
    return texture2D(cTex, tileUv(grid, iB, loc, pad)).rgb;
  }
  vec2 fA = decodeFlow(fTex, grid, iA, loc, boxPx);
  vec2 fB = decodeFlow(fTex, grid, iB, loc, boxPx);
  vec2 d = fB - fA;
  vec3 cA = texture2D(cTex, tileUv(grid, iA, loc - d * t, pad)).rgb;
  vec3 cB = texture2D(cTex, tileUv(grid, iB, loc + d * (1.0 - t), pad)).rgb;
  fOut = mix(fA, fB, t);
  return mix(cA, cB, smoothstep(sLo, sHi, t));
}

// Upper face evaluation: base emotion -> speech brow -> action/gaze overlay -> crisp blink
vec3 evalUpperBase(vec2 loc, out vec2 fOut) {
  return flowMorphPair(u_upperTex, u_upperFlow, u_uGrid, u_uBoxPx.zw, u_uMorph.x, u_uMorph.y, u_uMorph.z, 0.08, 0.92, loc, fOut);
}

vec3 evalUpperWithBrow(vec2 loc, out vec2 fOut) {
  vec2 pad = 1.0 / u_uBoxPx.zw;
  vec2 fBase;
  vec3 col = evalUpperBase(loc, fBase);
  fOut = fBase;
  float sbW = u_uState.y;
  if (sbW > 0.005) {
    vec2 fBr = decodeFlow(u_upperFlow, u_uGrid, 7.0, loc, u_uBoxPx.zw);
    vec2 d = fBr - fBase;
    vec2 fTmp;
    vec3 cA = evalUpperBase(loc - d * sbW, fTmp);
    vec3 cB = texture2D(u_upperTex, tileUv(u_uGrid, 7.0, loc + d * (1.0 - sbW), pad)).rgb;
    col = mix(cA, cB, smoothstep(0.12, 0.88, sbW));
    fOut = mix(fBase, fBr, sbW);
  }
  return col;
}

vec3 evalUpperWithOverlay(vec2 loc, out vec2 fOut) {
  vec2 pad = 1.0 / u_uBoxPx.zw;
  vec2 fBase;
  vec3 col = evalUpperWithBrow(loc, fBase);
  fOut = fBase;
  float ovW = u_uState.x;
  if (ovW > 0.005) {
    float ovIdx = u_uMorph.w;
    vec2 fOv = decodeFlow(u_upperFlow, u_uGrid, ovIdx, loc, u_uBoxPx.zw);
    vec2 d = fOv - fBase;
    vec2 fTmp;
    vec3 cA = evalUpperWithBrow(loc - d * ovW, fTmp);
    vec3 cB = texture2D(u_upperTex, tileUv(u_uGrid, ovIdx, loc + d * (1.0 - ovW), pad)).rgb;
    col = mix(cA, cB, smoothstep(0.12, 0.88, ovW));
    fOut = mix(fBase, fOv, ovW);
  }
  return col;
}

vec3 evalUpperFull(vec2 loc) {
  vec2 pad = 1.0 / u_uBoxPx.zw;
  float bp = clamp(u_uState.z, 0.0, 1.0);
  if (bp <= 0.005) {
    vec2 fTmp;
    return evalUpperWithOverlay(loc, fTmp);
  }
  float seg = bp * 4.0;
  float b0 = u_blink25Idx;
  if (seg <= 1.0) {
    vec2 fOpen;
    vec3 cOpen = evalUpperWithOverlay(loc, fOpen);
    vec2 fB1 = decodeFlow(u_upperFlow, u_uGrid, b0, loc, u_uBoxPx.zw);
    vec2 d = fB1 - fOpen;
    vec2 fTmp;
    vec3 cA = evalUpperWithOverlay(loc - d * seg, fTmp);
    vec3 cB = texture2D(u_upperTex, tileUv(u_uGrid, b0, loc + d * (1.0 - seg), pad)).rgb;
    return mix(cA, cB, smoothstep(0.10, 0.90, seg));
  } else if (seg <= 2.0) {
    vec2 fTmp;
    return flowMorphPair(u_upperTex, u_upperFlow, u_uGrid, u_uBoxPx.zw, b0, b0 + 1.0, seg - 1.0, 0.10, 0.90, loc, fTmp);
  } else if (seg <= 3.0) {
    vec2 fTmp;
    return flowMorphPair(u_upperTex, u_upperFlow, u_uGrid, u_uBoxPx.zw, b0 + 1.0, b0 + 2.0, seg - 2.0, 0.10, 0.90, loc, fTmp);
  } else {
    vec2 fTmp;
    return flowMorphPair(u_upperTex, u_upperFlow, u_uGrid, u_uBoxPx.zw, b0 + 2.0, b0 + 3.0, seg - 3.0, 0.10, 0.90, loc, fTmp);
  }
}

// Lower face evaluation: direct dense real-frame sequences (ZERO optical-flow smearing!)
vec3 sampleLowerTile(float idx, vec2 loc) {
  vec2 pad = 1.0 / u_lBoxPx.zw;
  return texture2D(u_lowerTex, tileUv(u_lGrid, idx, loc, pad)).rgb;
}

vec3 evalLowerPair(float i0, float i1, float t, vec2 loc) {
  if (t <= 0.005 || abs(i0 - i1) < 0.5) return sampleLowerTile(i0, loc);
  if (t >= 0.995) return sampleLowerTile(i1, loc);
  return mix(sampleLowerTile(i0, loc), sampleLowerTile(i1, loc), smoothstep(0.16, 0.84, t));
}

vec3 evalSpeakViseme(vec2 loc) {
  vec3 cCur = evalLowerPair(u_lSpeakA.x, u_lSpeakA.y, u_lSpeakA.z, loc);
  float vb = clamp(u_lSpeakA.w, 0.0, 1.0);
  if (vb >= 0.995) return cCur;
  vec3 cPrev = evalLowerPair(u_lSpeakB.x, u_lSpeakB.y, u_lSpeakB.z, loc);
  return mix(cPrev, cCur, smoothstep(0.10, 0.90, vb));
}

vec3 evalLowerFull(vec2 loc) {
  float sb = clamp(u_lRest.w, 0.0, 1.0);
  if (sb <= 0.005) {
    return evalLowerPair(u_lRest.x, u_lRest.y, u_lRest.z, loc);
  }
  if (sb >= 0.995) {
    return evalSpeakViseme(loc);
  }
  vec3 cRest = evalLowerPair(u_lRest.x, u_lRest.y, u_lRest.z, loc);
  vec3 cSp = evalSpeakViseme(loc);
  return mix(cRest, cSp, smoothstep(0.08, 0.92, sb));
}

vec3 sampleBasePortrait(vec2 pPx) {
  // Top 0..1024 is living video (or neutral.webp); 1024..1344 is torso_ext.webp
  if (pPx.y <= 1006.0) {
    vec2 uv = clamp(vec2(pPx.x / 768.0, pPx.y / 1024.0), vec2(0.001), vec2(0.999));
    return texture2D(u_baseTex, uv).rgb;
  } else if (pPx.y < 1024.0) {
    float t = smoothstep(1006.0, 1024.0, pPx.y);
    vec2 uvA = clamp(vec2(pPx.x / 768.0, pPx.y / 1024.0), vec2(0.001), vec2(0.999));
    vec2 uvB = clamp(vec2(pPx.x / 768.0, 0.004), vec2(0.001), vec2(0.999));
    return mix(texture2D(u_baseTex, uvA).rgb, texture2D(u_torsoTex, uvB).rgb, t);
  } else {
    vec2 uv = clamp(vec2(pPx.x / 768.0, (pPx.y - 1024.0) / 320.0), vec2(0.001), vec2(0.999));
    return texture2D(u_torsoTex, uv).rgb;
  }
}

void main() {
  // Cover-fit virtual 768x1344 portrait onto canvas, anchored nicely so head sits in upper-middle
  float cAsp = u_canvasSize.x / max(1.0, u_canvasSize.y);
  float iAsp = u_imgSize.x / u_imgSize.y;
  vec2 uv = v_uv;
  if (cAsp > iAsp) {
    // Wider than 768:1344 -> crop bottom torso naturally, keep head framed
    float scaleY = iAsp / cAsp;
    uv.y = uv.y * scaleY + (1.0 - scaleY) * 0.08;
  } else {
    float scaleX = cAsp / iAsp;
    uv.x = (uv.x - 0.5) * scaleX + 0.5;
  }

  // Convert to virtual portrait pixels (768 x 1344)
  vec2 p = uv * u_imgSize;

  // Apply subtle whole-frame posture + coherent living neck/shoulder/chest breathing
  vec2 pivot = vec2(384.0, 520.0);
  vec2 q = p - pivot;
  float zoom = max(0.95, u_posture.x);
  q /= zoom;
  // Subtle organic breathing lift in shoulders/chest (y > 640) coupled softly into neck & head
  float torsoW = smoothstep(560.0, 860.0, p.y);
  float breathY = u_breath * (1.2 + 3.0 * torsoW);
  float breathX = 1.0 + u_breath * 0.0045 * torsoW;
  q.x /= breathX;
  q.y -= u_posture.y * (1.0 - 0.55 * torsoW) - breathY;
  float rollAmt = u_posture.z * (1.0 - 0.72 * torsoW);
  float cr = cos(-rollAmt);
  float sr = sin(-rollAmt);
  q = vec2(cr * q.x - sr * q.y, sr * q.x + cr * q.y);
  vec2 pVid = q + pivot;

  // 1) Sample living video base
  vec3 col = sampleBasePortrait(pVid);

  // 2) Inverse MediaPipe similarity transform: video pixel -> canonical 768x1024 face pixel
  vec2 rel = pVid - u_refCenter - u_track.xy;
  float invS = 1.0 / max(0.5, u_track.z);
  float ca = cos(-u_track.w) * invS;
  float sa = sin(-u_track.w) * invS;
  vec2 pCan = u_refCenter + vec2(ca * rel.x - sa * rel.y, sa * rel.x + ca * rel.y);

  // 3) Tracked Upper-Face Emotion / Action / Blink Overlay
  float uAlpha = clamp(u_uState.w, 0.0, 1.0);
  if (uAlpha > 0.004) {
    vec2 uLoc = (pCan - u_uBoxPx.xy) / u_uBoxPx.zw;
    if (uLoc.x > 0.0 && uLoc.x < 1.0 && uLoc.y > 0.0 && uLoc.y < 1.0) {
      vec2 du = (pCan - vec2(384.0, 340.0)) / vec2(168.0, 86.0);
      float ur = length(du);
      float um = smoothstep(1.0, 0.46, ur) * uAlpha;
      if (um > 0.002) {
        vec3 uCol = evalUpperFull(uLoc);
        col = mix(col, uCol, um);
      }
    }
  }

  // 4) Tracked Lower-Face Lip-Sync / Emotion Mouth Overlay
  float lAlpha = clamp(u_lSpeakB.w, 0.0, 1.0);
  if (lAlpha > 0.004) {
    vec2 lLoc = (pCan - u_lBoxPx.xy) / u_lBoxPx.zw;
    if (lLoc.x > 0.0 && lLoc.x < 1.0 && lLoc.y > 0.0 && lLoc.y < 1.0) {
      vec2 dlo = pCan - vec2(384.0, 558.0);
      float lrx = pCan.y < 540.0 ? 134.0 : 144.0;
      float lry = dlo.y < 0.0 ? 118.0 : 152.0;
      float lr = length(vec2(dlo.x / lrx, dlo.y / lry));
      float lm = smoothstep(1.0, 0.44, lr) * lAlpha;
      if (lm > 0.002) {
        vec3 lCol = evalLowerFull(lLoc);
        col = mix(col, lCol, lm);
      }
    }
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

export class AvatarController {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.options = options;
    this._ready = false;
    this._disposed = false;
    this._rafId = null;
    this._lastTs = 0;
    this._clock = 0;
    this._fps = 60;
    this._fpsFrames = 0;
    this._fpsAccum = 0;

    this.manifest = null;
    this._assetBase = "";
    this._images = {};
    this._videoEl = null;
    this._videoReady = false;
    this._videoMediaTime = 0;
    this._videoFrameDirty = false;
    this._rvfcHandle = null;

    // WebGL & 2D fallback state
    this.gl = null;
    this._ctx2d = null;
    this._use2D = false;
    this._prog = null;
    this._u = {};
    this._tex = {};
    this._vbo = null;

    // Behavior director (blinks, subtle occasional micro-glances, nods, breathing)
    this.director = new BehaviorDirector();

    // Dialogue & emotion state
    this._dialogueState = "idle";
    this._curEmotion = "calm";
    this._targetEmotion = "calm";
    this._listeningResetTimer = 0;
    this._speechEnergy = 0;
    this._speechBrowW = 0;

    // Upper-face morph state
    this._uFrom = 0;
    this._uTo = 0;
    this._uT = 1.0;
    this._uSpeed = 2.6;
    this._uAlpha = 0.0;

    // Lower-face rest/emotion morph state
    this._restFrom = 0;
    this._restTo = 0;
    this._restT = 1.0;
    this._restSpeed = 2.6;
    this._curTint = "neutral";
    this._lAlpha = 0.0;

    // Lower-face speaking viseme state
    this._visCur = "rest";
    this._stepCur = 0.0;
    this._visTarget = "rest";
    this._stepTarget = 0.0;
    this._visPrev = "rest";
    this._stepPrev = 0.0;
    this._visBlend = 1.0;
    this._speechBlend = 0.0;
    this._speechActive = false;
    this._curVisemes = {};

    // Actions
    this._upperAction = null;
    this._lowerAction = null;
    this._actionLog = [];

    // Subtle whole-frame posture springs (zoom, nodYpx, rollRad)
    this._postureCur = { zoom: 1.0, nodY: 0.0, roll: 0.0 };
    this._postureTgt = { zoom: 1.0, nodY: 0.0, roll: 0.0 };
    this._nodAnim = null;
    this._tiltAnim = null;
    this._nodSpring = { pos: 0, vel: 0 };
    this._driftTimer = 1.8;
    this._driftTgt = { nodY: 0, roll: 0, zoom: 1.0 };
    this._driftCur = { nodY: 0, roll: 0, zoom: 1.0 };
    this._prevSpeechEnergy = 0;
    this._speechNodCooldown = 0;
    this._headCur = { yaw: 0, pitch: 0, roll: 0 };

    // Bind gesture unlock for iOS Safari autoplay
    this._onUserGesture = () => {
      if (this._videoEl && this._videoEl.paused) {
        this._videoEl.play().catch(() => {});
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("pointerdown", this._onUserGesture, { passive: true });
      window.addEventListener("touchstart", this._onUserGesture, { passive: true });
      window.addEventListener("click", this._onUserGesture, { passive: true });
    }

    this._initWebGL();
  }

  _initWebGL() {
    if (!this.canvas) return;
    try {
      const gl = this.canvas.getContext("webgl", {
        alpha: false,
        antialias: true,
        premultipliedAlpha: false,
        powerPreference: "high-performance",
        preserveDrawingBuffer: false,
      }) || this.canvas.getContext("experimental-webgl");
      if (gl) {
        this.gl = gl;
        this._setupGlResources(gl);
        this.canvas.addEventListener("webglcontextlost", (e) => this._handleContextLost(e), false);
        this.canvas.addEventListener("webglcontextrestored", () => this._handleContextRestored(), false);
        return;
      }
    } catch (_) {}
    this._ensureFallback2D();
  }

  _setupGlResources(gl) {
    const vs = this._compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = this._compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error("WebGL link error: " + gl.getProgramInfoLog(prog));
    }
    this._prog = prog;
    gl.useProgram(prog);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this._vbo = vbo;

    const uNames = [
      "u_baseTex", "u_torsoTex", "u_upperTex", "u_upperFlow", "u_lowerTex",
      "u_canvasSize", "u_imgSize", "u_maxFlowPx", "u_posture", "u_breath", "u_track", "u_refCenter",
      "u_uBoxPx", "u_uGrid", "u_uMorph", "u_uState", "u_blink25Idx",
      "u_lBoxPx", "u_lGrid", "u_lRest", "u_lSpeakA", "u_lSpeakB",
    ];
    this._u = {};
    for (const n of uNames) this._u[n] = gl.getUniformLocation(prog, n);
  }

  _ensureFallback2D() {
    this._use2D = true;
    this.gl = null;
    if (this.canvas) {
      this._ctx2d = this.canvas.getContext("2d");
    }
  }

  _handleContextLost(e) {
    e.preventDefault();
    this._ensureFallback2D();
  }

  _handleContextRestored() {
    try {
      const gl = this.canvas.getContext("webgl");
      if (gl) {
        this.gl = gl;
        this._use2D = false;
        this._setupGlResources(gl);
        if (this._ready) this._uploadAllStaticTextures();
      }
    } catch (_) {
      this._ensureFallback2D();
    }
  }

  _compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error("Shader compile error: " + gl.getShaderInfoLog(sh));
    }
    return sh;
  }

  _assetUrl(rel) {
    const base = this._assetBase.replace(/\/+$/, "");
    return `${base}/${rel}?v=${ASSET_VERSION}`;
  }

  _loadImg(relPath) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(new Error(`Failed to load ${relPath}: ${err}`));
      img.src = this._assetUrl(relPath);
    });
  }

  _initIdleVideo(relPath) {
    if (typeof document === "undefined" || !relPath) return;
    const vid = document.createElement("video");
    vid.muted = true;
    vid.defaultMuted = true;
    vid.loop = true;
    vid.autoplay = true;
    vid.playsInline = true;
    vid.setAttribute("muted", "");
    vid.setAttribute("playsinline", "");
    vid.setAttribute("webkit-playsinline", "");
    vid.preload = "auto";
    vid.crossOrigin = "anonymous";
    vid.src = this._assetUrl(relPath);

    const onFrame = (_now, meta) => {
      if (this._disposed) return;
      if (meta && typeof meta.mediaTime === "number") {
        this._videoMediaTime = meta.mediaTime;
      } else if (vid) {
        this._videoMediaTime = vid.currentTime || 0;
      }
      this._videoReady = vid.readyState >= 2 && vid.videoWidth > 0;
      this._videoFrameDirty = true;
      if (typeof vid.requestVideoFrameCallback === "function") {
        this._rvfcHandle = vid.requestVideoFrameCallback(onFrame);
      }
    };

    vid.addEventListener("loadeddata", () => {
      this._videoReady = vid.videoWidth > 0;
      this._videoFrameDirty = true;
      vid.play().catch(() => {});
      if (typeof vid.requestVideoFrameCallback === "function" && this._rvfcHandle === null) {
        this._rvfcHandle = vid.requestVideoFrameCallback(onFrame);
      }
    });
    vid.addEventListener("canplay", () => {
      vid.play().catch(() => {});
    });
    vid.addEventListener("error", () => {
      this._videoReady = false;
    });

    this._videoEl = vid;
    vid.load();
    vid.play().catch(() => {});
  }

  async load(modelOrBaseUrl, _expressionsUrl, onProgress) {
    return this.loadModel(modelOrBaseUrl, onProgress);
  }

  getAvailableVisemes() {
    return [...VISEME_LIST];
  }

  async loadModel(assetBase, onProgress) {
    this._assetBase = assetBase || "./assets/jess_v9";
    if (onProgress) onProgress(0.05);

    const res = await fetch(this._assetUrl("manifest.json"));
    if (!res.ok) throw new Error(`Failed to fetch manifest.json (${res.status})`);
    this.manifest = await res.json();
    if (onProgress) onProgress(0.15);

    // Start loading living video in parallel (non-blocking — neutral.webp renders immediately!)
    if (this.manifest.idleVideo) {
      this._initIdleVideo(this.manifest.idleVideo);
    }

    const keys = [
      ["neutral",   this.manifest.neutral],
      ["torsoExt",  this.manifest.torsoExt],
      ["upperTex",  this.manifest.upperAtlas.file],
      ["upperFlow", this.manifest.upperAtlas.flowFile],
      ["lowerTex",  this.manifest.lowerAtlas.file],
    ];
    let done = 0;
    const loaded = await Promise.all(
      keys.map(async ([k, rel]) => {
        const im = await this._loadImg(rel);
        done += 1;
        if (onProgress) onProgress(0.15 + 0.80 * (done / keys.length));
        return [k, im];
      })
    );
    for (const [k, im] of loaded) this._images[k] = im;

    if (this.gl && !this._use2D) {
      this._uploadAllStaticTextures();
    }

    this._ready = true;
    if (onProgress) onProgress(1.0);
    this._renderFrame();
    return this.manifest;
  }

  _createTex(gl, src, unit, isFlow = false) {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    return t;
  }

  _uploadAllStaticTextures() {
    const gl = this.gl;
    if (!gl || !this._images.neutral) return;
    gl.useProgram(this._prog);
    this._tex.base      = this._createTex(gl, this._images.neutral,   0);
    this._tex.torso     = this._createTex(gl, this._images.torsoExt,  1);
    this._tex.upperTex  = this._createTex(gl, this._images.upperTex,  2);
    this._tex.upperFlow = this._createTex(gl, this._images.upperFlow, 3, true);
    this._tex.lowerTex  = this._createTex(gl, this._images.lowerTex,  4);
    gl.uniform1i(this._u.u_baseTex,   0);
    gl.uniform1i(this._u.u_torsoTex,  1);
    gl.uniform1i(this._u.u_upperTex,  2);
    gl.uniform1i(this._u.u_upperFlow, 3);
    gl.uniform1i(this._u.u_lowerTex,  4);
  }

  resize(width, height) {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (this.gl) this.gl.viewport(0, 0, w, h);
    if (this._ready) this._renderFrame();
  }

  startLiveLoop() {
    if (this._rafId !== null) return;
    this._lastTs = performance.now();
    const tick = (now) => {
      if (this._disposed) return;
      const dt = clamp((now - this._lastTs) / 1000, 0.001, 0.06);
      this._lastTs = now;
      this._fpsFrames += 1;
      this._fpsAccum += dt;
      if (this._fpsAccum >= 0.5) {
        this._fps = Math.round(this._fpsFrames / this._fpsAccum);
        this._fpsFrames = 0;
        this._fpsAccum = 0;
      }
      if (this._ready) {
        this._step(dt);
        this._renderFrame();
      }
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  stopLiveLoop() {
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  dispose() {
    this._disposed = true;
    this.stopLiveLoop();
    if (this._videoEl) {
      try { this._videoEl.pause(); this._videoEl.src = ""; } catch (_) {}
      this._videoEl = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerdown", this._onUserGesture);
      window.removeEventListener("touchstart", this._onUserGesture);
      window.removeEventListener("click", this._onUserGesture);
    }
  }

  getAvailableEmotions() { return Object.keys(EMOTION_MAP); }

  _upperIdx(name) {
    return this.manifest?.upperMap?.[name] ?? 0;
  }

  _lowerIdx(name) {
    return this.manifest?.lowerMap?.[name] ?? 0;
  }

  _setUpperTarget(tileName, speed = 2.6) {
    const idx = this._upperIdx(tileName);
    if (idx === this._uTo) return;
    this._uFrom = this._uT >= 0.5 ? this._uTo : this._uFrom;
    this._uTo = idx;
    this._uT = 0.0;
    this._uSpeed = clamp(speed, 1.2, 8.0);
  }

  _setRestTarget(tileName, speed = 2.6) {
    const idx = this._lowerIdx(tileName);
    if (idx === this._restTo) return;
    this._restFrom = this._restT >= 0.5 ? this._restTo : this._restFrom;
    this._restTo = idx;
    this._restT = 0.0;
    this._restSpeed = clamp(speed, 1.2, 8.0);
  }

  setDialogueState(state) {
    const prev = this._dialogueState;
    this._dialogueState = state || "idle";
    if (this.director) this.director.setDialogueState(this._dialogueState);

    if (this._dialogueState === "speaking") {
      this._listeningResetTimer = 0;
      if (this._videoEl && this._videoEl.paused) this._videoEl.play().catch(() => {});
    } else if (this._dialogueState === "thinking") {
      this._listeningResetTimer = 0;
      this.setEmotion("thinking", 0.85, { transitionSpeed: 2.4 });
    } else if (this._dialogueState === "listening" || this._dialogueState === "idle") {
      this._speechActive = false;
      this._visTarget = "rest";
      this._stepTarget = 0.0;
      // Immediately release any resting emotion mouth back to relaxed neutral so she NEVER freezes in a grin!
      this._setRestTarget("rest", 1.85);
      if (prev === "speaking" || prev === "thinking") {
        // Gently ease upper-face emotion back to relaxed listening after a brief natural beat
        this._listeningResetTimer = 0.72;
      } else {
        this._listeningResetTimer = 0.20;
      }
    }
  }

  setUserSpeechLevel(level) { if (this.director) this.director.setUserSpeechLevel(level); }
  setSpeechEnergy(level) { this._speechEnergy = clamp(Number(level) || 0, 0, 1); }

  setVisemeTarget({ viseme = "rest", step = 0, active = false } = {}) {
    const v = VISEME_LIST.includes(viseme) ? viseme : "rest";
    const s = clamp(Number(step) || 0, 0, 3.0);
    this._speechActive = !!active;
    if (v !== this._visTarget && s > 0.25) {
      this._visPrev = this._visCur;
      this._stepPrev = this._stepCur;
      this._visBlend = 0.0;
    }
    this._visTarget = v;
    this._stepTarget = s;
  }

  setMouthTarget({ open = 0, pbm = 0, fv = 0, active = false } = {}) {
    this._speechActive = !!active;
    if (pbm > 0.45) {
      this.setVisemeTarget({ viseme: "PBM", step: pbm * 3.0, active });
    } else if (fv > 0.45) {
      this.setVisemeTarget({ viseme: "FV", step: fv * 3.0, active });
    } else if (open > 0.06) {
      this.setVisemeTarget({ viseme: "A", step: open * 3.0, active });
    } else {
      this.setVisemeTarget({ viseme: "rest", step: 0, active });
    }
  }

  stopAllActions() {
    this._upperAction = null;
    this._lowerAction = null;
    this._nodAnim = null;
    this._speechActive = false;
    this._visTarget = "rest";
    this._stepTarget = 0.0;
    this._speechEnergy = 0;
  }

  setIdleEnabled(enabled) { if (this.director) this.director.setIdleEnabled(enabled); }

  setEmotion(emotionName, intensity = 1.0, { transitionSpeed } = {}) {
    const key = String(emotionName || "calm").toLowerCase().trim();
    const spec = EMOTION_MAP[key] || EMOTION_MAP.calm;
    const prevEmo = this._curEmotion;
    const speed = transitionSpeed ? clamp(transitionSpeed * 0.35, 1.15, 3.2) : 1.55;
    if (prevEmo && prevEmo !== spec.base && this.director && Math.random() < 0.15) this.director.triggerBlink();

    this._targetEmotion = spec.base;
    this._curEmotion = spec.base;
    this._curTint = spec.tint;
    this._listeningResetTimer = 0;

    if (intensity <= 0.1 || spec.base === "calm") {
      this._setUpperTarget("neutral", speed);
      this._setRestTarget("rest", speed);
      this._postureTgt.roll = 0.0;
      this._postureTgt.zoom = 1.0;
    } else {
      this._setUpperTarget(spec.upper, speed);
      this._setRestTarget(spec.restLower, speed);
      this._postureTgt.roll = spec.roll * clamp(intensity, 0.3, 1.2);
      this._postureTgt.zoom = 1.0 + (spec.zoom - 1.0) * clamp(intensity, 0.3, 1.2);
    }
  }

  setEmotionWeights(weightsMap, { transitionSpeed } = {}) {
    if (!weightsMap || typeof weightsMap !== "object") return;
    let best = "calm";
    let bestW = 0.08;
    for (const [k, w] of Object.entries(weightsMap)) {
      if (Number(w) > bestW) { bestW = Number(w); best = k; }
    }
    this.setEmotion(best, bestW, { transitionSpeed });
  }

  setViseme(visemeName, weight = 1.0) {
    const w = clamp(Number(weight) || 0, 0, 1);
    this._curVisemes = { [visemeName]: w };
    if (visemeName === "rest") {
      this.setVisemeTarget({ viseme: "rest", step: 0, active: false });
    }
  }

  setVisemeWeights(weightsMap = {}) {
    this._curVisemes = { ...weightsMap };
  }

  setExtraShapes() {}
  setHeadTarget(rot = {}) {
    if (typeof rot.roll === "number") this._postureTgt.roll = clamp(rot.roll, -0.06, 0.06);
  }
  setGazeTarget({ yaw = 0, pitch = 0 } = {}) {
    if (Math.abs(yaw) > 0.12) {
      this.playAction(yaw < 0 ? "gaze.left" : "gaze.right", { duration: 0.65, strength: 0.72 });
    } else if (pitch > 0.12) {
      this.playAction("gaze.recall", { duration: 0.70, strength: 0.72 });
    } else if (pitch < -0.12) {
      this.playAction("gaze.down_soft", { duration: 0.70, strength: 0.72 });
    }
  }
  glance({ yaw = 0.16, pitch = 0, duration = 0.55 } = {}) {
    const act = Math.abs(yaw) >= Math.abs(pitch)
      ? (yaw < 0 ? "gaze.left" : "gaze.right")
      : (pitch >= 0 ? "gaze.recall" : "gaze.down_soft");
    this.playAction(act, { duration, strength: 0.72 });
  }
  triggerBlink() { if (this.director) this.director.triggerBlink(); }
  nod({ strength = 0.75, duration = 0.52 } = {}) { this.playAction("head.nod", { strength, duration }); }

  playAction(actionId, options = {}) {
    if (!actionId) return;
    const rawStr = typeof actionId === "string"
      ? actionId
      : (actionId?.id || actionId?.action || actionId?.actionId || "");
    const raw = String(rawStr).trim();
    if (!raw) return;
    const resVal = resolveCompatibleAction
      ? resolveCompatibleAction(raw, this._curEmotion)
      : (ACTION_ALIASES?.[raw] || raw);
    const resolved = typeof resVal === "string"
      ? resVal
      : (resVal?.actionId || resVal?.action || resVal?.id || ACTION_ALIASES?.[raw] || raw);
    if (!resolved) return;

    this._actionLog.push({ id: resolved, raw, at: performance.now(), source: options.source || "api" });
    if (this._actionLog.length > 40) this._actionLog.shift();

    if (resolved === "head.nod" || resolved === "nod" || resolved === "gesture.emphasis" || resolved === "head.agree" || resolved === "head.punctuate" || resolved === "head.confirm") {
      this._nodAnim = {
        elapsed: 0,
        dur: clamp(options.duration || 0.52, 0.28, 0.95),
        strength: clamp(options.strength || 0.72, 0.25, 1.0),
      };
      return;
    }
    if (resolved === "head.tilt" || resolved === "head.weigh") {
      const sign = options.sign || (Math.random() < 0.5 ? 1 : -1);
      this._tiltAnim = {
        elapsed: 0,
        dur: clamp(options.duration || 1.5, 0.7, 2.8),
        strength: clamp(options.strength || 0.62, 0.2, 1.0),
        sign,
      };
      return;
    }

    if (UPPER_ACTIONS[resolved]) {
      const spec = UPPER_ACTIONS[resolved];
      this._upperAction = {
        tileIdx: this._upperIdx(spec.tile),
        elapsed: 0,
        dur: options.duration || spec.dur,
        strength: clamp(options.strength || spec.strength, 0.2, 1.0),
      };
      return;
    }

    if (LOWER_ACTIONS[resolved]) {
      const spec = LOWER_ACTIONS[resolved];
      this._lowerAction = {
        tileIdx: this._lowerIdx(spec.tile),
        elapsed: 0,
        dur: options.duration || spec.dur,
        strength: clamp(options.strength || spec.strength, 0.2, 1.0),
      };
      return;
    }

    if (this.director && MOTION_ACTIONS?.[resolved]) {
      this.director.playMotionAction?.(resolved, options);
    }
  }

  setMouthFromAudioLevel(level) {
    const lv = clamp(Number(level) || 0, 0, 1);
    this._speechEnergy = lv;
    if (lv > 0.04) {
      this.setVisemeTarget({ viseme: "A", step: Math.pow(lv, 0.72) * 3.0, active: true });
    } else {
      this.setVisemeTarget({ viseme: "rest", step: 0, active: false });
    }
  }

  attachAudioElement(audioEl) { this._audioEl = audioEl; }

  composeShapes({ visemeWeights = {}, emotionWeights = {} } = {}) {
    if (Object.keys(emotionWeights).length) this.setEmotionWeights(emotionWeights);
    if (Object.keys(visemeWeights).length) this.setVisemeWeights(visemeWeights);
  }

  applyFrame({ head, eyes } = {}) {
    if (head) this.setHeadTarget(head);
    if (eyes) this.setGazeTarget(eyes);
    this._step(1 / 60);
    if (this._ready) this._renderFrame();
  }

  getActionLog() { return [...this._actionLog]; }

  getDebugState() {
    const v = this._curVisemes;
    const isPbm = this._visCur === "PBM" && (this._stepCur > 0.35 || this._stepTarget > 0.5);
    const jawOpen = isPbm ? 0.02 : clamp(this._stepCur / 3.0, 0, 1);
    const pbmPress = clamp(Math.max(isPbm ? Math.max(this._stepCur, this._stepTarget) / 3.0 : 0, (v.PBM || 0) * 0.92), 0, 1);
    return {
      ready: this._ready,
      engine: "jess-v9-living-video-optflow",
      videoActive: this._isVideoPlaying(),
      fps: this._fps,
      loadedImages: this._ready ? 54 : 0,
      loadedTiles: this._ready ? 54 : 0,
      dialogueState: this._dialogueState,
      emotion: this._curEmotion,
      targetEmotion: this._targetEmotion,
      targetEmotions: { [this._targetEmotion]: this._targetEmotion === "calm" ? 0 : 1 },
      upperState: { from: this._uFrom, to: this._uTo, t: Number(this._uT.toFixed(2)), alpha: Number(this._uAlpha.toFixed(2)) },
      visemeState: {
        cur: this._visCur,
        step: Number(this._stepCur.toFixed(2)),
        prev: this._visPrev,
        blend: Number(this._visBlend.toFixed(2)),
        speechBlend: Number(this._speechBlend.toFixed(2)),
        lowerAlpha: Number(this._lAlpha.toFixed(2)),
      },
      lastActionId: this._actionLog.length ? this._actionLog[this._actionLog.length - 1].id : null,
      appliedShapes: {
        jawOpen: Number(jawOpen.toFixed(3)),
        mouthPress_L: Number(pbmPress.toFixed(3)),
        mouthPress_R: Number(pbmPress.toFixed(3)),
      },
      head: { ...this._headCur },
      blinkPhase: this.director ? Number(this.director.blinkPhase.toFixed(2)) : 0,
      gazeKey: this.director?.gazeKey || null,
    };
  }

  _isVideoPlaying() {
    return !!(this._videoEl && this._videoReady && !this._videoEl.paused && this._videoEl.readyState >= 2);
  }

  _sampleVideoTrack() {
    const trk = this.manifest?.idleTrack;
    if (!trk || !trk.tracks || !trk.tracks.length || !this._isVideoPlaying()) {
      return { dx: 0, dy: 0, sc: 1, ang: 0, blink: 0 };
    }
    const fps = trk.fps || 24;
    const n = trk.tracks.length;
    const t = typeof this._videoEl.requestVideoFrameCallback === "function"
      ? this._videoMediaTime
      : (this._videoEl.currentTime || 0);
    const f = ((t * fps) % n + n) % n;
    const i0 = Math.floor(f) % n;
    const i1 = (i0 + 1) % n;
    const frac = f - Math.floor(f);
    const a = trk.tracks[i0];
    const b = trk.tracks[i1];
    const bl0 = trk.blinks ? (trk.blinks[i0] || 0) : 0;
    const bl1 = trk.blinks ? (trk.blinks[i1] || 0) : 0;
    return {
      dx: lerp(a[0], b[0], frac),
      dy: lerp(a[1], b[1], frac),
      sc: lerp(a[2], b[2], frac),
      ang: lerp(a[3], b[3], frac),
      blink: lerp(bl0, bl1, frac),
    };
  }

  _evalEnvelope(act) {
    if (!act) return 0;
    const p = clamp(act.elapsed / Math.max(0.05, act.dur), 0, 1);
    const rise = smoothstep(0.0, 0.22, p);
    const fall = 1.0 - smoothstep(0.68, 1.0, p);
    return rise * fall * act.strength;
  }

  _resolveVisemePair(visName, stepVal) {
    const v = VISEME_LIST.includes(visName) ? visName : "rest";
    const s = clamp(stepVal, 0, 3.0);
    const restIdx = this._lowerIdx("rest");
    if (v === "rest" || s <= 0.03) {
      return [restIdx, restIdx, 0.0];
    }

    const famSeq = this.manifest?.lowerFamilies?.[this._curTint]?.[v];
    const seq = (Array.isArray(famSeq) && famSeq.length >= 2)
      ? famSeq
      : this.manifest?.lowerSequences?.[v];
    if (Array.isArray(seq) && seq.length >= 2) {
      const norm = Math.pow(clamp(s / 3.0, 0, 1), 0.96);
      const pos = norm * (seq.length - 1);
      const i0 = Math.min(seq.length - 1, Math.floor(pos));
      const i1 = Math.min(seq.length - 1, i0 + 1);
      const frac = pos - i0;
      return [this._lowerIdx(seq[i0]), this._lowerIdx(seq[i1]), frac];
    }

    const fullIdx = this._lowerIdx(v);
    return [restIdx, fullIdx, clamp(s / 2.6, 0, 1)];
  }

  _step(dt) {
    this._clock += dt;

    // Auto-return to relaxed listening state after speech ends (slow, natural settle)
    if (this._listeningResetTimer > 0) {
      this._listeningResetTimer -= dt;
      if (this._listeningResetTimer <= 0 && (this._dialogueState === "listening" || this._dialogueState === "idle")) {
        this._curEmotion = "calm";
        this._targetEmotion = "calm";
        this._curTint = "neutral";
        this._setUpperTarget("neutral", 1.05);
        this._setRestTarget("rest", 1.05);
        this._postureTgt.roll = 0.0;
        this._postureTgt.zoom = 1.0;
      }
    }

    // Advance director (organic blinks + brief glances + conversational nods/tilts)
    if (this.director) {
      const autoAct = this.director.update(dt, {
        isSpeaking: this._dialogueState === "speaking",
        hasMotionAction: this._nodAnim !== null || this._tiltAnim !== null,
      });
      if (autoAct && autoAct.id) {
        this.playAction(autoAct.id, autoAct.options || { source: "auto" });
      }
    }

    // Emotion & rest morphs
    if (this._uT < 1.0) this._uT = Math.min(1.0, this._uT + this._uSpeed * dt);
    if (this._restT < 1.0) this._restT = Math.min(1.0, this._restT + this._restSpeed * dt);

    // Actions
    if (this._upperAction) {
      this._upperAction.elapsed += dt;
      if (this._upperAction.elapsed >= this._upperAction.dur) this._upperAction = null;
    }
    if (this._lowerAction) {
      this._lowerAction.elapsed += dt;
      if (this._lowerAction.elapsed >= this._lowerAction.dur) this._lowerAction = null;
    }

    // Smooth, continuous conversational viseme motion (no snapping between distant shapes)
    const isStop = this._visTarget === "PBM" || this._visTarget === "FV";
    const stepRate = this._speechActive
      ? (this._stepTarget > this._stepCur ? (isStop ? 20.0 : 14.5) : 10.5)
      : 7.2; // Smooth visible jaw closing through real frames when speech ends
    this._stepCur = lerp(this._stepCur, this._stepTarget, 1.0 - Math.exp(-stepRate * dt));
    if (this._visCur !== this._visTarget && (this._speechActive || this._stepCur < 0.08)) {
      this._visCur = this._visTarget;
    }
    if (this._visBlend < 1.0) {
      this._visBlend = Math.min(1.0, this._visBlend + 9.5 * dt); // ~105ms smooth continuous crossfade
    }

    // Hold speechBlend while jaw closes smoothly, then ease cleanly back to living idle mouth
    const wantSpeak = (this._speechActive || this._stepCur > 0.22) ? 1.0 : 0.0;
    const sbRate = wantSpeak > this._speechBlend ? 14.0 : 5.2;
    this._speechBlend = lerp(this._speechBlend, wantSpeak, 1.0 - Math.exp(-sbRate * dt));

    // Subtle speech-coupled brow lift on vocal emphasis
    const wantBrow = (this._dialogueState === "speaking" && this._curEmotion !== "thinking" && this._curEmotion !== "empathy")
      ? clamp((this._speechEnergy - 0.26) * 0.55, 0, 0.28)
      : 0.0;
    this._speechBrowW = lerp(this._speechBrowW, wantBrow, 1.0 - Math.exp(-8.0 * dt));

    // Compute overlay alphas (keep upper active during blinks & glances so they always render cleanly!)
    const hasDirEye = !!(this.director && (
      this.director.blinkPhase > 0.01 ||
      (this.director.gazeKey != null && this.director.gazeWeight > 0.01) ||
      (this.director.microGazeKey != null && this.director.microGazeWeight > 0.01)
    ));
    const upperNeeded = (this._uTo !== 0 || (this._uFrom !== 0 && this._uT < 0.99) ||
      this._upperAction !== null || this._speechBrowW > 0.02 || hasDirEye) ? 1.0 : 0.0;
    const uAlphaRate = upperNeeded > this._uAlpha ? 12.0 : 3.2;
    this._uAlpha = lerp(this._uAlpha, upperNeeded, 1.0 - Math.exp(-uAlphaRate * dt));

    const lowerNeeded = (this._speechBlend > 0.015 || this._restTo !== 0 ||
      (this._restFrom !== 0 && this._restT < 0.99) || this._lowerAction !== null) ? 1.0 : 0.0;
    const lAlphaRate = lowerNeeded > this._lAlpha ? 16.0 : 3.8;
    this._lAlpha = lerp(this._lAlpha, lowerNeeded, 1.0 - Math.exp(-lAlphaRate * dt));

    // Speech-energy driven organic emphasis nod impulses (damped spring, NEVER sine wave!)
    this._speechNodCooldown = Math.max(0, this._speechNodCooldown - dt);
    const eDelta = this._speechEnergy - this._prevSpeechEnergy;
    this._prevSpeechEnergy = this._speechEnergy;
    if (this._dialogueState === "speaking" && eDelta > 0.18 && this._speechEnergy > 0.40 && this._speechNodCooldown <= 0) {
      this._nodSpring.vel += clamp(eDelta * 130.0, 14.0, 42.0);
      this._speechNodCooldown = 0.75 + Math.random() * 0.65;
    }

    // Integrate damped spring for subtle organic nod micro-impulses
    const kSpring = 32.0;
    const cDamp = 9.8;
    const acc = -kSpring * this._nodSpring.pos - cDamp * this._nodSpring.vel;
    this._nodSpring.vel += acc * dt;
    this._nodSpring.pos = clamp(this._nodSpring.pos + this._nodSpring.vel * dt, -5.0, 10.0);

    // Small occasional conversational nod (modest vertical dip, zero sideways drift)
    let nodY = this._nodSpring.pos;
    if (this._nodAnim) {
      this._nodAnim.elapsed += dt;
      const p = this._nodAnim.elapsed / this._nodAnim.dur;
      if (p >= 1.0) {
        this._nodAnim = null;
      } else {
        const dip = p < 0.42
          ? smoothstep(0.0, 0.42, p)
          : 1.0 - smoothstep(0.42, 1.0, p);
        nodY += dip * 13.5 * this._nodAnim.strength;
      }
    }

    // Rare, very slight head tilt (max ~1.0 deg, zero sideways wandering)
    let tiltRoll = 0.0;
    if (this._tiltAnim) {
      this._tiltAnim.elapsed += dt;
      const p = this._tiltAnim.elapsed / this._tiltAnim.dur;
      if (p >= 1.0) {
        this._tiltAnim = null;
      } else {
        const env = smoothstep(0.0, 0.30, p) * (1.0 - smoothstep(0.68, 1.0, p));
        tiltRoll = env * 0.018 * this._tiltAnim.strength * this._tiltAnim.sign;
      }
    }

    // Zero sideways roll drift; only very gentle vertical poise & micro-zoom life
    this._driftTimer -= dt;
    if (this._driftTimer <= 0) {
      this._driftTimer = 3.2 + Math.random() * 2.8;
      this._driftTgt.nodY = (Math.random() * 2 - 1) * 2.2;
      this._driftTgt.roll = 0.0;
      this._driftTgt.zoom = 1.001 + Math.random() * 0.006;
    }
    const dRate = 0.9;
    this._driftCur.nodY = lerp(this._driftCur.nodY, this._driftTgt.nodY, 1.0 - Math.exp(-dRate * dt));
    this._driftCur.roll = 0.0;
    this._driftCur.zoom = lerp(this._driftCur.zoom, this._driftTgt.zoom, 1.0 - Math.exp(-dRate * dt));

    const posRate = 3.2;
    const tgtZoom = this._postureTgt.zoom * this._driftCur.zoom;
    const tgtRoll = clamp(this._postureTgt.roll + tiltRoll, -0.022, 0.022);
    const tgtNodY = clamp(nodY + this._driftCur.nodY, -8.0, 16.0);

    this._postureCur.zoom = lerp(this._postureCur.zoom, tgtZoom, 1.0 - Math.exp(-posRate * dt));
    this._postureCur.roll = lerp(this._postureCur.roll, tgtRoll, 1.0 - Math.exp(-posRate * dt));
    this._postureCur.nodY = lerp(this._postureCur.nodY, tgtNodY, 1.0 - Math.exp(-10.0 * dt));

    this._headCur.roll = this._postureCur.roll;
    this._headCur.pitch = this._postureCur.nodY * 0.008;
    this._headCur.yaw = 0;
  }

  _renderFrame() {
    if (!this._ready || !this.manifest) return;
    if (this._use2D || !this.gl) {
      this._render2DFallback();
      return;
    }

    const gl = this.gl;
    gl.useProgram(this._prog);

    // Upload current living video frame when available
    if (this._isVideoPlaying()) {
      const needUpload = this._videoFrameDirty || typeof this._videoEl.requestVideoFrameCallback !== "function";
      if (needUpload) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this._tex.base);
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this._videoEl);
        } catch (_) {}
        this._videoFrameDirty = false;
      }
    }

    const tr = this._sampleVideoTrack();
    const refC = this.manifest.idleTrack?.refCenter || [384.0, 410.0];
    const ub = this.manifest.upperBox;
    const lb = this.manifest.lowerBox;
    const ua = this.manifest.upperAtlas;
    const la = this.manifest.lowerAtlas;

    // Upper action or director micro-glance
    let ovIdx = 0;
    let ovW = 0.0;
    if (this._upperAction) {
      ovIdx = this._upperAction.tileIdx;
      ovW = this._evalEnvelope(this._upperAction);
    } else if (this.director?.gazeKey && this.director.gazeWeight > 0.015) {
      ovIdx = this._upperIdx(this.director.gazeKey);
      ovW = this.director.gazeWeight;
    } else if (this.director?.microGazeKey && this.director.microGazeWeight > 0.01) {
      ovIdx = this._upperIdx(this.director.microGazeKey);
      ovW = this.director.microGazeWeight;
    }

    // Lock overlay blinks to real video blinks so eyelids NEVER ghost!
    const synBlink = this.director ? this.director.blinkPhase : 0.0;
    const vidBlink = clamp((tr.blink - 0.12) / 0.55, 0.0, 1.0);
    const blinkPos = Math.max(synBlink, vidBlink);

    // Lower action override on rest mouth if active
    let rA = this._restFrom;
    let rB = this._restTo;
    let rT = this._restT;
    if (this._lowerAction) {
      const lw = this._evalEnvelope(this._lowerAction);
      if (lw > 0.02) {
        rA = rB;
        rB = this._lowerAction.tileIdx;
        rT = lw;
      }
    }

    const [c0, c1, cT] = this._resolveVisemePair(this._visCur, this._stepCur);
    const [p0, p1, pT] = this._resolveVisemePair(this._visPrev, this._stepPrev);

    gl.uniform2f(this._u.u_canvasSize, this.canvas.width, this.canvas.height);
    gl.uniform2f(this._u.u_imgSize, 768.0, 1344.0);
    gl.uniform1f(this._u.u_maxFlowPx, this.manifest.maxFlowPx || 24.0);
    const breathPhase = Math.sin(this._clock * 1.38) * 0.78 + Math.sin(this._clock * 0.53 + 1.1) * 0.22;
    gl.uniform3f(this._u.u_posture, this._postureCur.zoom, this._postureCur.nodY, this._postureCur.roll);
    gl.uniform1f(this._u.u_breath, breathPhase);
    gl.uniform4f(this._u.u_track, tr.dx, tr.dy, tr.sc, tr.ang);
    gl.uniform2f(this._u.u_refCenter, refC[0], refC[1]);

    gl.uniform4f(this._u.u_uBoxPx, ub.x, ub.y, ub.w, ub.h);
    gl.uniform2f(this._u.u_uGrid, ua.cols, ua.rows);
    gl.uniform4f(this._u.u_uMorph, this._uFrom, this._uTo, smoothstep(0, 1, this._uT), ovIdx);
    gl.uniform4f(this._u.u_uState, ovW, this._speechBrowW, blinkPos, this._uAlpha);
    gl.uniform1f(this._u.u_blink25Idx, this._upperIdx("blink_25"));

    gl.uniform4f(this._u.u_lBoxPx, lb.x, lb.y, lb.w, lb.h);
    gl.uniform2f(this._u.u_lGrid, la.cols, la.rows);
    gl.uniform4f(this._u.u_lRest, rA, rB, smoothstep(0, 1, rT), this._speechBlend);
    gl.uniform4f(this._u.u_lSpeakA, c0, c1, cT, this._visBlend);
    gl.uniform4f(this._u.u_lSpeakB, p0, p1, pT, this._lAlpha);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _render2DFallback() {
    const ctx = this._ctx2d;
    if (!ctx || !this._images.neutral) return;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const src = this._isVideoPlaying() ? this._videoEl : this._images.neutral;
    const sw = src.videoWidth || src.width || 768;
    const sh = src.videoHeight || src.height || 1024;
    const scale = Math.max(cw / sw, ch / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(src, (cw - dw) * 0.5, (ch - dh) * 0.15, dw, dh);
  }
}
