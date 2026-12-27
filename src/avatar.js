/**
 * JESS 60 FPS Direct Multi-Step Real-Frame WebGL Avatar Engine (v5.0)
 */

import {
  BehaviorDirector,
  MOTION_ACTIONS,
  ACTION_ALIASES,
  resolveCompatibleAction,
} from "./behavior_director.js?v=20261227n";

const ASSET_VERSION = "20261227n";

const VISEME_LIST = [
  "rest", "PBM", "A", "O", "U", "E", "IY", "FV", "SHZH", "SZC", "TDNL", "R", "KGH",
];

const VISEME_TO_IDX = {
  rest: -1,
  PBM: 0, A: 1, O: 2, U: 3, E: 4, IY: 5,
  FV: 6, SHZH: 7, SZC: 8, TDNL: 9, R: 10, KGH: 11,
};

const EMOTION_MAP = {
  neutral:       { base: "calm",     upper: "neutral",      family: "neutral", restFam: "neutral", restTile: 0 },
  calm:          { base: "calm",     upper: "neutral",      family: "neutral", restFam: "neutral", restTile: 0 },
  warm:          { base: "warm",     upper: "warm",         family: "warm",    restFam: "warm",    restTile: 0 },
  smile:         { base: "warm",     upper: "warm",         family: "warm",    restFam: "warm",    restTile: 0 },
  friendly:      { base: "warm",     upper: "warm",         family: "warm",    restFam: "warm",    restTile: 0 },
  confident:     { base: "warm",     upper: "warm",         family: "warm",    restFam: "warm",    restTile: 0 },
  happy:         { base: "happy",    upper: "happy",        family: "warm",    restFam: "neutral", restTile: 37 },
  joy:           { base: "happy",    upper: "happy",        family: "warm",    restFam: "neutral", restTile: 37 },
  excited:       { base: "happy",    upper: "happy",        family: "warm",    restFam: "neutral", restTile: 37 },
  laughter:      { base: "happy",    upper: "happy",        family: "warm",    restFam: "neutral", restTile: 37 },
  thinking:      { base: "thinking", upper: "thinking",     family: "serious", restFam: "neutral", restTile: 39 },
  focus:         { base: "thinking", upper: "brow_knit",    family: "serious", restFam: "neutral", restTile: 39 },
  concentration: { base: "thinking", upper: "brow_knit",    family: "serious", restFam: "neutral", restTile: 39 },
  frown:         { base: "thinking", upper: "brow_knit",    family: "serious", restFam: "neutral", restTile: 40 },
  doubt:         { base: "thinking", upper: "brow_arch",    family: "serious", restFam: "neutral", restTile: 39 },
  skeptical:     { base: "irony",    upper: "irony",        family: "irony",   restFam: "irony",   restTile: 0 },
  irony:         { base: "irony",    upper: "irony",        family: "irony",   restFam: "irony",   restTile: 0 },
  playful:       { base: "irony",    upper: "irony",        family: "irony",   restFam: "irony",   restTile: 0 },
  empathy:       { base: "empathy",  upper: "empathy",      family: "serious", restFam: "neutral", restTile: 40 },
  apologetic:    { base: "empathy",  upper: "brow_concern", family: "serious", restFam: "neutral", restTile: 40 },
  interest:      { base: "surprise", upper: "brow_flash",   family: "neutral", restFam: "neutral", restTile: 0 },
  curious:       { base: "surprise", upper: "brow_arch",    family: "neutral", restFam: "neutral", restTile: 0 },
  surprise:      { base: "surprise", upper: "surprise",     family: "neutral", restFam: "neutral", restTile: 38 },
};

const FACIAL_ACTION_MAP = {
  "brow.flash":     { slot: "upper", tile: "brow_flash",   dur: 0.72, strength: 0.90 },
  "brow.arch":      { slot: "upper", tile: "brow_arch",    dur: 1.15, strength: 0.95 },
  "brow.knit":      { slot: "upper", tile: "brow_knit",    dur: 1.10, strength: 0.92 },
  "brow.concern":   { slot: "upper", tile: "brow_concern", dur: 1.30, strength: 0.95 },
  "brow.puzzle":    { slot: "upper", tile: "brow_knit",    dur: 1.15, strength: 0.85 },
  "eyes.open":      { slot: "upper", tile: "surprise",     dur: 0.90, strength: 0.85 },
  "eyes.inspect":   { slot: "upper", tile: "eyes_inspect", dur: 1.15, strength: 0.92 },
  "eyes.soft":      { slot: "upper", tile: "eyes_soft",    dur: 1.35, strength: 0.90 },
  "eyes.wry":       { slot: "upper", tile: "irony",        dur: 1.15, strength: 0.92 },
  "blink":          { slot: "blink", dur: 0.16 },
  "wink":           { slot: "wink",  dur: 0.42 },
  "gaze.micro":     { slot: "gaze",  tile: "gaze_right",   dur: 0.45 },
  "gaze.aside":     { slot: "gaze",  tile: "gaze_left",    dur: 0.55 },
  "gaze.notes":     { slot: "gaze",  tile: "gaze_down",    dur: 0.55 },
  "gaze.recall":    { slot: "gaze",  tile: "gaze_up",      dur: 0.55 },
  "gaze.lower":     { slot: "gaze",  tile: "gaze_down",    dur: 0.50 },
  "gaze.up":        { slot: "gaze",  tile: "gaze_up",      dur: 0.50 },
  "gaze.check":     { slot: "gaze",  tile: "gaze_right",   dur: 0.45 },
  "gaze.return":    { slot: "gaze",  tile: null,           dur: 0.25 },
};

