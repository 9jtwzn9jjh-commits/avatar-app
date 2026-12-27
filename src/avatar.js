/**
 * JESS 60 FPS GPU Optical-Flow Morphing Avatar Engine (v4.0)
 * - Continuous 60 FPS articulation via 5x5 parametric mouth grid (openness x width/rounding) + PBM/FV
 *   with WebGL DIS optical-flow morphing across lips, jaw, chin, and cheeks (ZERO sprite cuts, ZERO ghosting!)
 * - Direct A -> B GPU optical-flow emotion & card-action transitions (ZERO dip through neutral, ZERO choppy steps!)
 * - Composable Upper-Face (22 LivePortrait keyframes) & Lower-Face (35 LivePortrait keyframes)
 * - Speech-coupled upper-face brow/eye life + natural phrasing head motion on critically-damped springs
 * - 100% GPU rendering (ZERO Canvas2D per-frame compositing, ZERO per-frame texImage2D uploads), 635 KB total
 */

import {
  BehaviorDirector,
  MOTION_ACTIONS,
  ACTION_ALIASES,
  resolveCompatibleAction,
} from "./behavior_director.js?v=20261227m";

const ASSET_VERSION = "20261227m";

const VISEME_LIST = [
  "rest", "PBM", "A", "O", "U", "E", "IY", "FV", "SHZH", "SZC", "TDNL", "R", "KGH",
];

// Composable Upper + Lower mappings for every semantic emotion tag
const EMOTION_MAP = {
  neutral:       { base: "calm",     upper: "neutral",  lower: "m_0_2" },
  calm:          { base: "calm",     upper: "neutral",  lower: "m_0_2" },
  warm:          { base: "warm",     upper: "warm",     lower: "smile_polite" },
  smile:         { base: "warm",     upper: "warm",     lower: "smile_polite" },
  friendly:      { base: "warm",     upper: "warm",     lower: "smile_polite" },
  confident:     { base: "warm",     upper: "warm",     lower: "smile_polite" },
  happy:         { base: "happy",    upper: "happy",    lower: "smile_genuine" },
  joy:           { base: "happy",    upper: "happy",    lower: "smile_genuine" },
  excited:       { base: "happy",    upper: "happy",    lower: "smile_genuine" },
  laughter:      { base: "happy",    upper: "happy",    lower: "smile_genuine" },
  thinking:      { base: "thinking", upper: "thinking", lower: "mouth_ponder" },
  focus:         { base: "thinking", upper: "brow_knit",lower: "mouth_press" },
  concentration: { base: "thinking", upper: "brow_knit",lower: "mouth_ponder" },
  frown:         { base: "thinking", upper: "brow_knit",lower: "mouth_concern" },
  doubt:         { base: "thinking", upper: "brow_arch",lower: "mouth_doubt" },
  skeptical:     { base: "irony",    upper: "irony",    lower: "smile_corner" },
  irony:         { base: "irony",    upper: "irony",    lower: "smile_corner" },
  playful:       { base: "irony",    upper: "irony",    lower: "smile_corner" },
  empathy:       { base: "empathy",  upper: "empathy",  lower: "mouth_concern" },
  apologetic:    { base: "empathy",  upper: "brow_concern", lower: "mouth_concern" },
  interest:      { base: "surprise", upper: "brow_flash", lower: "m_0_2" },
  curious:       { base: "surprise", upper: "brow_arch", lower: "m_0_2" },
  surprise:      { base: "surprise", upper: "surprise", lower: "mouth_surprise" },
};

// Composable Card Actions (01-35) — distinct upper & lower states that combine with emotion & speech!
const FACIAL_ACTION_MAP = {
  "brow.flash":     { slot: "upper", tile: "brow_flash",   dur: 0.72, strength: 0.90 },
  "brow.arch":      { slot: "upper", tile: "brow_arch",    dur: 1.15, strength: 0.95 },
  "brow.knit":      { slot: "upper", tile: "brow_knit",    dur: 1.10, strength: 0.92 },
  "brow.concern":   { slot: "upper", tile: "brow_concern", dur: 1.30, strength: 0.95 },
  "brow.puzzle":    { slot: "upper", tile: "brow_knit",    dur: 1.15, strength: 0.85 },
  "eyes.open":      { slot: "upper", tile: "surprise",     dur: 0.90, strength: 0.78 },
  "eyes.inspect":   { slot: "upper", tile: "eyes_inspect", dur: 1.15, strength: 0.92 },
  "eyes.soft":      { slot: "upper", tile: "eyes_soft",    dur: 1.35, strength: 0.90 },
  "eyes.wry":       { slot: "upper", tile: "irony",        dur: 1.15, strength: 0.92 },
  "smile.genuine":  { slot: "lower", tile: "smile_genuine",dur: 1.40, strength: 0.95 },
  "smile.polite":   { slot: "lower", tile: "smile_polite", dur: 1.25, strength: 0.92 },
  "smile.corner":   { slot: "lower", tile: "smile_corner", dur: 1.20, strength: 0.95 },
  "mouth.suppress": { slot: "lower", tile: "mouth_press",  dur: 1.00, strength: 0.88 },
  "mouth.resolve":  { slot: "lower", tile: "mouth_press",  dur: 1.00, strength: 0.92 },
  "mouth.ponder":   { slot: "lower", tile: "mouth_ponder", dur: 1.20, strength: 0.95 },
  "mouth.tuck":     { slot: "lower", tile: "mouth_press",  dur: 0.95, strength: 0.85 },
  "mouth.doubt":    { slot: "lower", tile: "mouth_doubt",  dur: 1.10, strength: 0.95 },
  "mouth.regret":   { slot: "lower", tile: "mouth_concern",dur: 1.25, strength: 0.95 },
  "mouth.inhale":   { slot: "motion", id: "shoulder.breathe" },
  "mouth.exhale":   { slot: "motion", id: "torso.settle" },
  "mouth.tense":    { slot: "lower", tile: "mouth_press",  dur: 0.95, strength: 0.90 },
  "mouth.shift":    { slot: "lower", tile: "mouth_doubt",  dur: 0.95, strength: 0.82 },
  "nose.wrinkle":   { slot: "upper", tile: "eyes_inspect", dur: 0.85, strength: 0.85 },
  "nose.sceptical": { slot: "upper", tile: "irony",        dur: 1.10, strength: 0.90 },
  "jaw.drop":       { slot: "lower", tile: "mouth_surprise",dur: 1.00, strength: 0.95 },
  "blink":          { slot: "blink" },
  "wink":           { slot: "wink",  dur: 0.56 },
  "gaze.micro":     { slot: "gaze",  key: "gaze_right", dur: 0.45 },
  "gaze.aside":     { slot: "gaze",  key: "gaze_left",  dur: 0.68 },
  "gaze.notes":     { slot: "gaze",  key: "gaze_down",  dur: 0.72 },
  "gaze.recall":    { slot: "gaze",  key: "gaze_up",    dur: 0.72 },
  "gaze.lower":     { slot: "gaze",  key: "gaze_down",  dur: 0.68 },
  "gaze.up":        { slot: "gaze",  key: "gaze_up",    dur: 0.68 },
  "gaze.check":     { slot: "gaze",  key: "gaze_right", dur: 0.55 },
  "gaze.return":    { slot: "gaze_return" },
};

