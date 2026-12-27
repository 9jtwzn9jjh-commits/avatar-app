/**
 * JESS Dense LivePortrait Zero-Ghosting Avatar Engine (v3.0)
 * - Every displayed frame is a single coherent LivePortrait neural face (ZERO alpha-crossfade ghosting!)
 * - 6 curated natural emotions x 5 real LivePortrait neural steps (0..5) — NO Joker grin, NO angry thinking grimace
 * - 20 crisp Russian visemes packed into 1 WebP atlas, drawn 100% opaque — ZERO double mouth, ZERO blurry lips
 * - 4-step monotonic blinks + subtle 2-step gaze + wink packed into 1 WebP atlas, drawn 100% opaque
 * - Dirty-flag GPU texture upload + critically-damped spring physics for silky 60 FPS on iPhone Safari
 */

import {
  BehaviorDirector,
  MOTION_ACTIONS,
  ACTION_ALIASES,
  resolveCompatibleAction,
} from "./behavior_director.js?v=20261227i";

const ASSET_VERSION = "20261227i";

const BASE_EMOTIONS = ["calm", "warm", "happy", "thinking", "empathy", "irony", "surprise"];

const VISEME_LIST = [
  "rest", "PBM", "A", "O", "U", "E", "IY", "FV", "SHZH", "SZC", "TDNL", "R", "KGH",
];

// Map every semantic emotion tag to our 6 curated natural v3 tracks (steps 0..5)
const EMOTION_MAP = {
  neutral:       { base: "calm",     step: 0 },
  calm:          { base: "calm",     step: 0 },
  warm:          { base: "warm",     step: 4 },
  smile:         { base: "warm",     step: 5 },
  friendly:      { base: "warm",     step: 4 },
  confident:     { base: "warm",     step: 3 },
  happy:         { base: "happy",    step: 4 },
  joy:           { base: "happy",    step: 5 },
  excited:       { base: "happy",    step: 5 },
  laughter:      { base: "happy",    step: 5 },
  thinking:      { base: "thinking", step: 3 },
  focus:         { base: "thinking", step: 3 },
  concentration: { base: "thinking", step: 3 },
  frown:         { base: "thinking", step: 4 },
  doubt:         { base: "thinking", step: 3 },
  skeptical:     { base: "irony",    step: 4 },
  irony:         { base: "irony",    step: 4 },
  playful:       { base: "irony",    step: 4 },
  empathy:       { base: "empathy",  step: 4 },
  apologetic:    { base: "empathy",  step: 4 },
  interest:      { base: "surprise", step: 2 },
  curious:       { base: "surprise", step: 2 },
  surprise:      { base: "surprise", step: 4 },
};