function evalMotionAction(id, u, sideSign = 1) {
  const out = { yaw: 0, pitch: 0, roll: 0, zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };
  const s = Math.sin(u * Math.PI);
  const ease = u < 0.25 ? Math.sin((u / 0.25) * (Math.PI / 2)) : u > 0.72 ? Math.cos(((u - 0.72) / 0.28) * (Math.PI / 2)) : 1.0;

  switch (id) {
    case "head.nod":        out.pitch = -0.095 * Math.sin(u * Math.PI * 1.15) * (1 - 0.25 * u); break;
    case "head.confirm":    out.pitch = -0.085 * Math.sin(u * Math.PI * 2.0) * (1 - 0.2 * u); break;
    case "head.no":         out.yaw = 0.085 * sideSign * Math.sin(u * Math.PI * 2.0) * (1 - 0.25 * u); break;
    case "head.tilt":       out.roll = 0.045 * sideSign * ease; out.yaw = 0.015 * sideSign * ease; break;
    case "head.turn":       out.yaw = 0.065 * sideSign * ease; break;
    case "head.lift":       out.pitch = 0.065 * ease; break;
    case "head.recoil":     out.pitch = 0.055 * ease; out.zoom = -0.024 * ease; break;
    case "head.bow":        out.pitch = -0.085 * ease; break;
    case "head.punctuate":  out.pitch = -0.09 * Math.sin(u * Math.PI); break;
    case "head.weigh":      out.roll = 0.045 * Math.sin(u * Math.PI * 2.0); break;
    case "torso.engage":    out.zoom = 0.032 * ease; out.pitch = -0.022 * ease; break;
    case "torso.settle":    out.zoom = -0.024 * ease; break;
    case "torso.shift":     out.shiftX = 0.018 * sideSign * ease; break;
    case "torso.address":   out.zoom = 0.018 * ease; break;
    case "shoulder.shrug":  out.shoulderL = 0.48 * ease; out.shoulderR = 0.48 * ease; break;
    case "shoulder.one":    if (sideSign > 0) out.shoulderR = 0.50 * ease; else out.shoulderL = 0.50 * ease; break;
    case "shoulder.breathe":out.shoulderL = 0.20 * s; out.shoulderR = 0.20 * s; out.zoom = 0.012 * s; break;
    case "shoulder.guard":  out.shoulderL = 0.36 * ease; out.shoulderR = 0.36 * ease; out.zoom = -0.018 * ease; break;
    default: break;
  }
  return out;
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function smoothstep01(t) { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); }
function springStep(cur, vel, target, omega, dt) {
  const f = 1 + 2 * dt * omega;
  const oo = omega * omega;
  const hoo = dt * oo;
  const hhoo = dt * hoo;
  const detInv = 1 / (f + hhoo);
  return [(f * cur + dt * vel + hhoo * target) * detInv, (vel + hoo * (target - cur)) * detInv];
}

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
uniform sampler2D u_mouthA;
uniform sampler2D u_mouthB;

uniform vec2 u_canvasSize;
uniform vec2 u_imgSize;
uniform vec3 u_head;
uniform vec4 u_body;
uniform float u_breath;

uniform vec4 u_uBoxUv;
uniform vec2 u_uBoxPx;
uniform vec2 u_uGrid;
uniform vec4 u_uMorph;
uniform vec4 u_uOv2;

uniform vec4 u_lBoxUv;
uniform vec2 u_lBoxPx;
uniform vec2 u_lGrid;
uniform vec4 u_lCur;
uniform vec4 u_lPrev;
uniform vec4 u_lRest;

varying vec2 v_uv;

vec2 tileUv(vec2 grid, float idx, vec2 loc, vec2 pad) {
  float c = mod(idx, grid.x);
  float r = floor(idx / grid.x);
  vec2 cl = clamp(loc, pad, 1.0 - pad);
  return (vec2(c, r) + cl) / grid;
}

vec3 sampleTile(sampler2D tex, vec2 grid, vec2 boxPx, float idx, vec2 loc) {
  return texture2D(tex, tileUv(grid, idx, loc, 1.0 / boxPx)).rgb;
}

vec3 samplePairCrisp(sampler2D tex, vec2 grid, vec2 boxPx, float iA, float iB, float t, vec2 loc) {
  if (t <= 0.002 || abs(iA - iB) < 0.5) return sampleTile(tex, grid, boxPx, iA, loc);
  if (t >= 0.998) return sampleTile(tex, grid, boxPx, iB, loc);
  vec3 cA = sampleTile(tex, grid, boxPx, iA, loc);
  vec3 cB = sampleTile(tex, grid, boxPx, iB, loc);
  return mix(cA, cB, smoothstep(0.22, 0.78, t));
}

vec3 evalFamilySpeech(sampler2D tex, vec2 loc) {
  vec3 curCol = samplePairCrisp(tex, u_lGrid, u_lBoxPx, u_lCur.x, u_lCur.y, u_lCur.z, loc);
  float vb = clamp(u_lCur.w, 0.0, 1.0);
  if (vb >= 0.995) return curCol;
  vec3 prevCol = samplePairCrisp(tex, u_lGrid, u_lBoxPx, u_lPrev.x, u_lPrev.y, u_lPrev.z, loc);
  return mix(prevCol, curCol, smoothstep(0.08, 0.92, vb));
}