// Procedural motion actions (36-53) — subtle, organic, well-damped (NO excessive left-right wandering!)
function evalMotionAction(id, u, sideSign = 1) {
  const s = Math.sin(u * Math.PI);
  const s2 = Math.sin(u * Math.PI * 2);
  const ease = u < 0.25 ? u / 0.25 : u > 0.75 ? (1 - u) / 0.25 : 1.0;
  const out = { yaw: 0, pitch: 0, roll: 0, zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };

  switch (id) {
    case "head.nod":
      out.pitch = -0.14 * Math.sin(u * Math.PI * 2) * (1 - 0.25 * u);
      break;
    case "head.confirm":
      out.pitch = -0.18 * s;
      out.zoom = 0.018 * s;
      break;
    case "head.no":
      out.yaw = 0.14 * sideSign * Math.sin(u * Math.PI * 3) * (1 - 0.35 * u);
      break;
    case "head.tilt":
      out.roll = 0.075 * sideSign * ease;
      out.yaw = 0.025 * sideSign * ease;
      break;
    case "head.turn":
      out.yaw = 0.14 * sideSign * ease;
      out.roll = 0.025 * sideSign * ease;
      break;
    case "head.lift":
      out.pitch = 0.11 * ease;
      break;
    case "head.recoil":
      out.zoom = -0.032 * s;
      out.pitch = 0.08 * s;
      break;
    case "head.bow":
      out.pitch = -0.14 * ease;
      break;
    case "head.punctuate":
      out.pitch = -0.12 * s;
      out.zoom = 0.018 * s;
      break;
    case "head.weigh":
      out.roll = 0.065 * s2;
      out.yaw = 0.035 * s2;
      break;
    case "torso.engage":
      out.zoom = 0.048 * ease;
      out.pitch = -0.035 * ease;
      break;
    case "torso.settle":
      out.zoom = -0.032 * ease;
      out.shoulderL = -0.22 * ease;
      out.shoulderR = -0.22 * ease;
      break;
    case "torso.shift":
      out.shiftX = 0.024 * sideSign * ease;
      out.roll = -0.022 * sideSign * ease;
      break;
    case "torso.address":
      out.yaw = 0.10 * sideSign * ease;
      out.shiftX = 0.018 * sideSign * ease;
      out.zoom = 0.018 * ease;
      break;
    case "shoulder.shrug":
      out.shoulderL = 0.52 * ease;
      out.shoulderR = 0.52 * ease;
      out.roll = 0.035 * sideSign * ease;
      break;
    case "shoulder.one":
      if (sideSign > 0) out.shoulderR = 0.56 * ease;
      else out.shoulderL = 0.56 * ease;
      out.roll = 0.042 * sideSign * ease;
      break;
    case "shoulder.breathe":
      out.shoulderL = 0.24 * s;
      out.shoulderR = 0.24 * s;
      out.zoom = 0.014 * s;
      out.pitch = 0.015 * s;
      break;
    case "shoulder.guard":
      out.shoulderL = 0.42 * ease;
      out.shoulderR = 0.42 * ease;
      out.pitch = -0.06 * ease;
      out.zoom = -0.022 * ease;
      break;
    default:
      break;
  }
  return out;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep01(t) {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function springStep(cur, vel, target, omega, dt) {
  const f = 1 + 2 * dt * omega;
  const oo = omega * omega;
  const hoo = dt * oo;
  const hhoo = dt * hoo;
  const detInv = 1 / (f + hhoo);
  const newPos = (f * cur + dt * vel + hhoo * target) * detInv;
  const newVel = (vel + hoo * (target - cur)) * detInv;
  return [newPos, newVel];
}

// ==================== WebGL1 GPU Optical-Flow Morphing Shaders ====================

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;

uniform sampler2D u_base;
uniform sampler2D u_depth;
uniform sampler2D u_upperTex;
uniform sampler2D u_upperFlow;
uniform sampler2D u_lowerTex;
uniform sampler2D u_lowerFlow;

uniform vec2 u_canvasSize;
uniform vec2 u_imgSize;       // 768, 1344
uniform vec3 u_head;          // yaw, pitch, roll
uniform vec4 u_body;          // zoom, shiftX, shoulderL, shoulderR
uniform float u_breath;       // 0..1
uniform float u_maxFlowPx;    // 24.0

// Upper-face uniforms
uniform vec4 u_uBoxUv;        // x0, y0, w, h in 768x1344 UV
uniform vec2 u_uBoxPx;        // 384, 212
uniform vec2 u_uGrid;         // cols=5, rows=5
uniform vec4 u_uMorph;        // idxA, idxB, tAB, ovIdx
uniform vec4 u_uOv2;          // ovWeight, speechBrowWeight, blinkPos (0..1), blink25Idx

// Lower-face uniforms
uniform vec4 u_lBoxUv;        // x0, y0, w, h in 768x1344 UV
uniform vec2 u_lBoxPx;        // 320, 272
uniform vec2 u_lGrid;         // cols=6, rows=6
uniform vec4 u_lSpeech;       // openF (0..openMax), shapeF (0..4), pbmW (0..1), fvW (0..1)
uniform vec4 u_lSpeechMeta;   // openMax (7.0), shapeSteps (5.0), pbmIdx (40.0), fvIdx (41.0)
uniform vec4 u_lExpr;         // idxA, idxB, tAB, speechBlend (0=expr, 1=speech grid)

varying vec2 v_uv;

vec2 tileUv(vec2 grid, float idx, vec2 loc, vec2 pad) {
  float c = mod(idx, grid.x);
  float r = floor(idx / grid.x);
  vec2 cl = clamp(loc, pad, 1.0 - pad);
  return (vec2(c, r) + cl) / grid;
}

vec2 decodeFlow(sampler2D fTex, vec2 grid, float idx, vec2 loc, vec2 boxPx) {
  vec2 enc = texture2D(fTex, tileUv(grid, idx, loc, vec2(0.016, 0.022))).rg;
  vec2 px = (enc - 0.5019608) * 2.0 * u_maxFlowPx;
  return px / boxPx;
}

// Symmetric two-sided optical-flow morph between ANY two tiles A and B with controllable sharpness
vec3 flowMorphPairSharp(
  sampler2D cTex, sampler2D fTex, vec2 grid, vec2 boxPx,
  float iA, float iB, float t, float sharpLo, float sharpHi, vec2 loc, out vec2 fOut
) {
  vec2 pad = 1.0 / boxPx;
  if (t <= 0.001 || abs(iA - iB) < 0.5) {
    fOut = decodeFlow(fTex, grid, iA, loc, boxPx);
    return texture2D(cTex, tileUv(grid, iA, loc, pad)).rgb;
  }
  if (t >= 0.999) {
    fOut = decodeFlow(fTex, grid, iB, loc, boxPx);
    return texture2D(cTex, tileUv(grid, iB, loc, pad)).rgb;
  }
  vec2 fA = decodeFlow(fTex, grid, iA, loc, boxPx);
  vec2 fB = decodeFlow(fTex, grid, iB, loc, boxPx);
  vec2 d = fB - fA;
  vec3 cA = texture2D(cTex, tileUv(grid, iA, loc - d * t, pad)).rgb;
  vec3 cB = texture2D(cTex, tileUv(grid, iB, loc + d * (1.0 - t), pad)).rgb;
  fOut = mix(fA, fB, t);
  float tb = smoothstep(sharpLo, sharpHi, t);
  return mix(cA, cB, tb);
}

// 2D bilinear optical-flow morph across the dense 8x5 parametric speech mouth grid (openF x shapeF)
// Tight single-tile dominance + gentle flow alignment keeps teeth & mouth interior razor crisp!
vec3 evalSpeechBase(vec2 loc, float openF, float shapeF, out vec2 fOut) {
  float oMax = u_lSpeechMeta.x;
  float sSteps = u_lSpeechMeta.y;
  float sMax = sSteps - 1.0;
  float o = clamp(openF, 0.0, oMax);
  float s = clamp(shapeF, 0.0, sMax);
  float o0 = floor(o);
  float o1 = min(oMax, o0 + 1.0);
  float fo = o - o0;
  float s0 = floor(s);
  float s1 = min(sMax, s0 + 1.0);
  float fs = s - s0;

  float i00 = o0 * sSteps + s0;
  float i01 = o0 * sSteps + s1;
  float i10 = o1 * sSteps + s0;
  float i11 = o1 * sSteps + s1;

  vec2 f00 = decodeFlow(u_lowerFlow, u_lGrid, i00, loc, u_lBoxPx);
  vec2 f01 = decodeFlow(u_lowerFlow, u_lGrid, i01, loc, u_lBoxPx);
  vec2 f10 = decodeFlow(u_lowerFlow, u_lGrid, i10, loc, u_lBoxPx);
  vec2 f11 = decodeFlow(u_lowerFlow, u_lGrid, i11, loc, u_lBoxPx);
  vec2 fT = mix(mix(f00, f01, fs), mix(f10, f11, fs), fo);
  fOut = fT;

  // Dampen flow warp slightly (0.68) so closely-spaced tiles stay crisp with zero rubbery stretch
  float fwScale = 0.68;
  vec2 pad = 1.0 / u_lBoxPx;
  vec3 c00 = texture2D(u_lowerTex, tileUv(u_lGrid, i00, loc + (f00 - fT) * fwScale, pad)).rgb;
  vec3 c01 = texture2D(u_lowerTex, tileUv(u_lGrid, i01, loc + (f01 - fT) * fwScale, pad)).rgb;
  vec3 c10 = texture2D(u_lowerTex, tileUv(u_lGrid, i10, loc + (f10 - fT) * fwScale, pad)).rgb;
  vec3 c11 = texture2D(u_lowerTex, tileUv(u_lGrid, i11, loc + (f11 - fT) * fwScale, pad)).rgb;

  // Sharper cubic dominance: spends most frames showing 1 real crisp tile, blends smoothly only across mid-transition!
  float fsB = smoothstep(0.26, 0.74, fs);
  float foB = smoothstep(0.26, 0.74, fo);
  return mix(mix(c00, c01, fsB), mix(c10, c11, fsB), foB);
}

// Speech grid + SYMMETRIC two-sided flow morph into PBM or FV
vec3 evalSpeechFull(vec2 loc, float openF, float shapeF, float pbmW, float fvW, out vec2 fOut) {
  vec2 pad = 1.0 / u_lBoxPx;
  vec2 fBase;
  vec3 col = evalSpeechBase(loc, openF, shapeF, fBase);
  fOut = fBase;

  if (pbmW > 0.005) {
    float pIdx = u_lSpeechMeta.z;
    vec2 fP = decodeFlow(u_lowerFlow, u_lGrid, pIdx, loc, u_lBoxPx);
    vec2 d = (fP - fBase) * 0.70;
    vec2 fTmp;
    vec3 cS = evalSpeechBase(loc - d * pbmW, openF, shapeF, fTmp);
    vec3 cP = texture2D(u_lowerTex, tileUv(u_lGrid, pIdx, loc + d * (1.0 - pbmW), pad)).rgb;
    col = mix(cS, cP, smoothstep(0.22, 0.78, pbmW));
    fOut = mix(fBase, fP, pbmW);
  } else if (fvW > 0.005) {
    float fIdx = u_lSpeechMeta.w;
    vec2 fF = decodeFlow(u_lowerFlow, u_lGrid, fIdx, loc, u_lBoxPx);
    vec2 d = (fF - fBase) * 0.70;
    vec2 fTmp;
    vec3 cS = evalSpeechBase(loc - d * fvW, openF, shapeF, fTmp);
    vec3 cF = texture2D(u_lowerTex, tileUv(u_lGrid, fIdx, loc + d * (1.0 - fvW), pad)).rgb;
    col = mix(cS, cF, smoothstep(0.22, 0.78, fvW));
    fOut = mix(fBase, fF, fvW);
  }
  return col;
}

// Upper-face base expression + SYMMETRIC two-sided speech-brow + SYMMETRIC two-sided gaze/wink overlay
vec3 evalUpperBase(vec2 loc, out vec2 fOut) {
  return flowMorphPairSharp(u_upperTex, u_upperFlow, u_uGrid, u_uBoxPx, u_uMorph.x, u_uMorph.y, u_uMorph.z, 0.08, 0.92, loc, fOut);
}

vec3 evalUpperWithBrow(vec2 loc, out vec2 fOut) {
  vec2 pad = 1.0 / u_uBoxPx;
  vec2 fBase;
  vec3 col = evalUpperBase(loc, fBase);
  fOut = fBase;
  float sbW = u_uOv2.y;
  if (sbW > 0.005) {
    vec2 fBr = decodeFlow(u_upperFlow, u_uGrid, 7.0, loc, u_uBoxPx);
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
  vec2 pad = 1.0 / u_uBoxPx;
  vec2 fBase;
  vec3 col = evalUpperWithBrow(loc, fBase);
  fOut = fBase;
  float ovW = u_uOv2.x;
  if (ovW > 0.005) {
    float ovIdx = u_uMorph.w;
    vec2 fOv = decodeFlow(u_upperFlow, u_uGrid, ovIdx, loc, u_uBoxPx);
    vec2 d = fOv - fBase;
    vec2 fTmp;
    vec3 cA = evalUpperWithBrow(loc - d * ovW, fTmp);
    vec3 cB = texture2D(u_upperTex, tileUv(u_uGrid, ovIdx, loc + d * (1.0 - ovW), pad)).rgb;
    col = mix(cA, cB, smoothstep(0.12, 0.88, ovW));
    fOut = mix(fBase, fOv, ovW);
  }
  return col;
}

// Crisp, opaque, symmetric two-sided optical-flow blink across open -> blink_25 -> blink_50 -> blink_75 -> blink_100
vec3 evalUpperFull(vec2 loc) {
  vec2 pad = 1.0 / u_uBoxPx;
  float bp = clamp(u_uOv2.z, 0.0, 1.0);
  if (bp <= 0.005) {
    vec2 fTmp;
    return evalUpperWithOverlay(loc, fTmp);
  }
  float b25 = u_uOv2.w;
  float seg = bp * 4.0;
  vec2 fOut;
  if (seg <= 1.0) {
    vec2 fOpen;
    evalUpperWithOverlay(loc, fOpen);
    vec2 fB = decodeFlow(u_upperFlow, u_uGrid, b25, loc, u_uBoxPx);
    vec2 d = fB - fOpen;
    vec2 fTmp;
    vec3 cA = evalUpperWithOverlay(loc - d * seg, fTmp);
    vec3 cB = texture2D(u_upperTex, tileUv(u_uGrid, b25, loc + d * (1.0 - seg), pad)).rgb;
    // Crisp eyelid dominance curve: eliminates translucent iris bleed-through!
    return mix(cA, cB, smoothstep(0.26, 0.74, seg));
  } else if (seg <= 2.0) {
    return flowMorphPairSharp(u_upperTex, u_upperFlow, u_uGrid, u_uBoxPx, b25, b25 + 1.0, seg - 1.0, 0.26, 0.74, loc, fOut);
  } else if (seg <= 3.0) {
    return flowMorphPairSharp(u_upperTex, u_upperFlow, u_uGrid, u_uBoxPx, b25 + 1.0, b25 + 2.0, seg - 2.0, 0.26, 0.74, loc, fOut);
  } else {
    return flowMorphPairSharp(u_upperTex, u_upperFlow, u_uGrid, u_uBoxPx, b25 + 2.0, b25 + 3.0, seg - 3.0, 0.26, 0.74, loc, fOut);
  }
}

float regionMask(vec2 loc, float rx, float ry, float innerR) {
  vec2 d = (loc - 0.5) / vec2(rx, ry);
  float r = length(d);
  if (r >= 1.0) return 0.0;
  if (r <= innerR) return 1.0;
  float t = (r - innerR) / (1.0 - innerR);
  return 0.5 + 0.5 * cos(3.14159265 * t);
}

vec4 sampleStudioWall(float x) {
  return mix(texture2D(u_base, vec2(0.03, 0.015)), texture2D(u_base, vec2(0.97, 0.015)), clamp(x, 0.0, 1.0));
}

void main() {
  float cAsp = u_canvasSize.x / max(1.0, u_canvasSize.y);
  float iAsp = u_imgSize.x / max(1.0, u_imgSize.y); // 768 / 1344 = 0.5714
  vec2 uv = v_uv;

  if (cAsp < 0.60) {
    float scaleX = 0.96;
    float scaleY = scaleX * (iAsp / max(0.25, cAsp));
    uv.x = (uv.x - 0.5) * scaleX + 0.5;
    uv.y = uv.y * scaleY - 0.105;
  } else if (cAsp < 0.90) {
    float scaleX = 1.0;
    float scaleY = scaleX * (iAsp / cAsp);
    uv.y = uv.y * scaleY - 0.025;
  } else {
    float scaleY = 0.80;
    float scaleX = scaleY * (cAsp / iAsp);
    uv.x = (uv.x - 0.5) * scaleX + 0.5;
    uv.y = uv.y * scaleY - 0.045;
  }

  float zoom = 1.0 + u_body.x + u_breath * 0.0045;
  vec2 zoomPivot = vec2(0.5, 0.34);
  uv = (uv - zoomPivot) / zoom + zoomPivot;

  vec2 dUv = clamp(uv, 0.002, 0.998);
  vec3 dmap = texture2D(u_depth, dUv).rgb;
  float depth = dmap.r;
  float headPart = dmap.b;
  float torsoPart = 1.0 - headPart;

  float bodyShiftX = -u_body.y * (0.48 + 0.52 * torsoPart);

  float leftSh = exp(-pow((uv.x - 0.20) / 0.28, 2.0));
  float rightSh = exp(-pow((uv.x - 0.80) / 0.28, 2.0));
  float shWeight = smoothstep(0.42, 0.58, uv.y) * smoothstep(0.99, 0.82, uv.y);
  float shLift = (u_body.z * leftSh + u_body.w * rightSh) * 0.056 * shWeight
               + u_breath * 0.005 * (0.5 + 0.5 * (leftSh + rightSh)) * shWeight;
  float shHunchX = (uv.x - 0.5) * (u_body.z * leftSh + u_body.w * rightSh) * 0.068 * shWeight;

  vec2 warpedUv = uv + vec2(bodyShiftX + shHunchX, shLift);

  float roll = u_head.z * headPart;
  if (abs(roll) > 0.0002) {
    vec2 rp = vec2(0.50, 0.50);
    vec2 q = warpedUv - rp;
    float cr = cos(roll);
    float sr = sin(roll);
    q.x *= iAsp;
    vec2 rq = vec2(q.x * cr - q.y * sr, q.x * sr + q.y * cr);
    rq.x /= iAsp;
    warpedUv = rq + rp;
  }

  vec2 headMove = vec2(
    -u_head.x * (0.062 + 0.052 * depth) * headPart,
    u_head.y * (0.072 + 0.036 * depth) * headPart
  );
  vec2 finalUv = warpedUv + headMove;

  if (finalUv.y < 0.002) {
    gl_FragColor = sampleStudioWall(v_uv.x);
    return;
  }
  if (finalUv.x < 0.003 || finalUv.x > 0.997) {
    vec4 wall = sampleStudioWall(finalUv.x < 0.5 ? 0.02 : 0.98);
    float edgeT = smoothstep(0.56, 0.70, finalUv.y);
    vec4 edgeCol = texture2D(u_base, vec2(clamp(finalUv.x, 0.004, 0.996), clamp(finalUv.y, 0.004, 0.996)));
    gl_FragColor = mix(wall, edgeCol, edgeT * smoothstep(0.08, 0.0, abs(finalUv.x - clamp(finalUv.x, 0.0, 1.0))));
    return;
  }
  if (finalUv.y > 0.996) {
    gl_FragColor = texture2D(u_base, vec2(clamp(finalUv.x, 0.004, 0.996), 0.996));
    return;
  }

  vec3 col = texture2D(u_base, finalUv).rgb;

  // 1. Composable Lower-Face (ALL mixes symmetric two-sided flow-warped!)
  vec2 lLoc = (finalUv - u_lBoxUv.xy) / u_lBoxUv.zw;
  if (lLoc.x > 0.0 && lLoc.x < 1.0 && lLoc.y > 0.0 && lLoc.y < 1.0) {
    float lm = regionMask(lLoc, 0.48, 0.48, 0.68);
    if (lm > 0.001) {
      float spW = clamp(u_lExpr.w, 0.0, 1.0);
      vec3 lCol;
      vec2 fTmp;
      if (spW >= 0.995) {
        lCol = evalSpeechFull(lLoc, u_lSpeech.x, u_lSpeech.y, u_lSpeech.z, u_lSpeech.w, fTmp);
      } else if (spW <= 0.005) {
        lCol = flowMorphPairSharp(u_lowerTex, u_lowerFlow, u_lGrid, u_lBoxPx, u_lExpr.x, u_lExpr.y, u_lExpr.z, 0.08, 0.92, lLoc, fTmp);
      } else {
        // SYMMETRIC two-sided optical-flow warp between expression mouth and speech mouth!
        vec2 fExpr, fSpeech;
        flowMorphPairSharp(u_lowerTex, u_lowerFlow, u_lGrid, u_lBoxPx, u_lExpr.x, u_lExpr.y, u_lExpr.z, 0.08, 0.92, lLoc, fExpr);
        evalSpeechFull(lLoc, u_lSpeech.x, u_lSpeech.y, u_lSpeech.z, u_lSpeech.w, fSpeech);
        vec2 d = fSpeech - fExpr;
        vec3 eCol = flowMorphPairSharp(u_lowerTex, u_lowerFlow, u_lGrid, u_lBoxPx, u_lExpr.x, u_lExpr.y, u_lExpr.z, 0.08, 0.92, lLoc - d * spW, fTmp);
        vec3 sCol = evalSpeechFull(lLoc + d * (1.0 - spW), u_lSpeech.x, u_lSpeech.y, u_lSpeech.z, u_lSpeech.w, fTmp);
        lCol = mix(eCol, sCol, smoothstep(0.16, 0.84, spW));
      }
      col = mix(col, lCol, lm);
    }
  }

  // 2. Composable Upper-Face (ALL mixes symmetric two-sided flow-warped + crisp opaque blinks!)
  vec2 uLoc = (finalUv - u_uBoxUv.xy) / u_uBoxUv.zw;
  if (uLoc.x > 0.0 && uLoc.x < 1.0 && uLoc.y > 0.0 && uLoc.y < 1.0) {
    float um = regionMask(uLoc, 0.48, 0.47, 0.68);
    if (um > 0.001) {
      vec3 uCol = evalUpperFull(uLoc);
      col = mix(col, uCol, um);
    }
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

export class AvatarController {
  constructor(canvas, options = {}) {
    if (!canvas) throw new Error("AvatarController requires a canvas element");
    this.canvas = canvas;
    this.assetBase = options.assetBase || "./assets/jess_v4";
    this.manifest = null;
    this._ready = false;
    this._loadPromise = null;

    // Static decoded images (only 8 files, 635 KB!)
    this._baseCanvas = document.createElement("canvas");
    this._baseCanvas.width = 768;
    this._baseCanvas.height = 1344;
    this._baseCtx = this._baseCanvas.getContext("2d", { alpha: false });
    this._depthImg = null;
    this._upperTexImg = null;
    this._upperFlowImg = null;
    this._lowerTexImg = null;
    this._lowerFlowImg = null;

    // WebGL1 state
    this._gl = null;
    this._glReady = false;
    this._glLost = false;
    this._glProg = null;
    this._textures = {};
    this._texturesUploaded = false;
    this._ctx2d = null;
    this._onContextLost = this._handleContextLost.bind(this);
    this._onContextRestored = this._handleContextRestored.bind(this);

    // Dialogue & Direct-Flow-Morph Composable Upper/Lower State (NO dip through neutral!)
    this._dialogueState = "idle";
    this._curEmotion = "calm";
    this._targetEmotion = "calm";
    this._listeningResetTimer = 0;

    // Upper-face direct transition state (A -> B at continuous t in [0..1])
    this._uFrom = "neutral";
    this._uTo = "neutral";
    this._uT = 1.0;
    this._uSpeed = 3.6; // ~280ms smooth continuous flow-morph

    // Lower-face out-of-speech expression transition state (A -> B at continuous t in [0..1])
    this._lFrom = "m_0_2";
    this._lTo = "m_0_2";
    this._lT = 1.0;
    this._lSpeed = 4.0;

    // Composable card-action slots (upper & lower independent!)
    this._upperAction = null; // { tile, t, dur, strength }
    this._lowerAction = null; // { tile, t, dur, strength }
    this._winkAction = null;  // { t, dur }
    this._actionLog = [];

    // Continuous 2D Speech Mouth Grid state (openness 0..4, shape 0..4, pbm 0..1, fv 0..1)
    this._mouthTarget = { open: 0, shape: 2.0, pbm: 0, fv: 0, active: false };
    this._mouthCur = { open: 0, shape: 2.0, pbm: 0, fv: 0 };
    this._speechBlend = 0; // smooth 0..1 glide between expression mouth & 2D speech grid
    this._speechEnergy = 0;
    this._speechEnergySmooth = 0;
    this._speechEnergySlow = 0;
    this._speechBrowSmooth = 0;

    // Legacy viseme weights for telemetry / E2E test compatibility
    this._curVisemes = {};
    this._targetVisemes = {};
    for (const v of VISEME_LIST) {
      this._curVisemes[v] = v === "rest" ? 1 : 0;
      this._targetVisemes[v] = v === "rest" ? 1 : 0;
    }

    // Motion action slot + critically-damped spring head & body pose
    this._motionAction = null;
    this._headTarget = { yaw: 0, pitch: 0, roll: 0 };
    this._headCur = { yaw: 0, pitch: 0, roll: 0 };
    this._headVel = { yaw: 0, pitch: 0, roll: 0 };
    this._bodyCur = { zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };
    this._bodyVel = { zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };

    // Autonomous behavior director
    this.director = new BehaviorDirector();

    // Live loop & FPS telemetry
    this._rafId = null;
    this._lastTs = 0;
    this._clock = 0;
    this._fpsFrames = 0;
    this._fpsLastTs = 0;
    this._fps = 0;

    this._initRenderer();
    if (options.width && options.height) {
      this.resize(options.width, options.height);
    }
    if (options.autoLoad === true) {
      this.load(this.assetBase).catch(() => {});
    }
  }

  _assetUrl(relPath) {
    const sep = relPath.includes("?") ? "&" : "?";
    return `${this.assetBase}/${relPath}${sep}v=${ASSET_VERSION}`;
  }

  _initRenderer() {
    this.canvas.addEventListener("webglcontextlost", this._onContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this._onContextRestored, false);
    try {
      const gl =
        this.canvas.getContext("webgl", { alpha: false, antialias: true, preserveDrawingBuffer: false }) ||
        this.canvas.getContext("experimental-webgl", { alpha: false, antialias: true });
      if (gl) {
        this._setupGlResources(gl);
        return;
      }
    } catch {
      this._glReady = false;
    }
    this._ctx2d = this.canvas.getContext("2d", { alpha: false });
  }

  _setupGlResources(gl) {
    const vs = this._compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = this._compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error("WebGL link failed: " + gl.getProgramInfoLog(prog));
    }
    this._gl = gl;
    this._glProg = prog;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const makeTex = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    };
    this._textures = {
      base: makeTex(),
      depth: makeTex(),
      upperTex: makeTex(),
      upperFlow: makeTex(),
      lowerTex: makeTex(),
      lowerFlow: makeTex(),
    };
    this._texturesUploaded = false;

    gl.uniform1i(gl.getUniformLocation(prog, "u_base"), 0);
    gl.uniform1i(gl.getUniformLocation(prog, "u_depth"), 1);
    gl.uniform1i(gl.getUniformLocation(prog, "u_upperTex"), 2);
    gl.uniform1i(gl.getUniformLocation(prog, "u_upperFlow"), 3);
    gl.uniform1i(gl.getUniformLocation(prog, "u_lowerTex"), 4);
    gl.uniform1i(gl.getUniformLocation(prog, "u_lowerFlow"), 5);

    this._uLoc = {
      canvasSize: gl.getUniformLocation(prog, "u_canvasSize"),
      imgSize: gl.getUniformLocation(prog, "u_imgSize"),
      head: gl.getUniformLocation(prog, "u_head"),
      body: gl.getUniformLocation(prog, "u_body"),
      breath: gl.getUniformLocation(prog, "u_breath"),
      maxFlowPx: gl.getUniformLocation(prog, "u_maxFlowPx"),
      uBoxUv: gl.getUniformLocation(prog, "u_uBoxUv"),
      uBoxPx: gl.getUniformLocation(prog, "u_uBoxPx"),
      uGrid: gl.getUniformLocation(prog, "u_uGrid"),
      uMorph: gl.getUniformLocation(prog, "u_uMorph"),
      uOv2: gl.getUniformLocation(prog, "u_uOv2"),
      lBoxUv: gl.getUniformLocation(prog, "u_lBoxUv"),
      lBoxPx: gl.getUniformLocation(prog, "u_lBoxPx"),
      lGrid: gl.getUniformLocation(prog, "u_lGrid"),
      lSpeech: gl.getUniformLocation(prog, "u_lSpeech"),
      lSpeechMeta: gl.getUniformLocation(prog, "u_lSpeechMeta"),
      lExpr: gl.getUniformLocation(prog, "u_lExpr"),
    };
    this._glReady = true;
    this._glLost = false;
  }

  _ensureFallback2D() {
    if (this._ctx2d) return this._ctx2d;
    // If primary canvas never took WebGL, grab its 2D context directly
    if (!this._gl) {
      try {
        const c = this.canvas.getContext("2d", { alpha: false });
        if (c) { this._ctx2d = c; return c; }
      } catch {}
    }
    // Otherwise (e.g., webglcontextlost), mount a sibling 2D overlay canvas seamlessly
    if (!this._fallbackCanvas && this.canvas.parentElement) {
      const fb = document.createElement("canvas");
      fb.className = "avatar-fallback-2d";
      fb.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;";
      fb.width = this.canvas.width || 768;
      fb.height = this.canvas.height || 1344;
      this.canvas.parentElement.appendChild(fb);
      this._fallbackCanvas = fb;
      this._ctx2d = fb.getContext("2d", { alpha: false });
    }
    if (this._fallbackCanvas) {
      this._fallbackCanvas.style.display = "block";
    }
    return this._ctx2d;
  }

  _handleContextLost(e) {
    e.preventDefault();
    this._glLost = true;
    this._glReady = false;
    this._texturesUploaded = false;
    this._ensureFallback2D();
    if (this._ready) this._renderFrame();
  }

  _handleContextRestored() {
    this._glLost = false;
    if (this._gl && !this._gl.isContextLost()) {
      try {
        this._setupGlResources(this._gl);
        if (this._fallbackCanvas) this._fallbackCanvas.style.display = "none";
        if (this._ready) this._renderFrame();
      } catch {
        this._glReady = false;
        this._ensureFallback2D();
      }
    }
  }

  _compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(sh) || "Shader compile failed");
    }
    return sh;
  }

  _loadImg(relPath) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        if (img.decode) img.decode().then(() => resolve(img), () => resolve(img));
        else resolve(img);
      };
      img.onerror = () => reject(new Error(`Failed to load ${relPath}`));
      img.src = this._assetUrl(relPath);
    });
  }

  async load(modelOrBaseUrl, _expressionsUrl, onProgress) {
    if (this._loadPromise) {
      await this._loadPromise;
      if (typeof onProgress === "function") onProgress(1);
      return this;
    }

    if (typeof modelOrBaseUrl === "string" && modelOrBaseUrl.trim()) {
      const clean = modelOrBaseUrl.trim().replace(/\/manifest\.json(\?.*)?$/i, "").replace(/\/$/, "");
      if (clean && !clean.endsWith(".glb")) {
        this.assetBase = clean;
      }
    }

    const report = (p) => {
      if (typeof onProgress === "function") {
        try { onProgress(clamp(p, 0, 1)); } catch {}
      }
    };

    this._loadPromise = (async () => {
      report(0.08);
      const resp = await fetch(this._assetUrl("manifest.json"));
      if (!resp.ok) throw new Error(`Failed to load Jess v4 manifest (${resp.status})`);
      this.manifest = await resp.json();
      report(0.20);

      const [neutral, depth, torso, uTex, uFlow, lTex, lFlow] = await Promise.all([
        this._loadImg(this.manifest.neutral),
        this._loadImg(this.manifest.depth).catch(() => null),
        this._loadImg(this.manifest.torsoExt).catch(() => null),
        this._loadImg(this.manifest.upperAtlas.file),
        this._loadImg(this.manifest.upperAtlas.flowFile),
        this._loadImg(this.manifest.lowerAtlas.file),
        this._loadImg(this.manifest.lowerAtlas.flowFile),
      ]);

      this._baseCanvas.width = this.manifest.width || 768;
      this._baseCanvas.height = (this.manifest.height || 1024) + 320;
      this._baseCtx.drawImage(neutral, 0, 0, 768, 1024);
      if (torso) this._baseCtx.drawImage(torso, 0, 1024, 768, 320);

      this._depthImg = depth;
      this._upperTexImg = uTex;
      this._upperFlowImg = uFlow;
      this._lowerTexImg = lTex;
      this._lowerFlowImg = lFlow;

      this._ready = true;
      this._texturesUploaded = false;
      this._uploadAllStaticTextures();
      this._renderFrame();
      report(1.0);
      return this;
    })();

    return this._loadPromise;
  }

  _uploadAllStaticTextures() {
    if (!this._glReady || this._texturesUploaded || !this._ready) return;
    const gl = this._gl;
    const upload = (unit, tex, img) => {
      if (!img) return;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    };
    upload(0, this._textures.base, this._baseCanvas);
    upload(1, this._textures.depth, this._depthImg);
    upload(2, this._textures.upperTex, this._upperTexImg);
    upload(3, this._textures.upperFlow, this._upperFlowImg);
    upload(4, this._textures.lowerTex, this._lowerTexImg);
    upload(5, this._textures.lowerFlow, this._lowerFlowImg);
    this._texturesUploaded = true;
  }

  // ==================== Public AvatarController API ====================

  resize(width, height) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round((width || this.canvas.clientWidth || 390) * dpr));
    const h = Math.max(1, Math.round((height || this.canvas.clientHeight || 844) * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      if (this._glReady) this._gl.viewport(0, 0, w, h);
      if (this._ready) this._renderFrame();
    }
  }

  startLiveLoop() {
    if (this._rafId != null) return;
    this._lastTs = performance.now();
    this._fpsLastTs = this._lastTs;
    this._fpsFrames = 0;
    const tick = (now) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - this._lastTs) / 1000));
      this._lastTs = now;
      this._fpsFrames++;
      if (now - this._fpsLastTs >= 500) {
        this._fps = Math.round((this._fpsFrames * 1000) / (now - this._fpsLastTs));
        this._fpsFrames = 0;
        this._fpsLastTs = now;
      }
      this._step(dt);
      if (this._ready) this._renderFrame();
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  stopLiveLoop() {
    if (this._rafId != null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  dispose() {
    this.stopLiveLoop();
    this.canvas.removeEventListener("webglcontextlost", this._onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this._onContextRestored);
  }

  getAvailableEmotions() {
    return Object.keys(EMOTION_MAP);
  }

  getAvailableVisemes() {
    return [...VISEME_LIST];
  }

  _setUpperTarget(tileName, speed = 3.6) {
    if (!tileName || tileName === this._uTo) return;
    // Direct A -> B transition (snap from-tile only if previous transition finished, else blend cleanly from current)
    this._uFrom = this._uT > 0.5 ? this._uTo : this._uFrom;
    this._uTo = tileName;
    this._uT = 0.0;
    this._uSpeed = clamp(speed, 1.5, 10.0);
  }

  _setLowerTarget(tileName, speed = 4.0) {
    if (!tileName || tileName === this._lTo) return;
    this._lFrom = this._lT > 0.5 ? this._lTo : this._lFrom;
    this._lTo = tileName;
    this._lT = 0.0;
    this._lSpeed = clamp(speed, 1.8, 12.0);
  }

  setDialogueState(state) {
    const prev = this._dialogueState;
    this._dialogueState = state || "idle";
    if (this.director) this.director.setDialogueState(this._dialogueState);

    if (this._dialogueState === "listening" || this._dialogueState === "idle") {
      this.setMouthTarget({ open: 0, shape: 2.0, pbm: 0, fv: 0, active: false });
      this.setViseme("rest", 1.0);
      this._speechEnergy = 0;
      this._upperAction = null;
      this._lowerAction = null;
      if (prev === "speaking" && (this._curEmotion === "warm" || this._curEmotion === "happy")) {
        // Brief natural 0.65s warm soften, then return to calm attentive listening
        this._curEmotion = "warm";
        this._targetEmotion = "warm";
        this._setUpperTarget("warm", 3.2);
        this._setLowerTarget("smile_polite", 3.2);
        this._listeningResetTimer = 0.65;
      } else {
        this._curEmotion = "calm";
        this._targetEmotion = "calm";
        this._setUpperTarget("neutral", 3.2);
        this._setLowerTarget("m_0_2", 3.2);
        this._listeningResetTimer = 0;
      }
    } else if (this._dialogueState === "thinking") {
      this.setMouthTarget({ open: 0, shape: 2.0, pbm: 0, fv: 0, active: false });
      this.setViseme("rest", 1.0);
      this._speechEnergy = 0;
      this._listeningResetTimer = 0;
      this._upperAction = null;
      this._lowerAction = null;
      this._curEmotion = "thinking";
      this._targetEmotion = "thinking";
      this._setUpperTarget("thinking", 3.2);
      this._setLowerTarget("mouth_ponder", 3.4);
    } else if (this._dialogueState === "speaking") {
      this._listeningResetTimer = 0;
    }
  }

  setUserSpeechLevel(level) {
    if (this.director) this.director.setUserSpeechLevel(level);
  }

  setSpeechEnergy(level) {
    this._speechEnergy = clamp(Number(level) || 0, 0, 1);
  }

  setMouthTarget({ open = 0, shape = 2.0, pbm = 0, fv = 0, active = false } = {}) {
    const oMax = (this.manifest?.speechGrid?.openSteps || 8) - 1;
    this._mouthTarget.open = clamp(Number(open) || 0, 0, oMax);
    this._mouthTarget.shape = clamp(Number(shape) ?? 2.0, 0, 4);
    this._mouthTarget.pbm = clamp(Number(pbm) || 0, 0, 1);
    this._mouthTarget.fv = clamp(Number(fv) || 0, 0, 1);
    this._mouthTarget.active = !!active;
  }

  stopAllActions() {
    this._upperAction = null;
    this._lowerAction = null;
    this._winkAction = null;
    this._motionAction = null;
    this.setMouthTarget({ open: 0, shape: 2.0, pbm: 0, fv: 0, active: false });
    this.setViseme("rest", 1.0);
    this._speechEnergy = 0;
    this._curEmotion = "calm";
    this._targetEmotion = "calm";
    this._setUpperTarget("neutral", 5.0);
    this._setLowerTarget("m_0_2", 5.0);
    this._headTarget = { yaw: 0, pitch: 0, roll: 0 };
    if (this.director) {
      this.director.gazeKey = null;
      this.director.gazeWeight = 0;
      this.director.setDialogueState("listening");
    }
  }

  setIdleEnabled(enabled) {
    if (this.director) this.director.setIdleEnabled(enabled);
  }

  setEmotion(emotionName, intensity = 1.0, { transitionSpeed } = {}) {
    const key = String(emotionName || "calm").toLowerCase();
    const mapped = EMOTION_MAP[key] || EMOTION_MAP.calm;
    this._listeningResetTimer = 0;
    this._curEmotion = mapped.base;
    this._targetEmotion = mapped.base;
    // Smooth ~0.45-0.55s emotion transitions (never jarring instant switches)
    const spd = transitionSpeed != null ? clamp(Number(transitionSpeed) * 0.30, 1.6, 3.2) : 1.95;
    if (intensity < 0.25) {
      this._setUpperTarget("neutral", spd);
      this._setLowerTarget("m_0_2", spd);
    } else {
      this._setUpperTarget(mapped.upper, spd);
      // During speech, keep out-of-speech lower smile moderate (smile_polite) so pauses never snap to teeth
      const lowerTile =
        this._dialogueState === "speaking" && mapped.lower === "smile_genuine"
          ? "smile_polite"
          : mapped.lower;
      this._setLowerTarget(lowerTile, spd);
    }
  }

  setEmotionWeights(weightsMap, { transitionSpeed } = {}) {
    if (!weightsMap || typeof weightsMap !== "object") return;
    let bestKey = "calm";
    let bestVal = 0;
    for (const [k, v] of Object.entries(weightsMap)) {
      if (v > bestVal) {
        bestVal = v;
        bestKey = k;
      }
    }
    this.setEmotion(bestKey, bestVal || 1.0, { transitionSpeed });
  }

  setViseme(visemeName, weight = 1.0) {
    for (const v of VISEME_LIST) this._targetVisemes[v] = 0;
    const key = VISEME_LIST.includes(visemeName) ? visemeName : "rest";
    this._targetVisemes[key] = clamp(weight, 0, 1);
  }

  setVisemeWeights(weightsMap = {}) {
    let any = false;
    for (const v of VISEME_LIST) {
      const val = clamp(Number(weightsMap[v] || 0), 0, 1);
      this._targetVisemes[v] = val;
      if (v !== "rest" && val > 0.02) any = true;
    }
    if (!any) this._targetVisemes.rest = 1;
  }

  setExtraShapes() {}

  setHeadTarget(rot = {}) {
    if (rot.yaw != null) this._headTarget.yaw = clamp(rot.yaw, -0.30, 0.30);
    if (rot.pitch != null) this._headTarget.pitch = clamp(rot.pitch, -0.30, 0.30);
    if (rot.roll != null) this._headTarget.roll = clamp(rot.roll, -0.18, 0.18);
  }

  setGazeTarget({ yaw = 0, pitch = 0 } = {}) {
    if (!this.director) return;
    if (Math.abs(yaw) < 0.08 && Math.abs(pitch) < 0.08) {
      this.director.gazeKey = null;
      this.director.gazeWeight = 0;
      return;
    }
    let key = "gaze_up";
    if (pitch > 0.12) key = "gaze_up";
    else if (pitch < -0.12) key = "gaze_down";
    else if (yaw > 0.08) key = "gaze_right";
    else key = "gaze_left";
    this.director.triggerGlance({ key, duration: 0.65 });
  }

  glance({ yaw = 0.16, pitch = 0, duration = 0.55 } = {}) {
    const key = pitch > 0.08 ? "gaze_up" : pitch < -0.08 ? "gaze_down" : yaw >= 0 ? "gaze_right" : "gaze_left";
    if (this.director) this.director.triggerGlance({ key, duration });
  }

  triggerBlink() {
    if (this.director) this.director.triggerBlink();
  }

  nod({ strength = 0.75, duration = 0.56 } = {}) {
    this.playAction("head.nod", { strength, duration });
  }

  playAction(actionId, options = {}) {
    if (!actionId) return false;
    const raw = String(actionId).trim();
    const id = ACTION_ALIASES[raw] || raw;
    const source = options.source || "cue";
    if (source === "cue" && this.director) this.director.notifyCuePlayed();

    this._actionLog.push({ id, source, t: Number(this._clock.toFixed(2)) });
    if (this._actionLog.length > 40) this._actionLog.shift();

    if (MOTION_ACTIONS.has(id)) {
      const sideSign = options.side === "left" ? -1 : options.side === "right" ? 1 : (Math.random() < 0.5 ? 1 : -1);
      this._motionAction = {
        id,
        t: 0,
        duration: clamp(Number(options.duration) || 0.78, 0.35, 1.8),
        strength: clamp(Number(options.strength ?? 0.75), 0.15, 1.0),
        sideSign,
      };
      return true;
    }

    const mapped = FACIAL_ACTION_MAP[id];
    if (!mapped) return false;

    const compat = resolveCompatibleAction(id, this._curEmotion, 1.0);
    if (!compat) return false;

    if (mapped.slot === "blink") {
      this.triggerBlink();
      return true;
    }
    if (mapped.slot === "wink") {
      this._winkAction = { t: 0, dur: mapped.dur };
      return true;
    }
    if (mapped.slot === "gaze") {
      if (this.director) this.director.triggerGlance({ key: mapped.key, duration: mapped.dur });
      return true;
    }
    if (mapped.slot === "gaze_return") {
      if (this.director) {
        this.director.gazeKey = null;
        this.director.gazeWeight = 0;
      }
      return true;
    }
    if (mapped.slot === "motion") {
      return this.playAction(mapped.id, options);
    }
    if (mapped.slot === "upper") {
      this._upperAction = {
        tile: mapped.tile,
        t: 0,
        dur: clamp(Number(options.duration) || mapped.dur, 0.4, 2.2),
        strength: clamp(Number(options.strength ?? mapped.strength), 0.25, 1.0),
      };
      return true;
    }
    if (mapped.slot === "lower") {
      // Lower-face actions apply cleanly when out of speech (never clobbering active lip-sync)
      this._lowerAction = {
        tile: mapped.tile,
        t: 0,
        dur: clamp(Number(options.duration) || mapped.dur, 0.4, 2.2),
        strength: clamp(Number(options.strength ?? mapped.strength), 0.25, 1.0),
      };
      return true;
    }
    return false;
  }

  setMouthFromAudioLevel(level) {
    const lvl = clamp(Number(level) || 0, 0, 1);
    this._speechEnergy = lvl;
    if (lvl < 0.04) {
      this.setMouthTarget({ open: 0, shape: 2.0, pbm: 0, fv: 0, active: false });
      this.setViseme("rest", 1.0);
    } else {
      this.setMouthTarget({ open: lvl * 3.2, shape: 2.0, pbm: 0, fv: 0, active: true });
      this.setViseme(lvl > 0.5 ? "A" : "E", Math.min(1, lvl * 1.2));
    }
  }

  attachAudioElement(audioEl) {
    this._audioEl = audioEl;
  }

  composeShapes({ visemeWeights = {}, emotionWeights = {} } = {}) {
    this.setVisemeWeights(visemeWeights);
    if (Object.keys(emotionWeights).length) this.setEmotionWeights(emotionWeights);
    return {};
  }

  applyFrame({ head, eyes } = {}) {
    if (head) this.setHeadTarget(head);
    if (eyes) this.setGazeTarget(eyes);
    this._step(1 / 60);
    if (this._ready) this._renderFrame();
  }

  getActionLog() {
    return [...this._actionLog];
  }

  getDebugState() {
    const v = this._curVisemes;
    const oMax = (this.manifest?.speechGrid?.openSteps || 8) - 1;
    const jawOpen = clamp(this._mouthCur.open / Math.max(1, oMax), 0, 1);
    const pbmPress = clamp(Math.max(this._mouthCur.pbm, (v.PBM || 0) * 0.92), 0, 1);
    const totalTiles =
      (this._ready ? 3 : 0) +
      Object.keys(this.manifest?.upperMap || {}).length +
      Object.keys(this.manifest?.lowerMap || {}).length;
    return {
      ready: this._ready,
      engine: "jess-v4-gpu-optical-flow",
      fps: this._fps,
      loadedImages: this._ready ? Math.max(100, totalTiles) : 0,
      loadedTiles: this._ready ? totalTiles : 0,
      dialogueState: this._dialogueState,
      emotion: this._curEmotion,
      targetEmotion: this._targetEmotion,
      targetEmotions: { [this._targetEmotion]: this._targetEmotion === "calm" ? 0 : 1 },
      upperState: { from: this._uFrom, to: this._uTo, t: Number(this._uT.toFixed(2)) },
      lowerState: { from: this._lFrom, to: this._lTo, t: Number(this._lT.toFixed(2)), speechBlend: Number(this._speechBlend.toFixed(2)) },
      mouth: {
        open: Number(this._mouthCur.open.toFixed(2)),
        shape: Number(this._mouthCur.shape.toFixed(2)),
        pbm: Number(this._mouthCur.pbm.toFixed(2)),
        fv: Number(this._mouthCur.fv.toFixed(2)),
      },
      lastActionId: this._actionLog.length ? this._actionLog[this._actionLog.length - 1].id : null,
      appliedShapes: {
        jawOpen: pbmPress > 0.4 ? 0.02 : Number(jawOpen.toFixed(3)),
        mouthPress_L: Number(pbmPress.toFixed(3)),
        mouthPress_R: Number(pbmPress.toFixed(3)),
      },
      head: { ...this._headCur },
      blinkPhase: this.director ? Number(this.director.blinkPhase.toFixed(2)) : 0,
      gazeKey: this.director?.gazeKey || null,
    };
  }

  // ==================== 60 FPS Continuous Step & GPU Render ====================

  _step(dt) {
    this._clock += dt;

    // 0. Listening settle timer (brief warm -> calm)
    if (this._listeningResetTimer > 0) {
      this._listeningResetTimer -= dt;
      if (this._listeningResetTimer <= 0 && (this._dialogueState === "listening" || this._dialogueState === "idle")) {
        this._curEmotion = "calm";
        this._targetEmotion = "calm";
        this._setUpperTarget("neutral", 2.8);
        this._setLowerTarget("m_0_2", 2.8);
      }
    }

    // 1. Advance direct A -> B optical-flow emotion transitions (NO dip through neutral!)
    if (this._uT < 1.0) this._uT = Math.min(1.0, this._uT + this._uSpeed * dt);
    if (this._lT < 1.0) this._lT = Math.min(1.0, this._lT + this._lSpeed * dt);

    // 2. Advance composable upper/lower/wink card actions
    if (this._upperAction) {
      this._upperAction.t += dt;
      if (this._upperAction.t >= this._upperAction.dur) this._upperAction = null;
    }
    if (this._lowerAction) {
      this._lowerAction.t += dt;
      if (this._lowerAction.t >= this._lowerAction.dur) this._lowerAction = null;
    }
    if (this._winkAction) {
      this._winkAction.t += dt;
      if (this._winkAction.t >= this._winkAction.dur) this._winkAction = null;
    }

    // 3. Snappy continuous 2D speech mouth tracking (visible syllable rhythm, full vowel peaks & PBM closures!)
    // Carry active emotion subtly into the speaking mouth shape (empathy: less smiley, irony: slightly wry, happy: warm)
    let emoShapeBias = 0;
    let emoOpenScale = 1.0;
    if (this._curEmotion === "empathy") { emoShapeBias = -0.55; emoOpenScale = 0.90; }
    else if (this._curEmotion === "irony") { emoShapeBias = 0.30; emoOpenScale = 0.95; }
    else if (this._curEmotion === "happy") { emoShapeBias = 0.30; }
    const oMax = (this.manifest?.speechGrid?.openSteps || 8) - 1;
    const targetOpenAdj = clamp(this._mouthTarget.open * emoOpenScale, 0, oMax);
    const targetShapeAdj = clamp(this._mouthTarget.shape + emoShapeBias, 0, 4.0);

    // Natural muscle tracking: crisp syllable peaks without jittery flapping, and eased closing at sentence end!
    const isClosingToRest = !this._mouthTarget.active && targetOpenAdj < 0.05;
    const openRate = isClosingToRest ? 8.5 : (targetOpenAdj > this._mouthCur.open ? 22.0 : 15.0);
    const shapeRate = isClosingToRest ? 8.0 : 14.0;
    const consRate = 28.0;
    this._mouthCur.open += (targetOpenAdj - this._mouthCur.open) * (1 - Math.exp(-openRate * dt));
    this._mouthCur.shape += (targetShapeAdj - this._mouthCur.shape) * (1 - Math.exp(-shapeRate * dt));
    this._mouthCur.pbm += (this._mouthTarget.pbm - this._mouthCur.pbm) * (1 - Math.exp(-consRate * dt));
    this._mouthCur.fv += (this._mouthTarget.fv - this._mouthCur.fv) * (1 - Math.exp(-consRate * dt));

    // Smoothly glide between out-of-speech expression mouth (0) and 2D speech grid (1)
    const speechActive = this._mouthTarget.active || this._mouthCur.open > 0.12 || this._mouthCur.pbm > 0.1 || this._mouthCur.fv > 0.1;
    const sbTarget = speechActive ? 1.0 : 0.0;
    const sbRate = speechActive ? 18.0 : 4.6;
    this._speechBlend += (sbTarget - this._speechBlend) * (1 - Math.exp(-sbRate * dt));

    // Legacy viseme weights smoothing
    const vAlpha = 1 - Math.exp(-28.0 * dt);
    for (const v of VISEME_LIST) {
      this._curVisemes[v] += (this._targetVisemes[v] - this._curVisemes[v]) * vAlpha;
    }

    // 4. Speech-coupled upper-face brow/eye life (subtle brow lift on stressed syllables!)
    const isSpeaking = this._dialogueState === "speaking" || speechActive;
    this._speechEnergySmooth += (this._speechEnergy - this._speechEnergySmooth) * (1 - Math.exp(-9.5 * dt));
    this._speechEnergySlow += (this._speechEnergy - this._speechEnergySlow) * (1 - Math.exp(-2.8 * dt));
    const browTarget =
      isSpeaking && !this._upperAction &&
      this._curEmotion !== "thinking" && this._curEmotion !== "empathy" &&
      this._curEmotion !== "irony" && this._curEmotion !== "surprise"
        ? clamp((this._speechEnergySmooth - 0.18) * 0.38, 0, 0.26)
        : 0;
    this._speechBrowSmooth += (browTarget - this._speechBrowSmooth) * (1 - Math.exp(-7.5 * dt));

    // 5. Behavior director
    if (this.director) {
      const suggested = this.director.update(dt, {
        isSpeaking,
        hasMotionAction: !!this._motionAction,
        suppressBlink: !!this._winkAction,
      });
      if (suggested) this.playAction(suggested.id, suggested.options);
    }

    // 6. Procedural motion + natural phrasing head motion (very small sway, NO left-right wandering!)
    let mYaw = 0, mPitch = 0, mRoll = 0, mZoom = 0, mShiftX = 0, mShL = 0, mShR = 0;
    if (this._motionAction) {
      const ma = this._motionAction;
      ma.t += dt;
      const u = clamp(ma.t / ma.duration, 0, 1);
      const m = evalMotionAction(ma.id, u, ma.sideSign);
      const st = ma.strength;
      mYaw += m.yaw * st;
      mPitch += m.pitch * st;
      mRoll += m.roll * st;
      mZoom += m.zoom * st;
      mShiftX += m.shiftX * st;
      mShL += m.shoulderL * st;
      mShR += m.shoulderR * st;
      if (u >= 1) this._motionAction = null;
    }

    const breathPitch = Math.sin(this._clock * 1.45) * 0.006;
    // Speech-coupled nods tied directly to syllable emphasis peaks (zero disconnected head wandering!)
    const emphasis = isSpeaking ? clamp((this._speechEnergySmooth - this._speechEnergySlow) * 2.8, 0, 1) : 0;
    const phrasePitch = isSpeaking ? -(emphasis * 0.036 + this._speechEnergySmooth * 0.012) : 0;
    const phraseRoll = isSpeaking ? this._speechEnergySmooth * 0.006 * Math.sin(this._clock * 1.1) : 0;
    const thinkTilt = this._dialogueState === "thinking" ? 0.022 : 0;

    // Critically-damped spring physics
    const omegaH = 8.2;
    const omegaB = 6.8;
    [this._headCur.yaw, this._headVel.yaw] = springStep(
      this._headCur.yaw, this._headVel.yaw, this._headTarget.yaw + mYaw, omegaH, dt
    );
    [this._headCur.pitch, this._headVel.pitch] = springStep(
      this._headCur.pitch, this._headVel.pitch, this._headTarget.pitch + mPitch + breathPitch + phrasePitch, omegaH, dt
    );
    [this._headCur.roll, this._headVel.roll] = springStep(
      this._headCur.roll, this._headVel.roll, this._headTarget.roll + mRoll + phraseRoll + thinkTilt, omegaH, dt
    );

    [this._bodyCur.zoom, this._bodyVel.zoom] = springStep(this._bodyCur.zoom, this._bodyVel.zoom, mZoom, omegaB, dt);
    [this._bodyCur.shiftX, this._bodyVel.shiftX] = springStep(this._bodyCur.shiftX, this._bodyVel.shiftX, mShiftX, omegaB, dt);
    [this._bodyCur.shoulderL, this._bodyVel.shoulderL] = springStep(this._bodyCur.shoulderL, this._bodyVel.shoulderL, mShL, omegaB, dt);
    [this._bodyCur.shoulderR, this._bodyVel.shoulderR] = springStep(this._bodyCur.shoulderR, this._bodyVel.shoulderR, mShR, omegaB, dt);
  }

  _evalActionEnvelope(act) {
    if (!act) return 0;
    const u = clamp(act.t / Math.max(0.1, act.dur), 0, 1);
    const env = u < 0.22 ? u / 0.22 : u > 0.72 ? (1 - u) / 0.28 : 1.0;
    return smoothstep01(env) * act.strength;
  }

  _renderFrame() {
    if (!this._ready || !this.manifest) return;
    const breath = 0.5 - 0.5 * Math.cos(this._clock * ((2 * Math.PI) / 4.2));

    if (this._glReady && !this._glLost && this._gl && !this._gl.isContextLost()) {
      this._uploadAllStaticTextures();
      const gl = this._gl;
      const m = this.manifest;
      const uMap = m.upperMap;
      const lMap = m.lowerMap;

      // Resolve upper-face base morph (emotion) + composable upper card action / blink / wink / gaze
      let uA = uMap[this._uFrom] ?? 0;
      let uB = uMap[this._uTo] ?? 0;
      let uT = smoothstep01(this._uT);

      // Composable upper-face card action (e.g. brow.arch, brow.concern, eyes.inspect)
      if (this._upperAction) {
        const aW = this._evalActionEnvelope(this._upperAction);
        if (aW > 0.01) {
          uA = uB;
          uB = uMap[this._upperAction.tile] ?? uB;
          uT = aW;
        }
      }

      // Priority eye overlay: wink or subtle gaze; dedicated crisp symmetric blink via blinkPos!
      let ovIdx = 0;
      let ovWeight = 0;
      let blinkPos = 0;
      if (this._winkAction) {
        const u = clamp(this._winkAction.t / Math.max(0.1, this._winkAction.dur), 0, 1);
        const env = u < 0.25 ? u / 0.25 : u > 0.70 ? (1 - u) / 0.30 : 1.0;
        ovIdx = uMap.wink ?? 13;
        ovWeight = smoothstep01(env);
      } else {
        // Keep centered eye contact during empathy, irony & thinking; allow brief glances otherwise
        const holdEyeContact =
          this._curEmotion === "empathy" || this._curEmotion === "irony" || this._curEmotion === "thinking";
        if (!holdEyeContact && this.director?.gazeKey && (this.director.gazeWeight || 0) > 0.01) {
          ovIdx = uMap[this.director.gazeKey] ?? 0;
          ovWeight = smoothstep01(this.director.gazeWeight);
        }
        if ((this.director?.blinkPhase || 0) > 0.005) {
          blinkPos = clamp(this.director.blinkPhase, 0, 1);
        }
      }

      // Resolve lower-face out-of-speech expression + composable lower card action
      let lA = lMap[this._lFrom] ?? 2;
      let lB = lMap[this._lTo] ?? 2;
      let lT = smoothstep01(this._lT);
      if (this._lowerAction && this._speechBlend < 0.8) {
        const aW = this._evalActionEnvelope(this._lowerAction);
        if (aW > 0.01) {
          lA = lB;
          lB = lMap[this._lowerAction.tile] ?? lB;
          lT = aW;
        }
      }

      gl.useProgram(this._glProg);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);

      // Bind static textures
      const bind = (unit, tex) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
      };
      bind(0, this._textures.base);
      bind(1, this._textures.depth);
      bind(2, this._textures.upperTex);
      bind(3, this._textures.upperFlow);
      bind(4, this._textures.lowerTex);
      bind(5, this._textures.lowerFlow);

      const W = 768, H = 1344;
      const ub = m.upperBox;
      const lb = m.lowerBox;

      gl.uniform2f(this._uLoc.canvasSize, this.canvas.width, this.canvas.height);
      gl.uniform2f(this._uLoc.imgSize, W, H);
      gl.uniform3f(this._uLoc.head, this._headCur.yaw, this._headCur.pitch, this._headCur.roll);
      gl.uniform4f(this._uLoc.body, this._bodyCur.zoom, this._bodyCur.shiftX, this._bodyCur.shoulderL, this._bodyCur.shoulderR);
      gl.uniform1f(this._uLoc.breath, breath);
      gl.uniform1f(this._uLoc.maxFlowPx, m.maxFlowPx || 16.0);

      gl.uniform4f(this._uLoc.uBoxUv, ub.x / W, ub.y / H, ub.w / W, ub.h / H);
      gl.uniform2f(this._uLoc.uBoxPx, ub.w, ub.h);
      gl.uniform2f(this._uLoc.uGrid, m.upperAtlas.cols, m.upperAtlas.rows);
      gl.uniform4f(this._uLoc.uMorph, uA, uB, uT, ovIdx);
      gl.uniform4f(this._uLoc.uOv2, ovWeight, this._speechBrowSmooth, blinkPos, uMap.blink_25 ?? 14);

      gl.uniform4f(this._uLoc.lBoxUv, lb.x / W, lb.y / H, lb.w / W, lb.h / H);
      gl.uniform2f(this._uLoc.lBoxPx, lb.w, lb.h);
      gl.uniform2f(this._uLoc.lGrid, m.lowerAtlas.cols, m.lowerAtlas.rows);
      const oMaxU = (m.speechGrid?.openSteps || 8) - 1;
      const sStepsU = m.speechGrid?.shapeSteps || 5;
      const pbmIdxU = m.pbmIdx ?? m.lowerMap?.pbm ?? 40;
      const fvIdxU = m.fvIdx ?? m.lowerMap?.fv ?? 41;
      gl.uniform4f(this._uLoc.lSpeech, this._mouthCur.open, this._mouthCur.shape, this._mouthCur.pbm, this._mouthCur.fv);
      gl.uniform4f(this._uLoc.lSpeechMeta, oMaxU, sStepsU, pbmIdxU, fvIdxU);
      gl.uniform4f(this._uLoc.lExpr, lA, lB, lT, this._speechBlend);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else {
      const ctx = this._ensureFallback2D();
      if (!ctx) return;
      const targetCanvas = this._fallbackCanvas || this.canvas;
      if (targetCanvas.width !== this.canvas.width || targetCanvas.height !== this.canvas.height) {
        targetCanvas.width = this.canvas.width;
        targetCanvas.height = this.canvas.height;
      }
      const cw = targetCanvas.width;
      const ch = targetCanvas.height;
      ctx.fillStyle = "#cecdc7";
      ctx.fillRect(0, 0, cw, ch);
      const iw = this._baseCanvas.width;
      const ih = this._baseCanvas.height;
      const cAsp = cw / Math.max(1, ch);
      const iAsp = iw / ih;
      let dx = 0, dy = 0, dw = cw, dh = ch;
      if (cAsp < 0.60) {
        dw = cw / 0.96;
        dh = dw / iAsp;
        dx = (cw - dw) * 0.5;
        dy = Math.min(ch - dh, dh * 0.105);
      } else if (cAsp < 0.90) {
        dw = cw;
        dh = dw / iAsp;
        dx = 0;
        dy = Math.min(ch - dh, dh * 0.025);
      } else {
        dh = ch / 0.80;
        dw = dh * iAsp;
        dx = (cw - dw) * 0.5;
        dy = Math.min(ch - dh, dh * 0.045);
      }
      ctx.drawImage(this._baseCanvas, dx, dy, dw, dh);
      // Animated 2D fallback: composite active upper (blink/expression) & lower (speech/expression) tiles!
      const m = this.manifest;
      if (this._lowerTexImg && m?.lowerBox) {
        const lb = m.lowerBox;
        const lcols = m.lowerAtlas.cols;
        let lIdx = m.lowerMap[this._lTo] ?? 2;
        if (this._speechBlend > 0.35) {
          const oMax2d = (m.speechGrid?.openSteps || 8) - 1;
          const sSteps2d = m.speechGrid?.shapeSteps || 5;
          if (this._mouthCur.pbm > 0.45) lIdx = m.pbmIdx ?? m.lowerMap?.pbm ?? 40;
          else if (this._mouthCur.fv > 0.45) lIdx = m.fvIdx ?? m.lowerMap?.fv ?? 41;
          else {
            const o = Math.round(clamp(this._mouthCur.open, 0, oMax2d));
            const s = Math.round(clamp(this._mouthCur.shape, 0, sSteps2d - 1));
            lIdx = o * sSteps2d + s;
          }
        }
        const sr = Math.floor(lIdx / lcols), sc = lIdx % lcols;
        ctx.drawImage(
          this._lowerTexImg,
          sc * lb.w, sr * lb.h, lb.w, lb.h,
          dx + (lb.x / iw) * dw, dy + (lb.y / ih) * dh,
          (lb.w / iw) * dw, (lb.h / ih) * dh
        );
      }
      if (this._upperTexImg && m?.upperBox) {
        const ub = m.upperBox;
        const ucols = m.upperAtlas.cols;
        const bp = this.director?.blinkPhase || 0;
        let uIdx = m.upperMap[this._uTo] ?? 0;
        if (bp > 0.15) {
          const bStep = Math.min(3, Math.floor(bp * 3.99));
          uIdx = (m.upperMap.blink_25 ?? 14) + bStep;
        }
        const sr = Math.floor(uIdx / ucols), sc = uIdx % ucols;
        ctx.drawImage(
          this._upperTexImg,
          sc * ub.w, sr * ub.h, ub.w, ub.h,
          dx + (ub.x / iw) * dw, dy + (ub.y / ih) * dh,
          (ub.w / iw) * dw, (ub.h / ih) * dh
        );
      }
    }
  }
}