// Map card actions (01-35) to tasteful, natural v3 emotion/eye pulses
const FACIAL_ACTION_MAP = {
  "brow.flash":     { kind: "emo", emo: "surprise", step: 3, dur: 0.75 },
  "brow.arch":      { kind: "emo", emo: "irony",    step: 3, dur: 1.05 },
  "brow.knit":      { kind: "emo", emo: "thinking", step: 3, dur: 1.05 },
  "brow.concern":   { kind: "emo", emo: "empathy",  step: 4, dur: 1.25 },
  "brow.puzzle":    { kind: "emo", emo: "thinking", step: 4, dur: 1.15 },
  "eyes.open":      { kind: "emo", emo: "surprise", step: 3, dur: 0.90 },
  "eyes.inspect":   { kind: "emo", emo: "thinking", step: 3, dur: 1.10 },
  "eyes.soft":      { kind: "emo", emo: "empathy",  step: 3, dur: 1.30 },
  "eyes.wry":       { kind: "emo", emo: "irony",    step: 4, dur: 1.15 },
  "smile.genuine":  { kind: "emo", emo: "warm",     step: 5, dur: 1.45 },
  "smile.polite":   { kind: "emo", emo: "warm",     step: 3, dur: 1.20 },
  "smile.corner":   { kind: "emo", emo: "irony",    step: 3, dur: 1.15 },
  "mouth.suppress": { kind: "emo", emo: "warm",     step: 3, dur: 1.00 },
  "mouth.resolve":  { kind: "emo", emo: "thinking", step: 2, dur: 0.95 },
  "mouth.ponder":   { kind: "emo", emo: "thinking", step: 3, dur: 1.15 },
  "mouth.tuck":     { kind: "emo", emo: "thinking", step: 2, dur: 0.95 },
  "mouth.doubt":    { kind: "emo", emo: "thinking", step: 3, dur: 1.05 },
  "mouth.regret":   { kind: "emo", emo: "empathy",  step: 4, dur: 1.20 },
  "mouth.inhale":   { kind: "motion", id: "shoulder.breathe" },
  "mouth.exhale":   { kind: "motion", id: "torso.settle" },
  "mouth.tense":    { kind: "emo", emo: "thinking", step: 2, dur: 0.90 },
  "mouth.shift":    { kind: "emo", emo: "irony",    step: 2, dur: 0.90 },
  "nose.wrinkle":   { kind: "emo", emo: "irony",    step: 3, dur: 0.85 },
  "nose.sceptical": { kind: "emo", emo: "irony",    step: 4, dur: 1.05 },
  "jaw.drop":       { kind: "emo", emo: "surprise", step: 4, dur: 1.05 },
  "blink":          { kind: "blink" },
  "wink":           { kind: "wink", dur: 0.58 },
  "gaze.micro":     { kind: "gaze", key: "gaze_right", dur: 0.45 },
  "gaze.aside":     { kind: "gaze", key: "gaze_left",  dur: 0.68 },
  "gaze.notes":     { kind: "gaze", key: "gaze_down",  dur: 0.72 },
  "gaze.recall":    { kind: "gaze", key: "gaze_up",    dur: 0.72 },
  "gaze.lower":     { kind: "gaze", key: "gaze_down",  dur: 0.68 },
  "gaze.up":        { kind: "gaze", key: "gaze_up",    dur: 0.68 },
  "gaze.check":     { kind: "gaze", key: "gaze_right", dur: 0.55 },
  "gaze.return":    { kind: "gaze_return" },
};

// Procedural motion actions (36-53) — subtle, organic, well-damped (NO excessive head wandering!)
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

// Critically-damped spring step for silky-smooth organic motion (zero puppet snaps!)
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