vec3 evalLowerFull(vec2 loc) {
  float famT = smoothstep(0.0, 1.0, clamp(u_lPrev.w, 0.0, 1.0));
  float spW = smoothstep(0.0, 1.0, clamp(u_lRest.w, 0.0, 1.0));

  vec3 speechCol;
  if (famT <= 0.002) {
    speechCol = evalFamilySpeech(u_mouthA, loc);
  } else if (famT >= 0.998) {
    speechCol = evalFamilySpeech(u_mouthB, loc);
  } else {
    speechCol = mix(evalFamilySpeech(u_mouthA, loc), evalFamilySpeech(u_mouthB, loc), famT);
  }
  if (spW >= 0.995) return speechCol;

  float rT = smoothstep(0.0, 1.0, clamp(u_lRest.z, 0.0, 1.0));
  vec3 restCol;
  if (rT <= 0.002) {
    restCol = sampleTile(u_mouthA, u_lGrid, u_lBoxPx, u_lRest.x, loc);
  } else if (rT >= 0.998) {
    restCol = sampleTile(u_mouthB, u_lGrid, u_lBoxPx, u_lRest.y, loc);
  } else {
    restCol = mix(
      sampleTile(u_mouthA, u_lGrid, u_lBoxPx, u_lRest.x, loc),
      sampleTile(u_mouthB, u_lGrid, u_lBoxPx, u_lRest.y, loc),
      rT
    );
  }
  if (spW <= 0.005) return restCol;
  return mix(restCol, speechCol, spW);
}