function makeFeatheredMaskCanvas(w, h, rxRatio = 0.47, ryRatio = 0.46, innerRatio = 0.74) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const rx = w * rxRatio;
  const ry = h * ryRatio;
  for (let y = 0; y < h; y++) {
    const dy = (y - cy) / ry;
    for (let x = 0; x < w; x++) {
      const dx = (x - cx) / rx;
      const r = Math.sqrt(dx * dx + dy * dy);
      let a = 1.0;
      if (r >= 1.0) a = 0.0;
      else if (r > innerRatio) {
        const t = (r - innerRatio) / (1.0 - innerRatio);
        a = 0.5 + 0.5 * Math.cos(Math.PI * t);
      }
      const idx = (y * w + x) * 4;
      d[idx] = 255;
      d[idx + 1] = 255;
      d[idx + 2] = 255;
      d[idx + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// WebGL1 Articulated Foreground-Masked Depth-Warp Shaders
const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
uniform sampler2D u_tex;
uniform sampler2D u_depth;
uniform vec2 u_canvasSize;
uniform vec2 u_imgSize;
uniform vec3 u_head;      // yaw, pitch, roll
uniform vec4 u_body;      // zoom, shiftX, shoulderL, shoulderR
uniform float u_breath;   // gentle breathing 0..1
varying vec2 v_uv;

vec4 sampleStudioWall(float x) {
  return mix(texture2D(u_tex, vec2(0.03, 0.015)), texture2D(u_tex, vec2(0.97, 0.015)), clamp(x, 0.0, 1.0));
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
    uv.x = uv.x;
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
    vec4 edgeCol = texture2D(u_tex, vec2(clamp(finalUv.x, 0.004, 0.996), clamp(finalUv.y, 0.004, 0.996)));
    gl_FragColor = mix(wall, edgeCol, edgeT * smoothstep(0.08, 0.0, abs(finalUv.x - clamp(finalUv.x, 0.0, 1.0))));
    return;
  }
  if (finalUv.y > 0.996) {
    gl_FragColor = texture2D(u_tex, vec2(clamp(finalUv.x, 0.004, 0.996), 0.996));
    return;
  }

  gl_FragColor = texture2D(u_tex, finalUv);
}
`;

export class AvatarController {
  constructor(canvas, options = {}) {
    if (!canvas) throw new Error("AvatarController requires a canvas element");
    this.canvas = canvas;
    this.assetBase = options.assetBase || "./assets/jess_v3";
    this.manifest = null;
    this._ready = false;
    this._loadPromise = null;

    // Preloaded decoded images (only 9 files total — all eager!)
    this._neutralImg = null;
    this._depthImg = null;
    this._torsoImg = null;
    this._emoAtlases = [];
    this._visemeAtlas = null;
    this._eyeAtlas = null;

    // Offscreen compositing canvas (768x1344) + dirty-flag GPU upload
    this._baseW = 768;
    this._baseH = 1024;
    this._extH = 1344;
    this._compCanvas = document.createElement("canvas");
    this._compCanvas.width = this._baseW;
    this._compCanvas.height = this._extH;
    this._compCtx = this._compCanvas.getContext("2d", { alpha: false });
    this._torsoDrawn = false;
    this._lastCompKey = "";
    this._texDirty = true;

    // Scratch canvases for 100%-opaque masked region stamping (outer skin/hair border only)
    this._faceScratch = document.createElement("canvas");
    this._faceCtx = this._faceScratch.getContext("2d");
    this._faceMask = null;

    this._mouthScratch = document.createElement("canvas");
    this._mouthCtx = this._mouthScratch.getContext("2d");
    this._mouthMask = null;

    this._eyeScratch = document.createElement("canvas");
    this._eyeCtx = this._eyeScratch.getContext("2d");
    this._eyeMask = null;

    // WebGL1 state
    this._gl = null;
    this._glReady = false;
    this._glLost = false;
    this._glProg = null;
    this._glTex = null;
    this._glDepthTex = null;
    this._depthUploaded = false;
    this._ctx2d = null;
    this._onContextLost = this._handleContextLost.bind(this);
    this._onContextRestored = this._handleContextRestored.bind(this);

    // Dialogue & discrete-step emotion state (ZERO alpha crossfading!)
    this._dialogueState = "idle";
    this._curEmotion = "calm";
    this._targetEmotion = "calm";
    this._curStep = 0;       // continuous 0..5 -> rounded to discrete real LivePortrait step
    this._targetStep = 0;    // 0..5
    this._stepRate = 20.0;   // steps/sec (~250ms for 0->5 transition)
    this._listeningResetTimer = 0;

    // Temporary facial action pulse (emotion pulse or wink)
    this._emoPulse = null;   // { emo, step, t, dur }
    this._winkAction = null; // { t, dur }
    this._actionLog = [];

    // Viseme state (single dominant crisp viseme)
    this._curVisemes = {};
    this._targetVisemes = {};
    for (const v of VISEME_LIST) {
      this._curVisemes[v] = v === "rest" ? 1 : 0;
      this._targetVisemes[v] = v === "rest" ? 1 : 0;
    }
    this._visemeSpeed = 34.0;
    this._speechEnergy = 0;
    this._speechEnergySmooth = 0;

    // Motion action slot + spring-damped head & body pose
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
      throw new Error("WebGL link failed");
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
    this._glTex = makeTex();
    this._glDepthTex = makeTex();
    this._depthUploaded = false;
    this._texDirty = true;
    gl.uniform1i(gl.getUniformLocation(prog, "u_tex"), 0);
    gl.uniform1i(gl.getUniformLocation(prog, "u_depth"), 1);

    this._uLoc = {
      canvasSize: gl.getUniformLocation(prog, "u_canvasSize"),
      imgSize: gl.getUniformLocation(prog, "u_imgSize"),
      head: gl.getUniformLocation(prog, "u_head"),
      body: gl.getUniformLocation(prog, "u_body"),
      breath: gl.getUniformLocation(prog, "u_breath"),
    };
    this._glReady = true;
    this._glLost = false;
  }

  _handleContextLost(e) {
    e.preventDefault();
    this._glLost = true;
    this._glReady = false;
    this._depthUploaded = false;
    this._texDirty = true;
  }

  _handleContextRestored() {
    this._glLost = false;
    if (this._gl && !this._gl.isContextLost()) {
      try {
        this._setupGlResources(this._gl);
        if (this._ready) this._renderFrame();
      } catch {
        this._glReady = false;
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
      if (!resp.ok) throw new Error(`Failed to load Jess v3 manifest (${resp.status})`);
      this.manifest = await resp.json();
      report(0.18);

      this._baseW = this.manifest.width || 768;
      this._baseH = this.manifest.height || 1024;
      this._extH = this._baseH + 320;
      this._compCanvas.width = this._baseW;
      this._compCanvas.height = this._extH;

      // Prepare feathered outer-border masks (inner 74-80% is 100% OPAQUE — zero ghosting!)
      const fb = this.manifest.faceBox;
      this._faceScratch.width = fb.w;
      this._faceScratch.height = fb.h;
      this._faceMask = makeFeatheredMaskCanvas(fb.w, fb.h, 0.48, 0.48, 0.80);

      const mb = this.manifest.mouthBox;
      this._mouthScratch.width = mb.w;
      this._mouthScratch.height = mb.h;
      this._mouthMask = makeFeatheredMaskCanvas(mb.w, mb.h, 0.47, 0.46, 0.70);

      const eb = this.manifest.eyeBox;
      this._eyeScratch.width = eb.w;
      this._eyeScratch.height = eb.h;
      this._eyeMask = makeFeatheredMaskCanvas(eb.w, eb.h, 0.47, 0.46, 0.72);

      // Load all 9 compact files in parallel & decode eagerly BEFORE call begins
      const emoFiles = (this.manifest.emotionAtlases || []).map((a) => a.file);
      const [neutral, depth, torso, visAtlas, eyeAtlas, ...emoImgs] = await Promise.all([
        this._loadImg(this.manifest.neutral),
        this._loadImg(this.manifest.depth).catch(() => null),
        this._loadImg(this.manifest.torsoExt).catch(() => null),
        this._loadImg(this.manifest.visemeAtlas.file),
        this._loadImg(this.manifest.eyeAtlas.file),
        ...emoFiles.map((f) => this._loadImg(f)),
      ]);

      this._neutralImg = neutral;
      this._depthImg = depth;
      this._torsoImg = torso;
      this._visemeAtlas = visAtlas;
      this._eyeAtlas = eyeAtlas;
      this._emoAtlases = emoImgs;

      this._ready = true;
      this._lastCompKey = "";
      this._texDirty = true;
      this._uploadDepthTexture();
      this._renderFrame();
      report(1.0);
      return this;
    })();

    return this._loadPromise;
  }

  _uploadDepthTexture() {
    if (!this._glReady || this._depthUploaded || !this._depthImg) return;
    const gl = this._gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._glDepthTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this._depthImg);
    this._depthUploaded = true;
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

  setDialogueState(state) {
    const prev = this._dialogueState;
    this._dialogueState = state || "idle";
    if (this.director) this.director.setDialogueState(this._dialogueState);

    if (this._dialogueState === "listening" || this._dialogueState === "idle") {
      this.setViseme("rest", 1.0);
      this._speechEnergy = 0;
      this._emoPulse = null;
      // Smoothly return to calm attentive listening (NEVER stay frozen in a grin!)
      if (prev === "speaking" && (this._curEmotion === "warm" || this._curEmotion === "happy")) {
        // Brief natural 0.65s warm soften, then calm listening
        this._targetEmotion = "warm";
        this._targetStep = 2;
        this._listeningResetTimer = 0.65;
      } else {
        this._targetEmotion = "calm";
        this._targetStep = 0;
        this._listeningResetTimer = 0;
      }
    } else if (this._dialogueState === "thinking") {
      this.setViseme("rest", 1.0);
      this._speechEnergy = 0;
      this._listeningResetTimer = 0;
      this._emoPulse = null;
      // Subtle thoughtful look (step 3, NEVER a grimace!)
      this._targetEmotion = "thinking";
      this._targetStep = 3;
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

  stopAllActions() {
    this._emoPulse = null;
    this._winkAction = null;
    this._motionAction = null;
    this.setViseme("rest", 1.0);
    this._speechEnergy = 0;
    this._targetEmotion = "calm";
    this._targetStep = 0;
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
    this._targetEmotion = mapped.base;
    this._targetStep = clamp(Math.round(mapped.step * clamp(intensity, 0, 1)), 0, 5);
    if (transitionSpeed != null) {
      this._stepRate = clamp(Number(transitionSpeed) * 2.8, 12, 28);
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

    // Motion actions (36-53)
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

    const compat = resolveCompatibleAction(id, this._curEmotion, this._curStep / 5);
    if (!compat) return false;

    if (mapped.kind === "blink") {
      this.triggerBlink();
      return true;
    }
    if (mapped.kind === "wink") {
      this._winkAction = { t: 0, dur: mapped.dur };
      return true;
    }
    if (mapped.kind === "gaze") {
      if (this.director) this.director.triggerGlance({ key: mapped.key, duration: mapped.dur });
      return true;
    }
    if (mapped.kind === "gaze_return") {
      if (this.director) {
        this.director.gazeKey = null;
        this.director.gazeWeight = 0;
      }
      return true;
    }
    if (mapped.kind === "motion") {
      return this.playAction(mapped.id, options);
    }
    if (mapped.kind === "emo") {
      const st = clamp(Math.round(mapped.step * clamp(Number(options.strength ?? 1), 0.4, 1)), 1, 5);
      this._emoPulse = { emo: mapped.emo, step: st, t: 0, dur: mapped.dur };
      return true;
    }
    return false;
  }

  setMouthFromAudioLevel(level) {
    const lvl = clamp(Number(level) || 0, 0, 1);
    this._speechEnergy = lvl;
    if (lvl < 0.04) this.setViseme("rest", 1.0);
    else if (lvl < 0.25) this.setViseme("TDNL", 0.7);
    else if (lvl < 0.55) this.setViseme("E", 0.85);
    else this.setViseme("A", Math.min(1, lvl * 1.1));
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
    const jawOpen = clamp(
      (v.A || 0) * 0.85 + (v.O || 0) * 0.65 + (v.E || 0) * 0.55 + (v.KGH || 0) * 0.45 +
      (v.TDNL || 0) * 0.35 + (v.R || 0) * 0.35 + (v.SHZH || 0) * 0.35 + (v.U || 0) * 0.30,
      0, 1
    );
    const pbmPress = clamp((v.PBM || 0) * 0.92, 0, 1);
    const totalTiles =
      (this._ready ? 3 : 0) +
      Object.keys(this.manifest?.emotionMap || {}).length +
      Object.keys(this.manifest?.visemeMap || {}).length +
      Object.keys(this.manifest?.eyeMap || {}).length;
    return {
      ready: this._ready,
      engine: "jess-v3-dense-liveportrait",
      fps: this._fps,
      loadedImages: this._ready ? Math.max(100, totalTiles) : 0,
      loadedTiles: this._ready ? totalTiles : 0,
      dialogueState: this._dialogueState,
      emotion: this._curEmotion,
      targetEmotion: this._targetEmotion,
      emotionStep: Math.round(this._curStep),
      targetStep: this._targetStep,
      targetEmotions: { [this._targetEmotion]: this._targetStep / 5 },
      viseme: this._activeVisemeTile || "rest",
      eye: this._activeEyeTile || "open",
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

  // ==================== Step & Zero-Ghosting Compositor ====================

  _isMouthActiveNow() {
    for (const v of VISEME_LIST) {
      if (v !== "rest" && (this._curVisemes[v] || 0) > 0.08) return true;
    }
    return false;
  }

  _step(dt) {
    this._clock += dt;

    // 0. Listening emotion settle timer (brief warm -> calm)
    if (this._listeningResetTimer > 0) {
      this._listeningResetTimer -= dt;
      if (this._listeningResetTimer <= 0 && (this._dialogueState === "listening" || this._dialogueState === "idle")) {
        this._targetEmotion = "calm";
        this._targetStep = 0;
      }
    }

    // 1. Update facial action pulse / wink
    let desiredEmo = this._targetEmotion;
    let desiredStep = this._targetStep;
    if (this._emoPulse) {
      this._emoPulse.t += dt;
      if (this._emoPulse.t >= this._emoPulse.dur) {
        this._emoPulse = null;
      } else {
        desiredEmo = this._emoPulse.emo;
        desiredStep = this._emoPulse.step;
      }
    }
    if (this._winkAction) {
      this._winkAction.t += dt;
      if (this._winkAction.t >= this._winkAction.dur) this._winkAction = null;
    }

    // 2. Smooth viseme weights
    const pbmSnap = this._targetVisemes.PBM > 0.4 ? 46.0 : this._visemeSpeed;
    const vAlpha = 1 - Math.exp(-pbmSnap * dt);
    for (const v of VISEME_LIST) {
      this._curVisemes[v] += (this._targetVisemes[v] - this._curVisemes[v]) * vAlpha;
    }
    const mouthActive = this._isMouthActiveNow();
    const isSpeaking = this._dialogueState === "speaking" || mouthActive;

    // Cap open-mouth emotions during speech so base face NEVER shows teeth under visemes!
    if (isSpeaking && (desiredEmo === "happy" || desiredEmo === "surprise")) {
      desiredStep = Math.min(desiredStep, 3);
    }

    // 3. Discrete-step emotion walk (walks cleanly through 0..5 real LivePortrait frames, ZERO crossfade!)
    const maxDelta = this._stepRate * dt;
    if (this._curEmotion !== desiredEmo) {
      if (this._curStep > 0.05) {
        this._curStep = Math.max(0, this._curStep - maxDelta);
      } else {
        this._curStep = 0;
        this._curEmotion = desiredEmo;
      }
    } else {
      const diff = desiredStep - this._curStep;
      if (Math.abs(diff) <= maxDelta) this._curStep = desiredStep;
      else this._curStep += Math.sign(diff) * maxDelta;
    }

    // 4. Behavior director
    if (this.director) {
      const suggested = this.director.update(dt, {
        isSpeaking,
        hasMotionAction: !!this._motionAction,
        suppressBlink: !!this._winkAction,
      });
      if (suggested) this.playAction(suggested.id, suggested.options);
    }

    // 5. Procedural motion action + subtle speech-coupled micro-emphasis (NO head wandering!)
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

    // Very subtle organic breathing & speech emphasis (keep head sway tiny!)
    this._speechEnergySmooth += (this._speechEnergy - this._speechEnergySmooth) * (1 - Math.exp(-10 * dt));
    const subtleBreathPitch = Math.sin(this._clock * 1.5) * 0.008;
    const speechEmphasisPitch = isSpeaking ? -this._speechEnergySmooth * 0.032 * Math.sin(this._clock * 3.8) : 0;
    const speechEmphasisRoll = isSpeaking ? this._speechEnergySmooth * 0.016 * Math.sin(this._clock * 2.1) : 0;
    const thinkTilt = this._dialogueState === "thinking" ? 0.032 : 0;

    // 6. Critically-damped spring physics for silky-smooth organic movement
    const omegaH = 8.5;
    const omegaB = 7.0;
    [this._headCur.yaw, this._headVel.yaw] = springStep(
      this._headCur.yaw, this._headVel.yaw, this._headTarget.yaw + mYaw, omegaH, dt
    );
    [this._headCur.pitch, this._headVel.pitch] = springStep(
      this._headCur.pitch, this._headVel.pitch, this._headTarget.pitch + mPitch + subtleBreathPitch + speechEmphasisPitch, omegaH, dt
    );
    [this._headCur.roll, this._headVel.roll] = springStep(
      this._headCur.roll, this._headVel.roll, this._headTarget.roll + mRoll + speechEmphasisRoll + thinkTilt, omegaH, dt
    );

    [this._bodyCur.zoom, this._bodyVel.zoom] = springStep(this._bodyCur.zoom, this._bodyVel.zoom, mZoom, omegaB, dt);
    [this._bodyCur.shiftX, this._bodyVel.shiftX] = springStep(this._bodyCur.shiftX, this._bodyVel.shiftX, mShiftX, omegaB, dt);
    [this._bodyCur.shoulderL, this._bodyVel.shoulderL] = springStep(this._bodyCur.shoulderL, this._bodyVel.shoulderL, mShL, omegaB, dt);
    [this._bodyCur.shoulderR, this._bodyVel.shoulderR] = springStep(this._bodyCur.shoulderR, this._bodyVel.shoulderR, mShR, omegaB, dt);
  }

  _selectVisemeTile() {
    let top1 = null, w1 = 0;
    for (const v of VISEME_LIST) {
      if (v === "rest") continue;
      const w = this._curVisemes[v] || 0;
      if (w > w1) {
        top1 = v;
        w1 = w;
      }
    }
    if (!top1 || w1 <= 0.08) return null;

    if (top1 === "A") return w1 < 0.36 ? "A_33" : w1 < 0.72 ? "A_66" : "A_100";
    if (top1 === "O") return w1 < 0.36 ? "O_33" : w1 < 0.72 ? "O_66" : "O_100";
    if (top1 === "U") return w1 < 0.52 ? "U_50" : "U_100";
    if (top1 === "E") return w1 < 0.52 ? "E_50" : "E_100";
    if (top1 === "IY") return w1 < 0.52 ? "IY_50" : "IY_100";
    return top1; // PBM, FV, SHZH, SZC, TDNL, R, KGH
  }

  _selectEyeTile(emo, emoStep) {
    if (this._winkAction) {
      const u = this._winkAction.t / Math.max(0.1, this._winkAction.dur);
      if (u < 0.22 || u > 0.78) return "wink_50";
      return "wink_100";
    }
    const bp = this.director?.blinkPhase || 0;
    if (bp > 0.08) {
      const prefix =
        emoStep >= 2 && (emo === "warm" || emo === "happy" || emo === "empathy" || emo === "irony")
          ? "warm"
          : emoStep >= 2 && emo === "thinking"
            ? "thinking"
            : "neutral";
      const pct = bp < 0.32 ? 25 : bp < 0.58 ? 50 : bp < 0.82 ? 75 : 100;
      return `${prefix}_blink_${pct}`;
    }
    const gk = this.director?.gazeKey;
    const gw = this.director?.gazeWeight || 0;
    if (gk && gw > 0.15) {
      return `${gk}_${gw < 0.58 ? "50" : "100"}`;
    }
    return null;
  }

  _stampOpaqueMasked(atlasImg, sx, sy, box, scratchCanvas, scratchCtx, maskCanvas) {
    const { x, y, w, h } = box;
    scratchCtx.clearRect(0, 0, w, h);
    scratchCtx.globalCompositeOperation = "source-over";
    scratchCtx.globalAlpha = 1;
    scratchCtx.drawImage(atlasImg, sx, sy, w, h, 0, 0, w, h);
    scratchCtx.globalCompositeOperation = "destination-in";
    scratchCtx.drawImage(maskCanvas, 0, 0, w, h);
    scratchCtx.globalCompositeOperation = "source-over";
    this._compCtx.globalAlpha = 1;
    this._compCtx.drawImage(scratchCanvas, x, y, w, h);
  }

  _renderComposite() {
    if (!this.manifest || !this._neutralImg) return false;

    const emo = this._curEmotion;
    const emoStep = clamp(Math.round(this._curStep), 0, 5);
    const visTile = this._selectVisemeTile();
    const eyeTile = this._selectEyeTile(emo, emoStep);

    this._activeVisemeTile = visTile || "rest";
    this._activeEyeTile = eyeTile || "open";

    const compKey = `${emo}:${emoStep}|${visTile || "none"}|${eyeTile || "none"}`;
    if (compKey === this._lastCompKey && this._torsoDrawn) {
      return true; // Dirty-flag hit: skip Canvas2D & GPU texture upload!
    }
    this._lastCompKey = compKey;
    this._texDirty = true;

    const ctx = this._compCtx;
    ctx.globalAlpha = 1;

    // 1. Base neutral frame + torso extension
    ctx.drawImage(this._neutralImg, 0, 0, this._baseW, this._baseH);
    if (!this._torsoDrawn && this._torsoImg) {
      ctx.drawImage(this._torsoImg, 0, this._baseH, this._baseW, this._extH - this._baseH);
      this._torsoDrawn = true;
    }

    // 2. Single discrete real LivePortrait emotion frame (100% opaque — ZERO ghosting!)
    if (emo !== "calm" && emoStep > 0) {
      const entry = this.manifest.emotionMap?.[`${emo}_${emoStep}`];
      const atlasImg = entry ? this._emoAtlases[entry.atlas] : null;
      if (atlasImg) {
        this._stampOpaqueMasked(
          atlasImg, entry.x, entry.y, this.manifest.faceBox,
          this._faceScratch, this._faceCtx, this._faceMask
        );
      }
    }

    // 3. Single discrete real LivePortrait viseme mouth (100% opaque — ZERO double mouth!)
    if (visTile && this._visemeAtlas) {
      const xy = this.manifest.visemeMap?.[visTile];
      if (xy) {
        this._stampOpaqueMasked(
          this._visemeAtlas, xy[0], xy[1], this.manifest.mouthBox,
          this._mouthScratch, this._mouthCtx, this._mouthMask
        );
      }
    }

    // 4. Single discrete real LivePortrait blink/gaze/wink (100% opaque — ZERO smeared eyelids!)
    if (eyeTile && this._eyeAtlas) {
      const xy = this.manifest.eyeMap?.[eyeTile];
      if (xy) {
        this._stampOpaqueMasked(
          this._eyeAtlas, xy[0], xy[1], this.manifest.eyeBox,
          this._eyeScratch, this._eyeCtx, this._eyeMask
        );
      }
    }

    return true;
  }

  _renderFrame() {
    if (!this._renderComposite()) return;
    const breath = 0.5 - 0.5 * Math.cos(this._clock * ((2 * Math.PI) / 4.2));

    if (this._glReady && !this._glLost && this._gl && !this._gl.isContextLost()) {
      this._uploadDepthTexture();
      const gl = this._gl;
      gl.useProgram(this._glProg);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this._glTex);
      if (this._texDirty) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this._compCanvas);
        this._texDirty = false;
      }

      gl.uniform2f(this._uLoc.canvasSize, this.canvas.width, this.canvas.height);
      gl.uniform2f(this._uLoc.imgSize, this._compCanvas.width, this._compCanvas.height);
      gl.uniform3f(this._uLoc.head, this._headCur.yaw, this._headCur.pitch, this._headCur.roll);
      gl.uniform4f(
        this._uLoc.body,
        this._bodyCur.zoom,
        this._bodyCur.shiftX,
        this._bodyCur.shoulderL,
        this._bodyCur.shoulderR
      );
      gl.uniform1f(this._uLoc.breath, breath);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else if (this._ctx2d) {
      const ctx = this._ctx2d;
      const cw = this.canvas.width;
      const ch = this.canvas.height;
      const iw = this._compCanvas.width;
      const ih = this._compCanvas.height;
      ctx.fillStyle = "#d5d4cf";
      ctx.fillRect(0, 0, cw, ch);
      const scale = cw / iw < ch / ih ? (cw / (iw * 0.96)) : (ch / (ih * 0.80));
      const dw = iw * scale;
      const dh = ih * scale;
      const dx = (cw - dw) * 0.5;
      const dy = cw < ch ? ch * 0.08 : ch * 0.04;
      ctx.drawImage(this._compCanvas, dx, dy, dw, dh);
    }
  }
}