vec3 evalUpperFull(vec2 loc) {
  vec3 col = samplePairCrisp(u_upperTex, u_uGrid, u_uBoxPx, u_uMorph.x, u_uMorph.y, u_uMorph.z, loc);
  float ovW = clamp(u_uOv2.x, 0.0, 1.0);
  if (ovW > 0.005) {
    vec3 ovCol = sampleTile(u_upperTex, u_uGrid, u_uBoxPx, u_uMorph.w, loc);
    col = mix(col, ovCol, smoothstep(0.10, 0.90, ovW));
  }
  float bp = clamp(u_uOv2.y, 0.0, 1.0);
  if (bp > 0.005) {
    float b25 = u_uOv2.z;
    float seg = bp * 4.0;
    if (seg <= 1.0) {
      col = mix(col, sampleTile(u_upperTex, u_uGrid, u_uBoxPx, b25, loc), smoothstep(0.24, 0.76, seg));
    } else if (seg <= 2.0) {
      col = samplePairCrisp(u_upperTex, u_uGrid, u_uBoxPx, b25, b25 + 1.0, seg - 1.0, loc);
    } else if (seg <= 3.0) {
      col = samplePairCrisp(u_upperTex, u_uGrid, u_uBoxPx, b25 + 1.0, b25 + 2.0, seg - 2.0, loc);
    } else {
      col = samplePairCrisp(u_upperTex, u_uGrid, u_uBoxPx, b25 + 2.0, b25 + 3.0, seg - 3.0, loc);
    }
  }
  return col;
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
  float iAsp = u_imgSize.x / max(1.0, u_imgSize.y);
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

  float zoom = 1.0 + u_body.x + u_breath * 0.003;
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
  float shLift = (u_body.z * leftSh + u_body.w * rightSh) * 0.050 * shWeight
               + u_breath * 0.004 * (0.5 + 0.5 * (leftSh + rightSh)) * shWeight;
  float shHunchX = (uv.x - 0.5) * (u_body.z * leftSh + u_body.w * rightSh) * 0.060 * shWeight;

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
    -u_head.x * (0.058 + 0.048 * depth) * headPart,
    u_head.y * (0.068 + 0.034 * depth) * headPart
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
    gl_FragColor = texture2D(u_base, vec2(clamp(finalUv.x, 0.004, 0.996), 0.995));
    return;
  }

  vec3 col = texture2D(u_base, finalUv).rgb;

  vec2 lLoc = (finalUv - u_lBoxUv.xy) / u_lBoxUv.zw;
  if (lLoc.x > 0.0 && lLoc.x < 1.0 && lLoc.y > 0.0 && lLoc.y < 1.0) {
    float lm = regionMask(lLoc, 0.48, 0.48, 0.70);
    if (lm > 0.001) {
      col = mix(col, evalLowerFull(lLoc), lm);
    }
  }

  vec2 uLoc = (finalUv - u_uBoxUv.xy) / u_uBoxUv.zw;
  if (uLoc.x > 0.0 && uLoc.x < 1.0 && uLoc.y > 0.0 && uLoc.y < 1.0) {
    float um = regionMask(uLoc, 0.48, 0.48, 0.70);
    if (um > 0.001) {
      col = mix(col, evalUpperFull(uLoc), um);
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
    this._rafId = null;
    this._lastTs = 0;
    this._clock = 0;
    this._fps = 60;
    this._fpsFrames = 0;
    this._fpsLastTs = 0;

    this._dialogueState = "idle";
    this._curEmotion = "calm";
    this._targetEmotion = "calm";

    this._uFrom = "neutral";
    this._uTo = "neutral";
    this._uT = 1.0;
    this._uSpeed = 2.1;

    this._famFrom = "neutral";
    this._famTo = "neutral";
    this._famT = 1.0;
    this._famSpeed = 2.1;

    this._restFrom = { fam: "neutral", tile: 0 };
    this._restTo = { fam: "neutral", tile: 0 };
    this._restT = 1.0;

    this._visTarget = { viseme: "rest", step: 0, active: false };
    this._visCur = "rest";
    this._stepCur = 0;
    this._visPrev = "rest";
    this._stepPrev = 0;
    this._visBlend = 1.0;
    this._speechBlend = 0.0;

    this._targetVisemes = {};
    this._curVisemes = {};
    for (const v of VISEME_LIST) {
      this._targetVisemes[v] = v === "rest" ? 1 : 0;
      this._curVisemes[v] = v === "rest" ? 1 : 0;
    }

    this._speechEnergy = 0;
    this._speechEnergySmooth = 0;
    this._speechEnergySlow = 0;

    this._upperAction = null;
    this._winkAction = null;
    this._motionAction = null;
    this._actionLog = [];
    this._listeningResetTimer = 0;

    this._headTarget = { yaw: 0, pitch: 0, roll: 0 };
    this._headCur = { yaw: 0, pitch: 0, roll: 0 };
    this._headVel = { yaw: 0, pitch: 0, roll: 0 };
    this._bodyCur = { zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };
    this._bodyVel = { zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };

    this.director = new BehaviorDirector();
    this._baseCanvas = document.createElement("canvas");
    this._baseCtx = this._baseCanvas.getContext("2d", { alpha: false });
    this._gl = null;
    this._glReady = false;
    this._glLost = false;
    this._ctx2d = null;
    this._fallbackCanvas = null;
    this._textures = {};
    this._mouthImgs = {};
    this._uLoc = {};

    this._onContextLost = (e) => this._handleContextLost(e);
    this._onContextRestored = () => this._handleContextRestored();
    this.canvas.addEventListener("webglcontextlost", this._onContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this._onContextRestored, false);

    this._initWebGL();
  }

  _initWebGL() {
    let gl = null;
    try {
      gl = this.canvas.getContext("webgl", { alpha: false, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: true }) ||
           this.canvas.getContext("experimental-webgl", { alpha: false, antialias: false, preserveDrawingBuffer: true });
    } catch {}
    if (!gl) {
      this._glReady = false;
      this._ensureFallback2D();
      return;
    }
    this._gl = gl;
    this._setupGlResources(gl);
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
    this._glProg = prog;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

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
      mouth_neutral: makeTex(),
      mouth_warm: makeTex(),
      mouth_serious: makeTex(),
      mouth_irony: makeTex(),
    };
    this._texturesUploaded = false;

    gl.uniform1i(gl.getUniformLocation(prog, "u_base"), 0);
    gl.uniform1i(gl.getUniformLocation(prog, "u_depth"), 1);
    gl.uniform1i(gl.getUniformLocation(prog, "u_upperTex"), 2);
    gl.uniform1i(gl.getUniformLocation(prog, "u_mouthA"), 3);
    gl.uniform1i(gl.getUniformLocation(prog, "u_mouthB"), 4);

    this._uLoc = {
      canvasSize: gl.getUniformLocation(prog, "u_canvasSize"),
      imgSize: gl.getUniformLocation(prog, "u_imgSize"),
      head: gl.getUniformLocation(prog, "u_head"),
      body: gl.getUniformLocation(prog, "u_body"),
      breath: gl.getUniformLocation(prog, "u_breath"),
      uBoxUv: gl.getUniformLocation(prog, "u_uBoxUv"),
      uBoxPx: gl.getUniformLocation(prog, "u_uBoxPx"),
      uGrid: gl.getUniformLocation(prog, "u_uGrid"),
      uMorph: gl.getUniformLocation(prog, "u_uMorph"),
      uOv2: gl.getUniformLocation(prog, "u_uOv2"),
      lBoxUv: gl.getUniformLocation(prog, "u_lBoxUv"),
      lBoxPx: gl.getUniformLocation(prog, "u_lBoxPx"),
      lGrid: gl.getUniformLocation(prog, "u_lGrid"),
      lCur: gl.getUniformLocation(prog, "u_lCur"),
      lPrev: gl.getUniformLocation(prog, "u_lPrev"),
      lRest: gl.getUniformLocation(prog, "u_lRest"),
    };
    this._glReady = true;
    this._glLost = false;
  }

  _ensureFallback2D() {
    if (this._ctx2d) return this._ctx2d;
    if (!this._gl) {
      try {
        const c = this.canvas.getContext("2d", { alpha: false });
        if (c) { this._ctx2d = c; return c; }
      } catch {}
    }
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
    if (this._fallbackCanvas) this._fallbackCanvas.style.display = "block";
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

  _assetUrl(rel) {
    return `${this.assetBase.replace(/\/$/, "")}/${rel}?v=${ASSET_VERSION}`;
  }

  _loadImg(relPath) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to load " + relPath));
      img.src = this._assetUrl(relPath);
    });
  }

  async load(modelOrBaseUrl, _expressionsUrl, onProgress) {
    return this.loadModel(modelOrBaseUrl, onProgress);
  }

  getAvailableVisemes() {
    return Object.keys(VISEME_OFFSETS);
  }

  async loadModel(assetBase, onProgress) {
    if (assetBase) this.assetBase = assetBase;
    if (this._loadPromise) return this._loadPromise;

    const report = (p) => {
      if (typeof onProgress === "function") {
        try { onProgress(clamp(p, 0, 1)); } catch {}
      }
    };

    this._loadPromise = (async () => {
      report(0.08);
      const resp = await fetch(this._assetUrl("manifest.json"));
      if (!resp.ok) throw new Error(`Failed to load Jess manifest (${resp.status})`);
      this.manifest = await resp.json();
      report(0.20);

      const ma = this.manifest.mouthAtlases;
      const [neutral, depth, torso, uTex, mNeu, mWarm, mSer, mIro] = await Promise.all([
        this._loadImg(this.manifest.neutral),
        this._loadImg(this.manifest.depth).catch(() => null),
        this._loadImg(this.manifest.torsoExt).catch(() => null),
        this._loadImg(this.manifest.upperAtlas.file),
        this._loadImg(ma.neutral.file),
        this._loadImg(ma.warm.file),
        this._loadImg(ma.serious.file),
        this._loadImg(ma.irony.file),
      ]);

      this._baseCanvas.width = this.manifest.width || 768;
      this._baseCanvas.height = (this.manifest.height || 1024) + 320;
      this._baseCtx.drawImage(neutral, 0, 0, 768, 1024);
      if (torso) this._baseCtx.drawImage(torso, 0, 1024, 768, 320);

      this._depthImg = depth;
      this._upperTexImg = uTex;
      this._mouthImgs = { neutral: mNeu, warm: mWarm, serious: mSer, irony: mIro };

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
    upload(3, this._textures.mouth_neutral, this._mouthImgs.neutral);
    upload(4, this._textures.mouth_warm, this._mouthImgs.warm);
    upload(3, this._textures.mouth_serious, this._mouthImgs.serious);
    upload(4, this._textures.mouth_irony, this._mouthImgs.irony);
    this._texturesUploaded = true;
  }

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
    if (this._rafId != null) { cancelAnimationFrame(this._rafId); this._rafId = null; }
  }

  dispose() {
    this.stopLiveLoop();
    this.canvas.removeEventListener("webglcontextlost", this._onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this._onContextRestored);
  }

  getAvailableEmotions() { return Object.keys(EMOTION_MAP); }

  _setUpperTarget(tileName, speed = 2.1) {
    if (!tileName || tileName === this._uTo) return;
    this._uFrom = this._uT > 0.5 ? this._uTo : this._uFrom;
    this._uTo = tileName;
    this._uT = 0.0;
    this._uSpeed = clamp(speed, 1.4, 8.0);
  }

  _setFamilyTarget(fam, restFam, restTile, speed = 2.1) {
    if (fam && fam !== this._famTo) {
      this._famFrom = this._famT > 0.5 ? this._famTo : this._famFrom;
      this._famTo = fam;
      this._famT = 0.0;
      this._famSpeed = clamp(speed, 1.4, 8.0);
    }
    if (restFam && (restFam !== this._restTo.fam || restTile !== this._restTo.tile)) {
      this._restFrom = this._restT > 0.5 ? { ...this._restTo } : this._restFrom;
      this._restTo = { fam: restFam, tile: restTile };
      this._restT = 0.0;
    }
  }

  setDialogueState(state) {
    const prev = this._dialogueState;
    this._dialogueState = state || "idle";
    if (this.director) this.director.setDialogueState(this._dialogueState);

    if (this._dialogueState === "listening" || this._dialogueState === "idle") {
      this.setVisemeTarget({ viseme: "rest", step: 0, active: false });
      this.setViseme("rest", 1.0);
      this._speechEnergy = 0;
      this._upperAction = null;
      if (prev === "speaking" && (this._curEmotion === "warm" || this._curEmotion === "happy")) {
        this._curEmotion = "warm";
        this._targetEmotion = "warm";
        this._setUpperTarget("warm", 2.2);
        this._setFamilyTarget("warm", "warm", 0, 2.2);
        this._listeningResetTimer = 0.70;
      } else {
        this._curEmotion = "calm";
        this._targetEmotion = "calm";
        this._setUpperTarget("neutral", 2.2);
        this._setFamilyTarget("neutral", "neutral", 0, 2.2);
        this._listeningResetTimer = 0;
      }
    } else if (this._dialogueState === "thinking") {
      this.setVisemeTarget({ viseme: "rest", step: 0, active: false });
      this.setViseme("rest", 1.0);
      this._speechEnergy = 0;
      this._listeningResetTimer = 0;
      this._upperAction = null;
      this._curEmotion = "thinking";
      this._targetEmotion = "thinking";
      this._setUpperTarget("thinking", 2.2);
      this._setFamilyTarget("serious", "neutral", 39, 2.2);
    } else if (this._dialogueState === "speaking") {
      this._listeningResetTimer = 0;
    }
  }

  setUserSpeechLevel(level) { if (this.director) this.director.setUserSpeechLevel(level); }
  setSpeechEnergy(level) { this._speechEnergy = clamp(Number(level) || 0, 0, 1); }

  setVisemeTarget({ viseme = "rest", step = 0, active = false } = {}) {
    const v = VISEME_LIST.includes(viseme) ? viseme : "rest";
    this._visTarget.viseme = v;
    this._visTarget.step = clamp(Number(step) || 0, 0, 3);
    this._visTarget.active = !!active && v !== "rest";
  }

  setMouthTarget({ open = 0, pbm = 0, fv = 0, active = false } = {}) {
    if (pbm > 0.35) this.setVisemeTarget({ viseme: "PBM", step: 3, active: true });
    else if (fv > 0.35) this.setVisemeTarget({ viseme: "FV", step: 2.5, active: true });
    else if (active && open > 0.1) this.setVisemeTarget({ viseme: "A", step: clamp(open * 0.6, 0.5, 3), active: true });
    else this.setVisemeTarget({ viseme: "rest", step: 0, active: false });
  }

  stopAllActions() {
    this._upperAction = null;
    this._winkAction = null;
    this._motionAction = null;
    this.setVisemeTarget({ viseme: "rest", step: 0, active: false });
    this.setViseme("rest", 1.0);
    this._speechEnergy = 0;
    this._curEmotion = "calm";
    this._targetEmotion = "calm";
    this._setUpperTarget("neutral", 3.0);
    this._setFamilyTarget("neutral", "neutral", 0, 3.0);
    this._headTarget = { yaw: 0, pitch: 0, roll: 0 };
    if (this.director) {
      this.director.gazeKey = null;
      this.director.gazeWeight = 0;
      this.director.setDialogueState("listening");
    }
  }

  setIdleEnabled(enabled) { if (this.director) this.director.setIdleEnabled(enabled); }

  setEmotion(emotionName, intensity = 1.0, { transitionSpeed } = {}) {
    const key = String(emotionName || "calm").toLowerCase();
    const mapped = EMOTION_MAP[key] || EMOTION_MAP.calm;
    this._listeningResetTimer = 0;
    this._curEmotion = mapped.base;
    this._targetEmotion = mapped.base;
    const spd = transitionSpeed != null ? clamp(Number(transitionSpeed) * 0.32, 1.6, 3.4) : 2.1;
    if (intensity < 0.25) {
      this._setUpperTarget("neutral", spd);
      this._setFamilyTarget("neutral", "neutral", 0, spd);
    } else {
      this._setUpperTarget(mapped.upper, spd);
      this._setFamilyTarget(mapped.family, mapped.restFam, mapped.restTile, spd);
    }
  }

  setEmotionWeights(weightsMap, { transitionSpeed } = {}) {
    if (!weightsMap || typeof weightsMap !== "object") return;
    let bestKey = "calm", bestVal = 0;
    for (const [k, v] of Object.entries(weightsMap)) {
      if (v > bestVal) { bestVal = v; bestKey = k; }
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
    const key = pitch > 0.12 ? "gaze_up" : pitch < -0.12 ? "gaze_down" : yaw > 0.08 ? "gaze_right" : "gaze_left";
    this.director.triggerGlance({ key, duration: 0.50 });
  }

  glance({ yaw = 0.16, pitch = 0, duration = 0.45 } = {}) {
    const key = pitch > 0.08 ? "gaze_up" : pitch < -0.08 ? "gaze_down" : yaw >= 0 ? "gaze_right" : "gaze_left";
    if (this.director) this.director.triggerGlance({ key, duration });
  }

  triggerBlink() { if (this.director) this.director.triggerBlink(); }
  nod({ strength = 0.75, duration = 0.52 } = {}) { this.playAction("head.nod", { strength, duration }); }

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
        duration: clamp(Number(options.duration) || 0.72, 0.35, 1.6),
        strength: clamp(Number(options.strength ?? 0.70), 0.15, 1.0),
        sideSign,
      };
      return true;
    }

    const mapped = FACIAL_ACTION_MAP[id];
    if (!mapped) return false;
    const compat = resolveCompatibleAction(id, this._curEmotion, 1.0);
    if (!compat) return false;

    if (mapped.slot === "blink") { this.triggerBlink(); return true; }
    if (mapped.slot === "wink") { this._winkAction = { t: 0, dur: mapped.dur }; return true; }
    if (mapped.slot === "gaze") {
      if (!mapped.tile) {
        if (this.director) { this.director.gazeKey = null; this.director.gazeWeight = 0; }
      } else {
        this.director?.triggerGlance({ key: mapped.tile, duration: mapped.dur });
      }
      return true;
    }
    if (mapped.slot === "upper") {
      this._upperAction = {
        tile: mapped.tile,
        t: 0,
        dur: clamp(Number(options.duration) || mapped.dur, 0.4, 2.0),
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
      this.setVisemeTarget({ viseme: "rest", step: 0, active: false });
      this.setViseme("rest", 1.0);
    } else {
      this.setVisemeTarget({ viseme: lvl > 0.5 ? "A" : "E", step: lvl * 3.0, active: true });
      this.setViseme(lvl > 0.5 ? "A" : "E", Math.min(1, lvl * 1.2));
    }
  }

  attachAudioElement(audioEl) { this._audioEl = audioEl; }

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

  getActionLog() { return [...this._actionLog]; }

  getDebugState() {
    const v = this._curVisemes;
    const isPbm = this._visCur === "PBM" && this._stepCur > 0.8;
    const jawOpen = isPbm ? 0.02 : clamp(this._stepCur / 3.0, 0, 1);
    const pbmPress = clamp(Math.max(isPbm ? this._stepCur / 3.0 : 0, (v.PBM || 0) * 0.92), 0, 1);
    return {
      ready: this._ready,
      engine: "jess-v5-multistep-real-frames",
      fps: this._fps,
      loadedImages: this._ready ? 174 : 0,
      loadedTiles: this._ready ? 174 : 0,
      dialogueState: this._dialogueState,
      emotion: this._curEmotion,
      targetEmotion: this._targetEmotion,
      targetEmotions: { [this._targetEmotion]: this._targetEmotion === "calm" ? 0 : 1 },
      upperState: { from: this._uFrom, to: this._uTo, t: Number(this._uT.toFixed(2)) },
      mouthFamily: { from: this._famFrom, to: this._famTo, t: Number(this._famT.toFixed(2)) },
      visemeState: {
        cur: this._visCur,
        step: Number(this._stepCur.toFixed(2)),
        prev: this._visPrev,
        blend: Number(this._visBlend.toFixed(2)),
        speechBlend: Number(this._speechBlend.toFixed(2)),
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

  _step(dt) {
    this._clock += dt;

    if (this._listeningResetTimer > 0) {
      this._listeningResetTimer -= dt;
      if (this._listeningResetTimer <= 0 && (this._dialogueState === "listening" || this._dialogueState === "idle")) {
        this._curEmotion = "calm";
        this._targetEmotion = "calm";
        this._setUpperTarget("neutral", 2.0);
        this._setFamilyTarget("neutral", "neutral", 0, 2.0);
      }
    }

    if (this._uT < 1.0) this._uT = Math.min(1.0, this._uT + this._uSpeed * dt);
    if (this._famT < 1.0) this._famT = Math.min(1.0, this._famT + this._famSpeed * dt);
    if (this._restT < 1.0) this._restT = Math.min(1.0, this._restT + this._famSpeed * dt);

    if (this._upperAction) {
      this._upperAction.t += dt;
      if (this._upperAction.t >= this._upperAction.dur) this._upperAction = null;
    }
    if (this._winkAction) {
      this._winkAction.t += dt;
      if (this._winkAction.t >= this._winkAction.dur) this._winkAction = null;
    }

    // Smooth yet crisp multi-step viseme playback (~95ms crossfade between different visemes, NO 2-3 frame snaps!)
    const tgtVis = this._visTarget.viseme;
    const tgtStep = this._visTarget.active ? this._visTarget.step : 0;

    if (tgtVis !== "rest" && tgtVis !== this._visCur) {
      this._visPrev = this._visCur;
      this._stepPrev = this._stepCur;
      this._visCur = tgtVis;
      this._visBlend = 0.0;
    }
    if (this._visBlend < 1.0) {
      this._visBlend = Math.min(1.0, this._visBlend + 10.5 * dt);
    }

    const isClosingToRest = !this._visTarget.active;
    const stepRate = isClosingToRest ? 9.0 : (tgtStep > this._stepCur ? 22.0 : 15.0);
    this._stepCur += (tgtStep - this._stepCur) * (1 - Math.exp(-stepRate * dt));
    if (isClosingToRest && this._stepCur < 0.04) {
      this._stepCur = 0;
      this._visCur = "rest";
    }

    const speechActive = this._visTarget.active || this._stepCur > 0.08;
    const sbTarget = speechActive ? 1.0 : 0.0;
    const sbRate = speechActive ? 16.0 : 5.0;
    this._speechBlend += (sbTarget - this._speechBlend) * (1 - Math.exp(-sbRate * dt));

    const vAlpha = 1 - Math.exp(-24.0 * dt);
    for (const v of VISEME_LIST) {
      this._curVisemes[v] += (this._targetVisemes[v] - this._curVisemes[v]) * vAlpha;
    }

    const isSpeaking = this._dialogueState === "speaking" || speechActive;
    this._speechEnergySmooth += (this._speechEnergy - this._speechEnergySmooth) * (1 - Math.exp(-10.0 * dt));
    this._speechEnergySlow += (this._speechEnergy - this._speechEnergySlow) * (1 - Math.exp(-2.8 * dt));

    if (this.director) {
      const suggested = this.director.update(dt, {
        isSpeaking,
        hasMotionAction: !!this._motionAction,
        suppressBlink: !!this._winkAction,
      });
      if (suggested) this.playAction(suggested.id, suggested.options);
    }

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

    // Emphasis-driven nods ONLY (zero continuous sine-wave bobbing!)
    const emphasis = isSpeaking ? clamp((this._speechEnergySmooth - this._speechEnergySlow) * 2.8, 0, 1) : 0;
    const emphasisPitch = isSpeaking ? -(emphasis * 0.038 + this._speechEnergySmooth * 0.008) : 0;
    const thinkTilt = this._dialogueState === "thinking" ? 0.018 : 0;

    const omegaH = 8.4;
    const omegaB = 6.8;
    [this._headCur.yaw, this._headVel.yaw] = springStep(
      this._headCur.yaw, this._headVel.yaw, this._headTarget.yaw + mYaw, omegaH, dt
    );
    [this._headCur.pitch, this._headVel.pitch] = springStep(
      this._headCur.pitch, this._headVel.pitch, this._headTarget.pitch + mPitch + emphasisPitch, omegaH, dt
    );
    [this._headCur.roll, this._headVel.roll] = springStep(
      this._headCur.roll, this._headVel.roll, this._headTarget.roll + mRoll + thinkTilt, omegaH, dt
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

  _visemeToStepTiles(visName, stepVal) {
    const vIdx = VISEME_TO_IDX[visName];
    if (vIdx == null || vIdx < 0 || stepVal <= 0.001) return [0, 0, 0];
    const s = clamp(stepVal, 0, 3);
    const s0 = Math.floor(s);
    const s1 = Math.min(3, s0 + 1);
    const frac = s - s0;
    const tileOf = (st) => (st <= 0 ? 0 : 1 + vIdx * 3 + (st - 1));
    return [tileOf(s0), tileOf(s1), frac];
  }

  _renderFrame() {
    if (!this._ready || !this.manifest) return;
    const breath = 0.5 - 0.5 * Math.cos(this._clock * ((2 * Math.PI) / 4.4));

    if (this._glReady && !this._glLost && this._gl && !this._gl.isContextLost()) {
      this._uploadAllStaticTextures();
      const gl = this._gl;
      const m = this.manifest;
      const uMap = m.upperMap;

      let uA = uMap[this._uFrom] ?? 0;
      let uB = uMap[this._uTo] ?? 0;
      let uT = smoothstep01(this._uT);

      if (this._upperAction) {
        const aW = this._evalActionEnvelope(this._upperAction);
        if (aW > 0.01) {
          uA = uB;
          uB = uMap[this._upperAction.tile] ?? uB;
          uT = aW;
        }
      }

      let ovIdx = 0, ovWeight = 0, blinkPos = 0;
      if (this._winkAction) {
        const u = clamp(this._winkAction.t / Math.max(0.1, this._winkAction.dur), 0, 1);
        const env = u < 0.25 ? u / 0.25 : u > 0.70 ? (1 - u) / 0.30 : 1.0;
        ovIdx = uMap.wink ?? 13;
        ovWeight = smoothstep01(env);
      } else {
        const holdEyeContact =
          this._curEmotion === "empathy" ||
          this._curEmotion === "irony" ||
          this._curEmotion === "thinking" ||
          this._curEmotion === "surprise";
        if (!holdEyeContact && this.director?.gazeKey && (this.director.gazeWeight || 0) > 0.01) {
          ovIdx = uMap[this.director.gazeKey] ?? 0;
          ovWeight = smoothstep01(this.director.gazeWeight);
        }
        if ((this.director?.blinkPhase || 0) > 0.005) {
          blinkPos = clamp(this.director.blinkPhase, 0, 1);
        }
      }

      gl.useProgram(this._glProg);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      const bind = (unit, tex) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
      };
      bind(0, this._textures.base);
      bind(1, this._textures.depth);
      bind(2, this._textures.upperTex);

      const isSpeakingNow = this._speechBlend > 0.5;
      const famA = isSpeakingNow ? this._famFrom : this._restFrom.fam;
      const famB = isSpeakingNow ? this._famTo : this._restTo.fam;
      bind(3, this._textures[`mouth_${famA}`] || this._textures.mouth_neutral);
      bind(4, this._textures[`mouth_${famB}`] || this._textures.mouth_neutral);

      const [cLo, cHi, cFrac] = this._visemeToStepTiles(this._visCur, this._stepCur);
      const [pLo, pHi, pFrac] = this._visemeToStepTiles(this._visPrev, this._stepPrev);

      const W = 768, H = 1344;
      const ub = m.upperBox;
      const lb = m.lowerBox;
      const mGrid = m.mouthAtlases.neutral;

      gl.uniform2f(this._uLoc.canvasSize, this.canvas.width, this.canvas.height);
      gl.uniform2f(this._uLoc.imgSize, W, H);
      gl.uniform3f(this._uLoc.head, this._headCur.yaw, this._headCur.pitch, this._headCur.roll);
      gl.uniform4f(this._uLoc.body, this._bodyCur.zoom, this._bodyCur.shiftX, this._bodyCur.shoulderL, this._bodyCur.shoulderR);
      gl.uniform1f(this._uLoc.breath, breath);

      gl.uniform4f(this._uLoc.uBoxUv, ub.x / W, ub.y / H, ub.w / W, ub.h / H);
      gl.uniform2f(this._uLoc.uBoxPx, ub.w, ub.h);
      gl.uniform2f(this._uLoc.uGrid, m.upperAtlas.cols, m.upperAtlas.rows);
      gl.uniform4f(this._uLoc.uMorph, uA, uB, uT, ovIdx);
      gl.uniform4f(this._uLoc.uOv2, ovWeight, blinkPos, uMap.blink_25 ?? 14, 0.0);

      gl.uniform4f(this._uLoc.lBoxUv, lb.x / W, lb.y / H, lb.w / W, lb.h / H);
      gl.uniform2f(this._uLoc.lBoxPx, lb.w, lb.h);
      gl.uniform2f(this._uLoc.lGrid, mGrid.cols, mGrid.rows);
      gl.uniform4f(this._uLoc.lCur, cLo, cHi, cFrac, this._visBlend);
      gl.uniform4f(this._uLoc.lPrev, pLo, pHi, pFrac, this._famT);
      gl.uniform4f(this._uLoc.lRest, this._restFrom.tile, this._restTo.tile, this._restT, this._speechBlend);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else {
      const ctx = this._ensureFallback2D();
      if (!ctx) return;
      const targetCanvas = this._fallbackCanvas || this.canvas;
      if (targetCanvas.width !== this.canvas.width || targetCanvas.height !== this.canvas.height) {
        targetCanvas.width = this.canvas.width;
        targetCanvas.height = this.canvas.height;
      }
      const cw = targetCanvas.width, ch = targetCanvas.height;
      ctx.fillStyle = "#cecdc7";
      ctx.fillRect(0, 0, cw, ch);
      const iw = this._baseCanvas.width, ih = this._baseCanvas.height;
      const cAsp = cw / Math.max(1, ch), iAsp = iw / ih;
      let dx, dy, dw, dh;
      if (cAsp < 0.60) {
        dw = cw / 0.96; dh = dw / iAsp; dx = (cw - dw) * 0.5; dy = Math.min(ch - dh, dh * 0.105);
      } else if (cAsp < 0.90) {
        dw = cw; dh = dw / iAsp; dx = 0; dy = Math.min(ch - dh, dh * 0.025);
      } else {
        dh = ch / 0.80; dw = dh * iAsp; dx = (cw - dw) * 0.5; dy = Math.min(ch - dh, dh * 0.045);
      }
      ctx.drawImage(this._baseCanvas, dx, dy, dw, dh);
      const m = this.manifest;
      const mImg = this._mouthImgs[this._speechBlend > 0.35 ? this._famTo : this._restTo.fam];
      if (mImg && m?.lowerBox) {
        const lb = m.lowerBox;
        const lcols = m.mouthAtlases.neutral.cols;
        let lIdx = this._restTo.tile;
        if (this._speechBlend > 0.35) {
          const [cLo, cHi, cFrac] = this._visemeToStepTiles(this._visCur, this._stepCur);
          lIdx = cFrac > 0.5 ? cHi : cLo;
        }
        const sr = Math.floor(lIdx / lcols), sc = lIdx % lcols;
        ctx.drawImage(mImg, sc * lb.w, sr * lb.h, lb.w, lb.h, dx + (lb.x / iw) * dw, dy + (lb.y / ih) * dh, (lb.w / iw) * dw, (lb.h / ih) * dh);
      }
      if (this._upperTexImg && m?.upperBox) {
        const ub = m.upperBox;
        const ucols = m.upperAtlas.cols;
        const bp = this.director?.blinkPhase || 0;
        let uIdx = m.upperMap[this._uTo] ?? 0;
        if (bp > 0.15) uIdx = (m.upperMap.blink_25 ?? 14) + Math.min(3, Math.floor(bp * 3.99));
        const sr = Math.floor(uIdx / ucols), sc = uIdx % ucols;
        ctx.drawImage(this._upperTexImg, sc * ub.w, sr * ub.h, ub.w, ub.h, dx + (ub.x / iw) * dw, dy + (ub.y / ih) * dh, (ub.w / iw) * dw, (ub.h / ih) * dh);
      }
    }
  }
}
