/**
 * JESS Live Avatar Runtime v2.3 (Drop-in AvatarController for avatar-app)
 * - Photorealistic LivePortrait neural expression frames + 4x15 conversational Russian visemes (with A_50/O_50)
 * - Region-cropped facial actions (01-35) that combine cleanly with the active emotion (never wipe out emotions)
 * - Per-emotion blink & gaze patches with monotonic flicker-free blinks and exact per-frame anchor alignment
 * - Articulated 3-channel foreground-masked WebGL warp for all 18 head, torso & shoulder actions (36-53)
 * - Concurrent facial + motion action slots, smooth crossfade on mid-action replacement, stale async load guard
 * - Natural video-call framing on phone (390x844, both shoulders visible via seamless torso_ext) and desktop
 * - Bounded LRU decoded image cache + compressed Blob prefetch (<65 MB decoded RAM on iPhone) & WebGL context recovery
 */

import { BehaviorDirector, OUT_OF_SPEECH_ONLY, MOTION_ACTIONS, ACTION_ALIASES, resolveCompatibleAction } from "./behavior_director.js?v=20261227h";

const ASSET_VERSION = "20261227h";
const BASE_EMOTIONS = ["calm", "irony", "laughter", "concentration", "empathy", "surprise"];

const VISEME_LIST = [
  "rest", "PBM", "A", "O", "U", "E", "IY", "FV", "SHZH", "SZC", "TDNL", "R", "KGH",
];

// Map displayed base emotion -> viseme family (so _activeFamily always follows the DISPLAYED emotion)
const BASE_EMOTION_FAMILY = {
  calm: "neutral",
  irony: "irony",
  laughter: "warm",
  concentration: "serious",
  empathy: "serious",
  surprise: "neutral",
};

// Map all 16 avatar-app emotions + 6 card emotions -> { base, gain, family }
const EMOTION_MAP = {
  // 6 Card Emotions
  calm:          { base: "calm",          gain: 1.0,  family: "neutral" },
  irony:         { base: "irony",         gain: 1.0,  family: "irony" },
  laughter:      { base: "laughter",      gain: 1.0,  family: "warm" },
  concentration: { base: "concentration", gain: 1.0,  family: "serious" },
  empathy:       { base: "empathy",       gain: 1.0,  family: "serious" },
  surprise:      { base: "surprise",      gain: 1.0,  family: "neutral" },
  // 16 avatar-app VALID_EMOTIONS
  neutral:       { base: "calm",          gain: 1.0,  family: "neutral" },
  warm:          { base: "empathy",       gain: 0.72, family: "warm" },
  smile:         { base: "laughter",      gain: 0.55, family: "warm" },
  joy:           { base: "laughter",      gain: 0.92, family: "warm" },
  excited:       { base: "laughter",      gain: 1.0,  family: "warm" },
  playful:       { base: "irony",         gain: 0.95, family: "irony" },
  interest:      { base: "surprise",      gain: 0.45, family: "neutral" },
  skeptical:     { base: "irony",         gain: 0.90, family: "irony" },
  frown:         { base: "concentration", gain: 0.95, family: "serious" },
  doubt:         { base: "concentration", gain: 0.72, family: "serious" },
  thinking:      { base: "concentration", gain: 0.78, family: "serious" },
  apologetic:    { base: "empathy",       gain: 0.90, family: "serious" },
  confident:     { base: "calm",          gain: 0.95, family: "warm" },
  focus:         { base: "concentration", gain: 0.92, family: "serious" },
};

// Common actions preloaded during load() so there is zero lazy-load flicker during calls
const PRELOAD_ACTIONS = [
  "brow.flash", "brow.arch", "brow.knit", "brow.concern", "brow.puzzle",
  "eyes.open", "eyes.inspect", "eyes.soft", "eyes.wry",
  "smile.genuine", "smile.polite", "smile.corner",
  "mouth.ponder", "mouth.doubt", "mouth.tuck", "mouth.tense",
  "nose.wrinkle", "nose.sceptical",
  "gaze.micro", "gaze.aside", "gaze.notes", "gaze.recall", "gaze.up", "gaze.check", "wink",
];

const MAX_DECODED_FULL = 14;    // 14 * 3.15 MB = ~44 MB max full frames
const MAX_PATCH_BYTES = 42 * 1024 * 1024;
const MAX_DECODED_PATCHES = 160; // tiny region/eye/viseme patches (~0.3 MB each)

// Articulated, clearly readable motion curves for all 18 head, torso & shoulder actions (36-53)
function evalMotionAction(id, u, sideSign = 1) {
  const s = Math.sin(u * Math.PI);
  const s2 = Math.sin(u * Math.PI * 2);
  const rawEase = u < 0.22 ? u / 0.22 : u > 0.72 ? (1 - u) / 0.28 : 1.0;
  const ease = rawEase * rawEase * (3 - 2 * rawEase);
  const out = { yaw: 0, pitch: 0, roll: 0, zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };

  switch (id) {
    case "head.nod":
      out.pitch = -0.34 * Math.sin(Math.min(1, u * 1.12) * Math.PI);
      out.zoom = 0.022 * s;
      break;
    case "head.confirm": {
      const n1 = u < 0.48 ? Math.sin((u / 0.48) * Math.PI) : 0;
      const n2 = u >= 0.44 ? Math.sin(((u - 0.44) / 0.56) * Math.PI) * 0.80 : 0;
      out.pitch = -0.30 * (n1 + n2);
      out.zoom = 0.018 * (n1 + n2);
      break;
    }
    case "head.no":
      out.yaw = 0.34 * Math.sin(u * Math.PI * 2.5) * (1 - u * 0.25);
      out.roll = -0.045 * Math.sin(u * Math.PI * 2.5) * (1 - u * 0.25);
      break;
    case "head.tilt":
      out.roll = 0.165 * sideSign * ease;
      out.pitch = 0.03 * ease;
      out.shiftX = 0.012 * sideSign * ease;
      break;
    case "head.turn":
      out.yaw = 0.38 * sideSign * ease;
      out.roll = 0.04 * sideSign * ease;
      break;
    case "head.lift":
      out.pitch = 0.32 * ease;
      out.zoom = -0.015 * ease;
      break;
    case "head.recoil":
      out.pitch = 0.24 * s;
      out.zoom = -0.072 * s;
      out.shoulderL = 0.35 * s;
      out.shoulderR = 0.35 * s;
      break;
    case "head.bow":
      out.pitch = -0.46 * ease;
      out.zoom = 0.032 * ease;
      out.shoulderL = -0.14 * ease;
      out.shoulderR = -0.14 * ease;
      break;
    case "head.punctuate":
      out.pitch = -0.28 * Math.sin(u * Math.PI);
      out.zoom = 0.038 * s;
      break;
    case "head.weigh":
      out.roll = 0.155 * s2;
      out.yaw = 0.10 * s2;
      break;
    case "torso.engage":
      out.zoom = 0.105 * ease;
      out.pitch = -0.08 * ease;
      break;
    case "torso.settle":
      out.zoom = -0.072 * ease;
      out.shoulderL = -0.42 * ease;
      out.shoulderR = -0.42 * ease;
      break;
    case "torso.shift":
      out.shiftX = 0.056 * sideSign * ease;
      out.roll = -0.048 * sideSign * ease;
      break;
    case "torso.address":
      out.yaw = 0.28 * sideSign * ease;
      out.shiftX = 0.038 * sideSign * ease;
      out.zoom = 0.035 * ease;
      break;
    case "shoulder.shrug":
      out.shoulderL = 0.92 * ease;
      out.shoulderR = 0.92 * ease;
      out.roll = 0.065 * sideSign * ease;
      out.pitch = -0.06 * ease;
      break;
    case "shoulder.one":
      if (sideSign > 0) out.shoulderR = 0.96 * ease;
      else out.shoulderL = 0.96 * ease;
      out.roll = 0.085 * sideSign * ease;
      break;
    case "shoulder.breathe":
      out.shoulderL = 0.42 * s;
      out.shoulderR = 0.42 * s;
      out.zoom = 0.028 * s;
      out.pitch = 0.03 * s;
      break;
    case "shoulder.guard":
      out.shoulderL = 0.78 * ease;
      out.shoulderR = 0.78 * ease;
      out.pitch = -0.14 * ease;
      out.zoom = -0.042 * ease;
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

function makeFeatheredMaskCanvas(w, h, rxRatio = 0.44, ryRatio = 0.43, innerRatio = 0.58) {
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
// u_depth channels: R = 3D face depth, G = person silhouette mask (0=wall, 1=Jess), B = head-vs-torso mask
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

  // Natural video-call framing for both portrait phones (390x844) and desktop screens:
  // Keeps head, neck, and BOTH shoulders clearly visible with clean studio headroom!
  if (cAsp < 0.60) {
    // Portrait phone: show ~96% of image width so both shoulders fit comfortably inside 390px
    float scaleX = 0.96;
    float scaleY = scaleX * (iAsp / max(0.25, cAsp));
    uv.x = (uv.x - 0.5) * scaleX + 0.5;
    // Place hair crown (~0.03) cleanly below top status bar (~12% from top)
    uv.y = uv.y * scaleY - 0.105;
  } else if (cAsp < 0.90) {
    // Centered desktop call panel or tablet: fill the panel with the portrait.
    float scaleX = 1.0;
    float scaleY = scaleX * (iAsp / cAsp);
    uv.x = uv.x;
    uv.y = uv.y * scaleY - 0.025;
  } else {
    // Wide canvas fallback.
    float scaleY = 0.80;
    float scaleX = scaleY * (cAsp / iAsp);
    uv.x = (uv.x - 0.5) * scaleX + 0.5;
    uv.y = uv.y * scaleY - 0.045;
  }

  // Torso engage/settle zoom around upper chest/face pivot
  float zoom = 1.0 + u_body.x + u_breath * 0.005;
  vec2 zoomPivot = vec2(0.5, 0.34);
  uv = (uv - zoomPivot) / zoom + zoomPivot;

  // Read 3-channel articulated depth map (R=depth, G=fg silhouette, B=headPart)
  vec2 dUv = clamp(uv, 0.002, 0.998);
  vec3 dmap = texture2D(u_depth, dUv).rgb;
  float depth = dmap.r;
  float headPart = dmap.b;
  float torsoPart = 1.0 - headPart;

  // Smooth lateral torso shift (whole upper body shifts smoothly with uniform studio wall -> zero silhouette clipping!)
  float bodyShiftX = -u_body.y * (0.48 + 0.52 * torsoPart);

  // Articulated independent left/right shoulder lift & gentle breathing (spatial mask so shoulders lift cleanly into studio wall!)
  float leftSh = exp(-pow((uv.x - 0.20) / 0.28, 2.0));
  float rightSh = exp(-pow((uv.x - 0.80) / 0.28, 2.0));
  float shWeight = smoothstep(0.42, 0.58, uv.y) * smoothstep(0.99, 0.82, uv.y);
  float shLift = (u_body.z * leftSh + u_body.w * rightSh) * 0.056 * shWeight
               + u_breath * 0.0055 * (0.5 + 0.5 * (leftSh + rightSh)) * shWeight;
  // Subtle inward shoulder hunch when shoulders lift (shrug / guard)
  float shHunchX = (uv.x - 0.5) * (u_body.z * leftSh + u_body.w * rightSh) * 0.068 * shWeight;

  vec2 warpedUv = uv + vec2(bodyShiftX + shHunchX, shLift);

  // Articulated rigid head rotation (roll) around neck pivot (0.50, 0.50 in 768x1344)
  // Using pure spatial headPart so hair rotates freely across the uniform studio wall with ZERO jagged edges!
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

  // Properly scaled 3D head yaw & pitch (rigid head translation + 3D depth parallax)
  vec2 headMove = vec2(
    -u_head.x * (0.062 + 0.052 * depth) * headPart,
    u_head.y * (0.072 + 0.036 * depth) * headPart
  );
  vec2 finalUv = warpedUv + headMove;

  // Clean studio wall above hair crown
  if (finalUv.y < 0.002) {
    gl_FragColor = sampleStudioWall(v_uv.x);
    return;
  }
  // Seamless studio wings on wide desktop screens (x < 0 or x > 1)
  if (finalUv.x < 0.003 || finalUv.x > 0.997) {
    vec4 wall = sampleStudioWall(finalUv.x < 0.5 ? 0.02 : 0.98);
    float edgeT = smoothstep(0.56, 0.70, finalUv.y);
    vec4 edgeCol = texture2D(u_tex, vec2(clamp(finalUv.x, 0.004, 0.996), clamp(finalUv.y, 0.004, 0.996)));
    gl_FragColor = mix(wall, edgeCol, edgeT * smoothstep(0.08, 0.0, abs(finalUv.x - clamp(finalUv.x, 0.0, 1.0))));
    return;
  }
  // Seamless dark charcoal shirt extension below y=1.0
  if (finalUv.y > 0.996) {
    gl_FragColor = texture2D(u_tex, vec2(clamp(finalUv.x, 0.004, 0.996), 0.996));
    return;
  }

  gl_FragColor = texture2D(u_tex, finalUv);
}
`;

export class AvatarController {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.options = options;
    this.assetBase = (options.assetBase || "./assets/jess").replace(/\/$/, "");
    this.manifest = null;

    // Bounded LRU decoded image caches + compressed Blob prefetch cache
    this._blobs = new Map();        // relPath -> Blob (tiny compressed WebP, ~2.6 MB total)
    this._fullImages = new Map();   // LRU: relPath -> HTMLImageElement (max MAX_DECODED_FULL)
    this._patchImages = new Map();  // LRU: relPath -> HTMLImageElement (max MAX_DECODED_PATCHES)
    this._pendingLoads = new Map();
    this._objectUrls = new Map();
    this.actionLog = [];
    this._pendingFacial = false;
    this._deferredSpeechAction = null;
    this._loadPromise = null;
    this._ready = false;
    this._torsoDrawn = false;

    // Offscreen compositor canvas (768x1344: top 1024 is live face/head, bottom 320 is seamless torso_ext)
    this._baseW = 768;
    this._baseH = 1024;
    this._extH = 1344;
    this._compCanvas = document.createElement("canvas");
    this._compCanvas.width = this._baseW;
    this._compCanvas.height = this._extH;
    this._compCtx = this._compCanvas.getContext("2d", { alpha: false });

    // Scratch canvases for feathered mouth, eye, and action region patches
    this._mouthScratch = document.createElement("canvas");
    this._mouthCtx = this._mouthScratch.getContext("2d");
    this._mouthMask = null;

    this._eyeScratch = document.createElement("canvas");
    this._eyeCtx = this._eyeScratch.getContext("2d");
    this._eyeMask = null;

    this._regionScratches = {};
    this._regionMasks = {};

    // WebGL1 state + context-loss recovery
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

    // Dialogue & animation state
    this._dialogueState = "idle";
    this._curEmotion = "calm";
    this._targetEmotion = "calm";
    this._targetEmotionRaw = "neutral";
    this._curEmotionIntensity = 1.0;
    this._targetEmotionIntensity = 1.0;
    this._emotionSpeed = 6.5;
    this._activeFamily = "neutral"; // follows DISPLAYED emotion (_curEmotion)
    this._speechCapBlend = 0.0;     // smooth 0..1 cap for laughter/surprise during speech

    // Visemes
    this._curVisemes = {};
    this._targetVisemes = {};
    for (const v of VISEME_LIST) {
      this._curVisemes[v] = v === "rest" ? 1 : 0;
      this._targetVisemes[v] = v === "rest" ? 1 : 0;
    }
    this._visemeSpeed = 32.0;

    // Concurrent action slots: 1 facial (01-35) + 1 motion (36-53), with crossfade & stale token guard
    this._facialAction = null;
    this._prevFacialAction = null;
    this._facialToken = 0;
    this._motionAction = null;
    this._lastActionId = null;

    // Head & body pose targets (smoothed)
    this._headTarget = { yaw: 0, pitch: 0, roll: 0 };
    this._headCur = { yaw: 0, pitch: 0, roll: 0 };
    this._bodyCur = { zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };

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

  _isFullFrame(relPath) {
    return typeof relPath === "string" && (relPath.startsWith("frames/") || relPath === "depth.webp" || relPath === "torso_ext.webp");
  }

  _initRenderer() {
    this.canvas.removeEventListener("webglcontextlost", this._onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this._onContextRestored);
    this.canvas.addEventListener("webglcontextlost", this._onContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this._onContextRestored, false);

    try {
      const gl = this.canvas.getContext("webgl", {
        alpha: false,
        antialias: true,
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance",
      });
      if (gl && !gl.isContextLost()) {
        this._setupGlResources(gl);
        return;
      }
    } catch {
      // Fallback to Canvas2D
    }
    this._glReady = false;
    if (!this._ctx2d) {
      this._ctx2d = this.canvas.getContext("2d", { alpha: false });
    }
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

  // ==================== Asset Loader with Bounded LRU + Blob Prefetch ====================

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
      report(0.05);
      const resp = await fetch(this._assetUrl("manifest.json"));
      if (!resp.ok) throw new Error(`Failed to load Jess manifest (${resp.status})`);
      this.manifest = await resp.json();
      report(0.15);

      this._baseW = this.manifest.width || 768;
      this._baseH = this.manifest.height || 1024;
      this._extH = this.manifest.extHeight || this._baseH;
      this._compCanvas.width = this._baseW;
      this._compCanvas.height = this._extH;

      if (this.manifest.visemeBox) {
        this._mouthScratch.width = this.manifest.visemeBox.w;
        this._mouthScratch.height = this.manifest.visemeBox.h;
        this._mouthMask = makeFeatheredMaskCanvas(
          this.manifest.visemeBox.w,
          this.manifest.visemeBox.h,
          0.44,
          0.43,
          0.58
        );
      }
      if (this.manifest.eyeBox) {
        this._eyeScratch.width = this.manifest.eyeBox.w;
        this._eyeScratch.height = this.manifest.eyeBox.h;
        this._eyeMask = makeFeatheredMaskCanvas(
          this.manifest.eyeBox.w,
          this.manifest.eyeBox.h,
          0.45,
          0.44,
          0.56
        );
      }
      if (this.manifest.regionBoxes) {
        for (const [rKey, rBox] of Object.entries(this.manifest.regionBoxes)) {
          const sc = document.createElement("canvas");
          sc.width = rBox.w;
          sc.height = rBox.h;
          this._regionScratches[rKey] = { canvas: sc, ctx: sc.getContext("2d") };
          const inner = rKey === "full" ? 0.72 : rKey === "upper" ? 0.56 : rKey === "lower" ? 0.58 : 0.62;
          this._regionMasks[rKey] = makeFeatheredMaskCanvas(
            rBox.w, rBox.h,
            rKey === "full" ? 0.48 : 0.46,
            rKey === "full" ? 0.49 : 0.45,
            inner
          );
        }
      }

      // Stage 1: Critical core (neutral + depth + torso_ext + calm)
      await Promise.all([
        this._loadImage(this.manifest.neutral),
        this._loadImage(this.manifest.depth),
        this.manifest.torsoExt ? this._loadImage(this.manifest.torsoExt) : null,
        this.manifest.emotions?.calm?.full ? this._loadImage(this.manifest.emotions.calm.full) : null,
      ]);
      this._drawTorsoExtension();
      this._ready = true;
      this._renderFrame();
      report(0.35);

      // Stage 2: Decode emotions + eyes + visemes (small footprint!) and prefetch compressed blobs
      const decodePaths = [];
      for (const emo of BASE_EMOTIONS) {
        const entry = this.manifest.emotions?.[emo];
        if (entry?.full) decodePaths.push(entry.full);
        if (entry?.mid) decodePaths.push(entry.mid);
      }
      // Decode pinned visemes and current eyes first; other emotions' eyes load on demand.
      if (this.manifest.visemes) {
        for (const famMap of Object.values(this.manifest.visemes)) {
          for (const rel of Object.values(famMap)) decodePaths.push(rel);
        }
      }
      if (this.manifest.eyesByEmotion) {
        for (const e of new Set([this._curEmotion, this._targetEmotion, "neutral"])) {
          for (const rel of Object.values(this.manifest.eyesByEmotion[e] || {})) decodePaths.push(rel);
        }
      } else if (this.manifest.eyes) {
        for (const rel of Object.values(this.manifest.eyes)) decodePaths.push(rel);
      }

      const uniqueStage2 = [...new Set(decodePaths)];
      let done = 0;
      const batchSize = 14;
      for (let i = 0; i < uniqueStage2.length; i += batchSize) {
        const batch = uniqueStage2.slice(i, i + batchSize);
        await Promise.all(batch.map((p) => this._loadImage(p).catch(() => null)));
        done += batch.length;
        report(0.35 + 0.50 * (done / Math.max(1, uniqueStage2.length)));
      }

      // Stage 3: Preload common region-cropped actions + prefetch remaining action blobs (tiny compressed WebPs)
      const commonActPaths = [];
      for (const aid of PRELOAD_ACTIONS) {
        const a = this.manifest.actions?.[aid];
        if (a?.frame) commonActPaths.push(a.frame);
        if (a?.frameMid) commonActPaths.push(a.frameMid);
      }
      const uniqueAct = [...new Set(commonActPaths)];
      for (let i = 0; i < uniqueAct.length; i += 12) {
        await Promise.all(uniqueAct.slice(i, i + 12).map((p) => this._loadImage(p).catch(() => null)));
      }

      // Fetch compressed full-face variants; decode them only when an action needs them.
      const fullCommon = Object.values(this.manifest.actions || {})
        .flatMap((a) => [a.fullFace, a.fullFaceMid, a.fullFaceAlt, a.fullFaceAltMid])
        .filter(Boolean);

      // Prefetch compressed blobs for any remaining facial action variants in background
      const blobPaths = [];
      for (const a of Object.values(this.manifest.actions || {})) {
        for (const k of ["frame", "frameMid", "frameAlt", "frameAltMid"]) {
          if (a[k] && !this._patchImages.has(a[k]) && !this._blobs.has(a[k])) {
            blobPaths.push(a[k]);
          }
        }
      }
      Promise.all(
        [...new Set(blobPaths)].map((p) => this._prefetchBlob(p).catch(() => null))
      ).then(async () => {
        for (let i = 0; i < fullCommon.length; i += 6) {
          await Promise.all(fullCommon.slice(i, i + 6).map((p) => this._prefetchBlob(p).catch(() => null)));
        }
      }).catch(() => {});

      report(1.0);
      this._renderFrame();
      return this;
    })();

    return this._loadPromise;
  }

  _drawTorsoExtension() {
    if (!this.manifest?.torsoExt || this._extH <= this._baseH) return;
    const extImg = this._getCachedImg(this.manifest.torsoExt);
    if (!extImg) return;
    this._compCtx.globalAlpha = 1;
    this._compCtx.drawImage(extImg, 0, this._baseH, this._baseW, this._extH - this._baseH);
    this._torsoDrawn = true;
  }

  async _prefetchBlob(relPath) {
    if (!relPath || this._blobs.has(relPath)) return this._blobs.get(relPath) || null;
    const resp = await fetch(this._assetUrl(relPath));
    if (!resp.ok) return null;
    const blob = await resp.blob();
    this._blobs.set(relPath, blob);
    return blob;
  }

  _getCachedImg(relPath) {
    if (!relPath) return null;
    const isFull = this._isFullFrame(relPath);
    const map = isFull ? this._fullImages : this._patchImages;
    const img = map.get(relPath);
    if (img) {
      // Touch LRU
      map.delete(relPath);
      map.set(relPath, img);
      return img;
    }
    return null;
  }

  _pinnedPatches() {
    const m = this.manifest;
    const pinned = new Set();
    if (!m) return pinned;
    for (const fam of Object.values(m.visemes || {})) {
      for (const p of Object.values(fam)) if (p) pinned.add(p);
    }
    for (const e of new Set([this._curEmotion, this._targetEmotion])) {
      for (const p of Object.values(m.eyesByEmotion?.[e] || {})) if (p) pinned.add(p);
    }
    // Keep neutral blink frames as a fallback during emotion transitions.
    if (m.eyes?.blink_half) pinned.add(m.eyes.blink_half);
    if (m.eyes?.blink_full) pinned.add(m.eyes.blink_full);
    for (const fa of [this._facialAction, this._prevFacialAction]) {
      if (!fa) continue;
      for (const p of [fa.framePath, fa.frameMidPath, fa.fullPath, fa.fullMidPath]) if (p) pinned.add(p);
    }
    for (const p of this._pendingActionPaths || []) pinned.add(p);
    return pinned;
  }

  _preloadEmotionEyes(emotion) {
    const set = this.manifest?.eyesByEmotion?.[emotion];
    if (!set) return;
    for (const p of Object.values(set)) {
      if (p && !this._patchImages.has(p)) this._loadImage(p).catch(() => {});
    }
  }

  _putCachedImg(relPath, img) {
    const isFull = this._isFullFrame(relPath);
    const map = isFull ? this._fullImages : this._patchImages;
    const limit = isFull ? MAX_DECODED_FULL : MAX_DECODED_PATCHES;
    if (map.has(relPath)) map.delete(relPath);
    map.set(relPath, img);

    const pinned = isFull
      ? new Set([this.manifest?.neutral, this.manifest?.depth, this.manifest?.torsoExt])
      : this._pinnedPatches();
    pinned.add(relPath);
    const decodedBytes = (img) => (img?.naturalWidth || img?.width || 0) * (img?.naturalHeight || img?.height || 0) * 4;
    let bytes = 0;
    if (!isFull) for (const value of map.values()) bytes += decodedBytes(value);
    while (map.size > limit || (!isFull && bytes > MAX_PATCH_BYTES)) {
      let evicted = false;
      for (const key of map.keys()) {
        if (!pinned.has(key)) {
          if (!isFull) bytes -= decodedBytes(map.get(key));
          map.delete(key);
          evicted = true;
          break;
        }
      }
      if (!evicted) break;
    }
  }

  _loadImage(relPath) {
    if (!relPath) return Promise.resolve(null);
    const cached = this._getCachedImg(relPath);
    if (cached) return Promise.resolve(cached);
    if (this._pendingLoads.has(relPath)) return this._pendingLoads.get(relPath);

    const p = (async () => {
      try {
        let blob = this._blobs.get(relPath);
        if (!blob) {
          const resp = await fetch(this._assetUrl(relPath));
          if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${relPath}`);
          blob = await resp.blob();
          this._blobs.set(relPath, blob);
        }
        // Safari may re-read the URL after decoding or when redrawing.
        // Keep one reusable URL per asset until the controller is disposed.
        let objUrl = this._objectUrls.get(relPath);
        if (!objUrl) {
          objUrl = URL.createObjectURL(blob);
          this._objectUrls.set(relPath, objUrl);
        }
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.decoding = "async";
          el.onload = () => {
            if (el.decode) el.decode().then(() => resolve(el), () => resolve(el));
            else resolve(el);
          };
          el.onerror = reject;
          el.src = objUrl;
        });
        this._putCachedImg(relPath, img);
        return img;
      } finally {
        this._pendingLoads.delete(relPath);
      }
    })();

    this._pendingLoads.set(relPath, p);
    return p;
  }

  _getImg(relPath) {
    if (!relPath) return null;
    const cached = this._getCachedImg(relPath);
    if (cached) return cached;
    this._loadImage(relPath).catch(() => {});
    return null;
  }

  _uploadDepthTexture() {
    if (!this._glReady || this._depthUploaded || !this.manifest) return;
    const depthImg = this._getCachedImg(this.manifest.depth);
    if (!depthImg) return;
    const gl = this._gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._glDepthTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, depthImg);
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
      if (this._glReady) {
        this._gl.viewport(0, 0, w, h);
      }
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
    this._fullImages.clear();
    this._patchImages.clear();
    this._blobs.clear();
    this._pendingLoads.clear();
    for (const url of this._objectUrls.values()) URL.revokeObjectURL(url);
    this._objectUrls.clear();
  }

  getAvailableEmotions() {
    return Object.keys(EMOTION_MAP);
  }

  getAvailableVisemes() {
    return [...VISEME_LIST];
  }

  setDialogueState(state) {
    this._dialogueState = state || "idle";
    if (this.director) this.director.setDialogueState(this._dialogueState);
    if (state === "listening") {
      this.setViseme("rest", 1.0);
    } else if (state === "thinking") {
      this.setEmotion("thinking", 0.72, { transitionSpeed: 4.5 });
    }
  }

  setUserSpeechLevel(level) {
    if (this.director) this.director.setUserSpeechLevel(level);
  }

  interrupt() {
    this.setViseme("rest", 1.0);
    // Invalidate any in-flight lazy-loaded facial action so it cannot fire after interrupt()
    this._facialToken++;
    this._pendingFacial = false;
    this._deferredSpeechAction = null;
    if (this._facialAction) {
      this._prevFacialAction = { ...this._facialAction, fadeT: 0, fadeDur: 0.14 };
      this._facialAction = null;
    }
    this._motionAction = null;
    this.setEmotion("calm", 0.85, { transitionSpeed: 10.0 });
    this._headTarget = { yaw: 0, pitch: 0, roll: 0 };
    if (this.director) {
      this.director.gazeKey = null;
      this.director.gazeWeight = 0;
      this.director.setDialogueState("listening");
    }
  }

  _logAction(entry) {
    this.actionLog.push({
      t: Number(this._clock.toFixed(2)),
      state: this._dialogueState,
      emotion: this._targetEmotion,
      ...entry,
    });
    if (this.actionLog.length > 300) this.actionLog.shift();
  }

  _compatibility(id) {
    const emotion = this._targetEmotion || this._curEmotion;
    return resolveCompatibleAction(id, emotion, this._targetEmotionIntensity);
  }

  playAction(rawId, options = {}) {
    if (!rawId) return false;
    let id = ACTION_ALIASES[rawId] || rawId;
    const source = options.source || "cue";
    const isSpeaking = this._isSpeakingNow();

    const compatible = options.force ? { id, scale: 1 } : this._compatibility(id);
    if (!compatible) {
      this._logAction({ id, source, result: "suppressed" });
      return false;
    }
    const requestedId = id;
    id = compatible.id;

    if (isSpeaking && OUT_OF_SPEECH_ONLY.has(id) && !options.force) {
      // Silent mouth reactions requested by a cue play in the pause after speech.
      if (source !== "auto") {
        this._deferredSpeechAction = { id, options: { ...options, deferred: true } };
        this._logAction({ id, source, result: "deferred" });
        return true;
      }
      return false;
    }

    const meta = this.manifest?.actions?.[id];
    const isMotion = MOTION_ACTIONS.has(id);
    if (id !== "blink" && !meta && !isMotion) return false;

    this._lastActionId = id;
    if (this.director) {
      this.director.notifyActionPlayed(id);
      if (source !== "auto" && id !== "blink") this.director.notifyCue();
    }
    this._logAction({
      id,
      source,
      result: requestedId !== id ? "replaced" : compatible.scale < 1 ? "softened" : "played",
      ...(requestedId !== id ? { requested: requestedId } : {}),
    });

    if (id === "blink") {
      if (this.director) this.director.triggerBlink();
      return true;
    }

    const hasAlt = !!(meta?.frameAlt || meta?.gazeAltKey);
    const side = options.side || (hasAlt && Math.random() < 0.5 ? "alt" : "primary");
    const useAlt = side === "alt" && !!meta?.frameAlt;
    const sideSign = side === "alt" || side === "left" ? -1 : 1;
    const duration = Math.max(0.2, Number(options.duration) || meta?.duration || 1.0);
    const strength = clamp(Number(options.strength ?? 1.0) * compatible.scale, 0.1, 1.0);

    // Slot 1: Motion actions (36-53) — run concurrently with facial actions!
    if (isMotion) {
      this._motionAction = { id, sideSign, duration, strength, t: 0 };
      return true;
    }

    // Slot 2: Facial actions (01-35)
    const framePath = useAlt ? meta.frameAlt : meta?.frame || null;
    const frameMidPath = useAlt ? (meta?.frameAltMid || null) : (meta?.frameMid || null);
    const fullPath = useAlt ? (meta?.fullFaceAlt || null) : (meta?.fullFace || null);
    const fullMidPath = useAlt ? (meta?.fullFaceAltMid || null) : (meta?.fullFaceMid || null);
    const anchorKey = useAlt ? `act:${id}:alt` : `act:${id}`;
    const region = meta?.region || "upper";
    const regionBox = meta?.regionBox || "upper";

    let gazePatchKey = meta?.gazePatchKey || null;
    if (sideSign < 0 && meta?.gazeAltKey) gazePatchKey = meta.gazeAltKey;

    const token = ++this._facialToken;
    this._pendingFacial = false;

    if (id === "gaze.return" && this.director) {
      this.director.gazeKey = null;
      this.director.gazeWeight = 0;
    }

    const startFacial = () => {
      if (token !== this._facialToken) return;
      this._pendingFacial = false;
      this._pendingActionPaths = [];
      if (this._isSpeakingNow() && OUT_OF_SPEECH_ONLY.has(id) && !options.force) {
        if (source !== "auto") this._deferredSpeechAction = { id, options: { ...options, deferred: true } };
        return;
      }
      if (!options.force && !this._compatibility(id)) return;

      if (this._facialAction) {
        const prev = this._facialAction;
        // Gaze switches are saccades: never overlap two different iris positions.
        this._prevFacialAction =
          prev.region === "gaze" || region === "gaze"
            ? null
            : { ...prev, fadeT: 0, fadeDur: 0.18 };
      }
      if (region === "gaze" && this.director) {
        this.director.gazeKey = null;
        this.director.gazeWeight = 0;
      }
      this._facialAction = {
        id,
        framePath,
        frameMidPath,
        fullPath,
        fullMidPath,
        anchorKey,
        region,
        regionBox,
        gazePatchKey,
        sideSign,
        duration,
        strength,
        t: 0,
        fadingOut: false,
        fadeT: 0,
        fadeDur: 0.14,
      };
    };

    const needed = [];
    if (region === "gaze") {
      const keys = [gazePatchKey];
      if (id === "gaze.notes") keys.push("gaze_down");
      for (const k of keys) {
        if (!k) continue;
        const p = this._preferredEyePath(k);
        if (p) needed.push(p);
      }
    } else {
      if (this._usesFullFace() && fullPath) {
        needed.push(fullPath);
        if (fullMidPath) needed.push(fullMidPath);
      } else {
        if (framePath) needed.push(framePath);
        if (frameMidPath) needed.push(frameMidPath);
      }
    }
    const missing = needed.filter((p) => !this._patchImages.has(p));
    this._pendingActionPaths = missing.length ? needed : [];
    if (missing.length) {
      this._pendingFacial = true;
      Promise.all(needed.map((p) => this._loadImage(p).catch(() => null))).then(startFacial).catch(() => {
        if (token === this._facialToken) this._pendingFacial = false;
      });
    } else {
      startFacial();
    }
    return true;
  }

  _usesFullFace() {
    return this._curEmotion === "calm" || this._curEmotionIntensity <= 0.30;
  }

  _preferredEyePath(key) {
    const m = this.manifest;
    if (!m || !key) return null;
    if (this._curEmotionIntensity > 0.30 && m.eyesByEmotion?.[this._curEmotion]?.[key]) {
      return m.eyesByEmotion[this._curEmotion][key];
    }
    return m.eyes?.[key] || null;
  }

  setIdleEnabled(enabled) {
    if (this.director) this.director.setIdleEnabled(enabled);
  }

  setEmotion(emotionName, intensity = 1.0, { transitionSpeed } = {}) {
    const key = String(emotionName || "calm").toLowerCase();
    const mapped = EMOTION_MAP[key] || EMOTION_MAP.calm;
    this._targetEmotionRaw = key;
    this._targetEmotion = mapped.base;
    this._targetEmotionIntensity = clamp(intensity * mapped.gain, 0, 1);
    if (this._ready) {
      this._preloadEmotionEyes(mapped.base);
      const fa = this._facialAction;
      if (fa && fa.region !== "gaze") {
        const full = mapped.base === "calm";
        for (const p of full ? [fa.fullPath, fa.fullMidPath] : [fa.framePath, fa.frameMidPath]) {
          if (p) this._getImg(p);
        }
      }
    }
    // NOTE: _activeFamily follows the DISPLAYED emotion (_curEmotion) inside _step(), never snaps here!
    if (transitionSpeed != null) {
      this._emotionSpeed = Math.max(1.5, Number(transitionSpeed));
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
    if (rot.yaw != null) this._headTarget.yaw = clamp(rot.yaw, -0.45, 0.45);
    if (rot.pitch != null) this._headTarget.pitch = clamp(rot.pitch, -0.45, 0.45);
    if (rot.roll != null) this._headTarget.roll = clamp(rot.roll, -0.26, 0.26);
  }

  setGazeTarget({ yaw = 0, pitch = 0 } = {}) {
    if (!this.director) return;
    if (Math.abs(yaw) < 0.08 && Math.abs(pitch) < 0.08) {
      this.director.gazeKey = null;
      this.director.gazeWeight = 0;
      return;
    }
    let key = "gaze_up";
    if (pitch > 0.1 && yaw > 0.08) key = "gaze_up_right";
    else if (pitch > 0.1 && yaw < -0.08) key = "gaze_up_left";
    else if (pitch > 0.12) key = "gaze_up";
    else if (pitch < -0.12) key = "gaze_down";
    else if (yaw > 0.08) key = "gaze_right";
    else key = "gaze_left";
    this.director.triggerGlance({ key, duration: 0.7 });
  }

  glance({ yaw = 0.16, pitch = -0.04, duration = 0.42 } = {}) {
    const key = pitch > 0.08 ? "gaze_up" : yaw >= 0 ? "gaze_right" : "gaze_left";
    if (this.director) this.director.triggerGlance({ key, duration });
  }

  triggerBlink() {
    if (this.director) this.director.triggerBlink();
  }

  nod({ strength = 1.0, duration = 0.56 } = {}) {
    this.playAction("head.nod", { strength, duration });
  }

  setMouthFromAudioLevel(level) {
    const lvl = clamp(Number(level) || 0, 0, 1);
    if (lvl < 0.04) this.setViseme("rest", 1.0);
    else if (lvl < 0.22) this.setViseme("TDNL", lvl * 3.5);
    else if (lvl < 0.48) this.setViseme("E", Math.min(1, lvl * 1.8));
    else this.setViseme("A", Math.min(1, lvl * 1.35));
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

  getDebugState() {
    const cv = this._curVisemes;
    const pbm = cv.PBM || 0;
    const fv = cv.FV || 0;
    const rawJaw =
      (cv.A || 0) * 0.68 +
      (cv.O || 0) * 0.52 +
      (cv.KGH || 0) * 0.44 +
      (cv.TDNL || 0) * 0.34 +
      (cv.E || 0) * 0.30 +
      (cv.R || 0) * 0.26 +
      (cv.U || 0) * 0.24 +
      (cv.SHZH || 0) * 0.22 +
      (this._facialAction?.id === "jaw.drop" ? 0.85 : 0);
    const jawOpen = pbm > 0.35 ? clamp(rawJaw * (1 - pbm), 0, 0.08) : clamp(rawJaw, 0, 1);
    const mouthPress = clamp(pbm * 0.96 + fv * 0.35, 0, 1);

    const targetEmotions = {};
    if (this._targetEmotionRaw) {
      targetEmotions[this._targetEmotionRaw] = Number(this._targetEmotionIntensity.toFixed(2));
    }
    targetEmotions[this._targetEmotion] = Number(this._targetEmotionIntensity.toFixed(2));

    let decoded = 0;
    for (const map of [this._fullImages, this._patchImages]) {
      for (const img of map.values()) decoded += (img.naturalWidth || img.width || 0) * (img.naturalHeight || img.height || 0) * 4;
    }
    const estMemMB = decoded / (1024 * 1024) + this._blobs.size * 0.014;

    return {
      ready: this._ready,
      webgl: this._glReady,
      fps: this._fps,
      dialogueState: this._dialogueState,
      emotion: this._curEmotion,
      emotionRaw: this._targetEmotionRaw,
      emotionIntensity: Number(this._curEmotionIntensity.toFixed(2)),
      visemeFamily: this._activeFamily,
      activeAction: this._facialAction?.id || this._motionAction?.id || null,
      activeFacialAction: this._facialAction?.id || null,
      activeMotionAction: this._motionAction?.id || null,
      lastActionId: this._lastActionId,
      blinkPhase: Number((this.director?.blinkPhase || 0).toFixed(2)),
      gazeKey: this.director?.gazeKey || null,
      loadedImages: this._fullImages.size + this._patchImages.size,
      decodedFullFrames: this._fullImages.size,
      decodedPatches: this._patchImages.size,
      cachedBlobs: this._blobs.size,
      estimatedMemoryMB: Number(estMemMB.toFixed(1)),
      headCur: {
        yaw: Number(this._headCur.yaw.toFixed(3)),
        pitch: Number(this._headCur.pitch.toFixed(3)),
        roll: Number(this._headCur.roll.toFixed(3)),
      },
      bodyCur: {
        zoom: Number(this._bodyCur.zoom.toFixed(3)),
        shiftX: Number(this._bodyCur.shiftX.toFixed(3)),
        shoulderL: Number(this._bodyCur.shoulderL.toFixed(3)),
        shoulderR: Number(this._bodyCur.shoulderR.toFixed(3)),
      },
      targetEmotions,
      appliedShapes: {
        jawOpen: Number(jawOpen.toFixed(3)),
        mouthPress_L: Number(mouthPress.toFixed(3)),
        mouthPress_R: Number(mouthPress.toFixed(3)),
      },
      currentVisemes: Object.fromEntries(
        VISEME_LIST.filter((v) => (cv[v] || 0) > 0.02).map((v) => [v, Number(cv[v].toFixed(2))])
      ),
    };
  }

  // ==================== Internal Step & Compositor ====================

  _isMouthActiveNow() {
    for (const v of VISEME_LIST) {
      if (v !== "rest" && (this._curVisemes[v] > 0.06 || this._targetVisemes[v] > 0.06)) {
        return true;
      }
    }
    return false;
  }

  _isSpeakingNow() {
    return this._dialogueState === "speaking" || this._isMouthActiveNow();
  }

  _step(dt) {
    this._clock += dt;

    // 1. Smooth emotion transition (through neutral -> target)
    const eAlpha = 1 - Math.exp(-this._emotionSpeed * dt);
    if (this._curEmotion !== this._targetEmotion) {
      this._curEmotionIntensity = Math.max(0, this._curEmotionIntensity - dt * this._emotionSpeed * 0.55);
      if (this._curEmotionIntensity <= 0.06) {
        this._curEmotion = this._targetEmotion;
      }
    } else {
      this._curEmotionIntensity += (this._targetEmotionIntensity - this._curEmotionIntensity) * eAlpha;
    }

    // Active viseme family ALWAYS follows the DISPLAYED emotion (_curEmotion)
    this._activeFamily = BASE_EMOTION_FAMILY[this._curEmotion] || "neutral";

    // 2. Viseme smoothing (snappy PBM closure)
    const pbmSnap = this._targetVisemes.PBM > 0.4 ? 48.0 : this._visemeSpeed;
    const vAlpha = 1 - Math.exp(-pbmSnap * dt);
    for (const v of VISEME_LIST) {
      this._curVisemes[v] += (this._targetVisemes[v] - this._curVisemes[v]) * vAlpha;
    }

    // Smooth speech-cap blend for open-mouth emotions (laughter/surprise) — ZERO pop when mouth opens/closes!
    const mouthActive = this._isMouthActiveNow();
    const capTarget = mouthActive ? 1.0 : 0.0;
    this._speechCapBlend += (capTarget - this._speechCapBlend) * (1 - Math.exp(-11.0 * dt));

    // 3a. Facial action slot + crossfade-out of replaced action + fade-out of out-of-speech actions when speech starts
    if (this._facialAction) {
      const fa = this._facialAction;
      if (!fa.fadingOut && mouthActive && OUT_OF_SPEECH_ONLY.has(fa.id)) {
        fa.fadingOut = true;
        fa.fadeT = 0;
      }
      fa.t += dt;
      if (fa.fadingOut) {
        fa.fadeT += dt;
        if (fa.fadeT >= fa.fadeDur) this._facialAction = null;
      } else if (fa.t >= fa.duration) {
        this._facialAction = null;
      }
    }
    if (this._prevFacialAction) {
      this._prevFacialAction.t += dt;
      this._prevFacialAction.fadeT += dt;
      if (this._prevFacialAction.fadeT >= this._prevFacialAction.fadeDur) {
        this._prevFacialAction = null;
      }
    }

    // 3b. Motion action slot (36-53) — runs concurrently with facial actions!
    let motion = { yaw: 0, pitch: 0, roll: 0, zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };
    if (this._motionAction) {
      const ma = this._motionAction;
      ma.t += dt;
      const u = clamp(ma.t / ma.duration, 0, 1);
      const m = evalMotionAction(ma.id, u, ma.sideSign);
      const st = ma.strength;
      motion = {
        yaw: m.yaw * st,
        pitch: m.pitch * st,
        roll: m.roll * st,
        zoom: m.zoom * st,
        shiftX: m.shiftX * st,
        shoulderL: m.shoulderL * st,
        shoulderR: m.shoulderR * st,
      };
      if (u >= 1) this._motionAction = null;
    }

    // Play a silent mouth reaction from a cue once the avatar has finished speaking.
    if (this._deferredSpeechAction && !this._isSpeakingNow()) {
      const deferred = this._deferredSpeechAction;
      this._deferredSpeechAction = null;
      this.playAction(deferred.id, deferred.options);
      if (this.director) this.director._postSpeechTimer = 0;
    }

    // 4. Behavior director (aware of both slots & current displayed emotion)
    if (this.director) {
      const suggested = this.director.update(dt, {
        isSpeaking: this._isSpeakingNow(),
        hasFacialAction: !!(this._facialAction || this._pendingFacial),
        hasMotionAction: !!this._motionAction,
        emotion: this._curEmotion,
      });
      if (suggested) this.playAction(suggested.id, suggested.options);
    }

    // 5. Responsive head & body damping (reaches full motion peaks cleanly, zero idle wandering!)
    const hAlpha = 1 - Math.exp(-15.0 * dt);
    this._headCur.yaw += (this._headTarget.yaw + motion.yaw - this._headCur.yaw) * hAlpha;
    this._headCur.pitch += (this._headTarget.pitch + motion.pitch - this._headCur.pitch) * hAlpha;
    this._headCur.roll += (this._headTarget.roll + motion.roll - this._headCur.roll) * hAlpha;

    this._bodyCur.zoom += (motion.zoom - this._bodyCur.zoom) * hAlpha;
    this._bodyCur.shiftX += (motion.shiftX - this._bodyCur.shiftX) * hAlpha;
    this._bodyCur.shoulderL += (motion.shoulderL - this._bodyCur.shoulderL) * hAlpha;
    this._bodyCur.shoulderR += (motion.shoulderR - this._bodyCur.shoulderR) * hAlpha;
  }

  _evalFacialAlpha(fa) {
    if (!fa) return 0;
    const u = clamp(fa.t / Math.max(0.05, fa.duration), 0, 1);
    const rawEnv = u < 0.22 ? u / 0.22 : u > 0.72 ? (1 - u) / 0.28 : 1.0;
    let a = clamp(smoothstep01(rawEnv) * fa.strength, 0, 1);
    if (fa.fadingOut) {
      a *= 1.0 - smoothstep01(fa.fadeT / Math.max(0.04, fa.fadeDur));
    } else if (fa.fadeDur && fa.fadeT > 0) {
      // Used for _prevFacialAction crossfade-out
      a *= 1.0 - smoothstep01(fa.fadeT / Math.max(0.04, fa.fadeDur));
    }
    return a;
  }

  _drawFeatheredPatch(patchImg, box, anchorRef, anchorCur, scratchCanvas, scratchCtx, maskCanvas, alpha) {
    if (!patchImg || alpha <= 0.01) return;
    const { w, h, x, y } = box;
    scratchCtx.clearRect(0, 0, w, h);
    scratchCtx.globalCompositeOperation = "source-over";
    scratchCtx.globalAlpha = 1;
    scratchCtx.drawImage(patchImg, 0, 0, w, h);
    scratchCtx.globalCompositeOperation = "destination-in";
    scratchCtx.drawImage(maskCanvas, 0, 0, w, h);
    scratchCtx.globalCompositeOperation = "source-over";

    const dx = anchorCur && anchorRef ? clamp(anchorCur.cx - anchorRef.cx, -14, 14) : 0;
    const dy = anchorCur && anchorRef ? clamp(anchorCur.cy - anchorRef.cy, -14, 14) : 0;

    this._compCtx.save();
    this._compCtx.globalAlpha = clamp(alpha, 0, 1);
    this._compCtx.drawImage(scratchCanvas, Math.round(x + dx), Math.round(y + dy), w, h);
    this._compCtx.restore();
  }

  // On a calm base, show the complete facial expression. During an emotion,
  // combine a regional action with that emotion.
  _drawFacialActionOverlay(fa, alpha, refAnchors, curAnchors, ei) {
    if (!fa || alpha <= 0.01) return;

    if (fa.region === "gaze") {
      if (!fa.gazePatchKey) return;
      // Fast saccade: opaque eyes for the whole glance, then an immediate return.
      const u = fa.t / Math.max(0.05, fa.duration);
      if (u >= 0.88 || fa.fadingOut) return;
      let key = fa.gazePatchKey;
      if (fa.id === "gaze.notes" && u >= 0.46) {
        // A second small saccade, as if reading along a line of notes.
        key = "gaze_down";
      }
      this._drawEmotionAlignedEyePatch(key, 1, ei, curAnchors);
      return;
    }

    // Emotion may change while an action is already running.
    if (this._curEmotion !== "calm" && ei >= 0.35) {
      const c = resolveCompatibleAction(fa.id, this._curEmotion, ei);
      if (!c) return;
    }

    const useFull = !!fa.fullPath && (this._curEmotion === "calm" || ei <= 0.30);
    let boxKey = useFull ? "full" : fa.regionBox;
    let primary = useFull ? fa.fullPath : fa.framePath;
    let middle = useFull ? fa.fullMidPath : fa.frameMidPath;

    let actImg = this._getImg(primary);
    if (!actImg && useFull) {
      boxKey = fa.regionBox;
      primary = fa.framePath;
      middle = fa.frameMidPath;
      actImg = this._getImg(primary);
    }
    const box = this.manifest.regionBoxes?.[boxKey];
    const scratchObj = this._regionScratches[boxKey];
    const mask = this._regionMasks[boxKey];
    if (!box || !scratchObj || !mask || !actImg) return;

    const midImg = middle ? this._getImg(middle) : null;
    const { canvas: sc, ctx: sctx } = scratchObj;
    const { w, h, x, y } = box;

    sctx.clearRect(0, 0, w, h);
    sctx.globalCompositeOperation = "source-over";
    let stampAlpha = alpha;

    if (fa.id === "nose.wrinkle" || fa.id === "wink" || fa.id === "jaw.drop") {
      // Large feature changes smear when crossfaded for too long.
      // Use distinct poses and only a very short blend between them.
      if (midImg && alpha < 0.72) {
        sctx.globalAlpha = 1;
        sctx.drawImage(midImg, 0, 0, w, h);
        stampAlpha = 1;
      } else {
        sctx.globalAlpha = 1;
        sctx.drawImage(actImg, 0, 0, w, h);
        stampAlpha = 1;
      }
      // Preserve softened strength for compatible-but-reduced actions.
      if (fa.strength < 0.75 && fa.id !== "nose.wrinkle") {
        stampAlpha *= Math.max(0.65, fa.strength);
      }
    } else if (midImg) {
      if (alpha <= 0.5) {
        sctx.globalAlpha = 1;
        sctx.drawImage(midImg, 0, 0, w, h);
        stampAlpha = alpha * 2.0;
      } else {
        sctx.globalAlpha = 1;
        sctx.drawImage(midImg, 0, 0, w, h);
        sctx.globalAlpha = (alpha - 0.5) * 2.0;
        sctx.drawImage(actImg, 0, 0, w, h);
        stampAlpha = 1.0;
      }
    } else {
      sctx.globalAlpha = 1;
      sctx.drawImage(actImg, 0, 0, w, h);
    }

    sctx.globalAlpha = 1;
    sctx.globalCompositeOperation = "destination-in";
    sctx.drawImage(mask, 0, 0, w, h);
    sctx.globalCompositeOperation = "source-over";

    let dx = 0, dy = 0;
    if (boxKey !== "full") {
      const aRef = boxKey === "lower" ? refAnchors?.mouth : refAnchors?.eyes;
      const aCur = boxKey === "lower" ? curAnchors?.mouth : curAnchors?.eyes;
      dx = aCur && aRef ? clamp(aCur.cx - aRef.cx, -12, 12) : 0;
      dy = aCur && aRef ? clamp(aCur.cy - aRef.cy, -12, 12) : 0;
    }

    this._compCtx.save();
    this._compCtx.globalAlpha = clamp(stampAlpha, 0, 1);
    this._compCtx.drawImage(sc, Math.round(x + dx), Math.round(y + dy), w, h);
    this._compCtx.restore();
  }

  _drawEmotionAlignedEyePatch(patchKey, alpha, ei, curAnchors) {
    if (!this.manifest?.eyeBox || alpha <= 0.01) return;
    const box = this.manifest.eyeBox;
    const emoKey = this._curEmotion;
    const emoPath = this.manifest.eyesByEmotion?.[emoKey]?.[patchKey];
    const neutralPath = this.manifest.eyes?.[patchKey];

    // Select a single opaque eye image. Mixing two gaze images doubles the irises.
    let useEmo = !!emoPath && ei > 0.30;
    let patch = this._getImg(useEmo ? emoPath : neutralPath);
    if (!patch) {
      const fallback = this._getCachedImg(useEmo ? neutralPath : emoPath);
      if (fallback) {
        patch = fallback;
        useEmo = !useEmo;
      }
    }
    if (!patch) {
      // Hold the last available gaze patch instead of flashing back to the base.
      const last = this._lastGaze;
      if (last && last.key === patchKey) {
        patch = last.img;
        useEmo = last.useEmo;
      }
    }
    if (!patch) return;
    this._lastGaze = { key: patchKey, img: patch, useEmo };

    const neutralEyeAnchor = this.manifest.anchors?.neutral?.eyes;
    const ref = useEmo
      ? (this.manifest.anchors?.[`emo:${emoKey}`]?.eyes || neutralEyeAnchor)
      : neutralEyeAnchor;
    this._drawFeatheredPatch(
      patch, box, ref, curAnchors?.eyes,
      this._eyeScratch, this._eyeCtx, this._eyeMask, 1
    );
  }

  // Opaque blink poses: open -> half -> closed -> half -> open.
  _drawMonotonicBlink(bp, ei, curAnchors) {
    if (!this.manifest?.eyeBox || bp <= 0.08) return;
    const box = this.manifest.eyeBox;
    let emoKey = ei > 0.30 && this.manifest.eyesByEmotion?.[this._curEmotion]
      ? this._curEmotion
      : "neutral";
    let eyeSet = this.manifest.eyesByEmotion?.[emoKey] || this.manifest.eyes;
    const key = bp < 0.68 ? "blink_half" : "blink_full";
    let img = this._getImg(eyeSet?.[key]);
    if (!img) {
      img = this._getImg(this.manifest.eyes?.[key]);
      emoKey = "neutral";
    }
    if (!img) return;

    const srcEyeAnchor = emoKey === "neutral"
      ? this.manifest.anchors?.neutral?.eyes
      : (this.manifest.anchors?.[`emo:${emoKey}`]?.eyes || this.manifest.anchors?.neutral?.eyes);

    const { w, h, x, y } = box;
    const sctx = this._eyeCtx;
    sctx.clearRect(0, 0, w, h);
    sctx.globalCompositeOperation = "source-over";
    sctx.globalAlpha = 1;
    sctx.drawImage(img, 0, 0, w, h);
    sctx.globalCompositeOperation = "destination-in";
    sctx.drawImage(this._eyeMask, 0, 0, w, h);
    sctx.globalCompositeOperation = "source-over";

    const dx = curAnchors?.eyes && srcEyeAnchor ? clamp(curAnchors.eyes.cx - srcEyeAnchor.cx, -12, 12) : 0;
    const dy = curAnchors?.eyes && srcEyeAnchor ? clamp(curAnchors.eyes.cy - srcEyeAnchor.cy, -12, 12) : 0;

    this._compCtx.save();
    this._compCtx.globalAlpha = 1;
    this._compCtx.drawImage(this._eyeScratch, Math.round(x + dx), Math.round(y + dy), w, h);
    this._compCtx.restore();
  }

  _renderComposite() {
    if (!this.manifest) return false;
    const ctx = this._compCtx;
    const W = this._baseW;
    const H = this._baseH;

    const neutralImg = this._getImg(this.manifest.neutral);
    if (!neutralImg) return false;
    if (!this._torsoDrawn) this._drawTorsoExtension();

    // Detect single dominant speech viseme up front
    let top1 = null, w1 = 0;
    for (const v of VISEME_LIST) {
      if (v === "rest") continue;
      const w = this._curVisemes[v] || 0;
      if (w > w1) {
        top1 = v;
        w1 = w;
      }
    }
    const mouthActive = !!(top1 && w1 > 0.05);

    // 1. Base neutral frame (top 768x1024; bottom 320px torso_ext stays intact!)
    ctx.globalAlpha = 1;
    ctx.drawImage(neutralImg, 0, 0, W, H);

    // 2. Two-stage emotion blend (neutral -> emo_50 -> emo_full) with SMOOTH speech intensity cap
    let activeAnchorKey = "neutral";
    const emoEntry = this.manifest.emotions?.[this._curEmotion];
    let ei = clamp(this._curEmotionIntensity, 0, 1);
    if (this._curEmotion === "laughter" || this._curEmotion === "surprise") {
      const smoothCap = 1.0 - 0.38 * this._speechCapBlend; // smoothly 1.0 -> 0.62
      ei = Math.min(ei, smoothCap);
    }

    if (emoEntry && ei > 0.02) {
      const fullImg = this._getImg(emoEntry.full);
      const midImg = emoEntry.mid ? this._getImg(emoEntry.mid) : null;
      if (midImg && fullImg) {
        if (ei <= 0.5) {
          ctx.globalAlpha = ei * 2.0;
          ctx.drawImage(midImg, 0, 0, W, H);
          activeAnchorKey = ei > 0.25 ? `emo:${this._curEmotion}_50` : "neutral";
        } else {
          ctx.globalAlpha = 1;
          ctx.drawImage(midImg, 0, 0, W, H);
          ctx.globalAlpha = (ei - 0.5) * 2.0;
          ctx.drawImage(fullImg, 0, 0, W, H);
          activeAnchorKey = `emo:${this._curEmotion}`;
        }
      } else if (fullImg) {
        ctx.globalAlpha = ei;
        ctx.drawImage(fullImg, 0, 0, W, H);
        activeAnchorKey = ei > 0.4 ? `emo:${this._curEmotion}` : "neutral";
      }
    }
    ctx.globalAlpha = 1;

    const refAnchors = this.manifest.anchors?.neutral;
    const curAnchors = this.manifest.anchors?.[activeAnchorKey] || refAnchors;

    // 3. Region-masked Facial Action overlay (01-35) — combines with emotion & crossfades smoothly on replacement!
    let actAlpha = 0;
    let actOwnsUpper = false;
    if (this._prevFacialAction) {
      const prevA = this._evalFacialAlpha(this._prevFacialAction);
      if (prevA > 0.01) {
        this._drawFacialActionOverlay(this._prevFacialAction, prevA, refAnchors, curAnchors, ei);
      }
    }
    if (this._facialAction) {
      actAlpha = this._evalFacialAlpha(this._facialAction);
      if (actAlpha > 0.01) {
        this._drawFacialActionOverlay(this._facialAction, actAlpha, refAnchors, curAnchors, ei);
        const r = this._facialAction.region;
        const fullFace = !!this._facialAction.fullPath && (this._curEmotion === "calm" || ei <= 0.30);
        if ((r === "gaze" || actAlpha > 0.15) && (r === "upper" || r === "mid" || r === "gaze" || fullFace)) {
          actOwnsUpper = true;
        }
      }
    }

    // 4. Single-mouth Viseme compositing with neural half-open intermediates (A_50 / O_50) — ZERO double mouth!
    const fam = this._activeFamily;
    const famMap = this.manifest.visemes?.[fam] || this.manifest.visemes?.neutral;
    let visRefAnchor = this.manifest.visemeAnchors?.[fam] || refAnchors?.mouth;
    if (mouthActive && famMap && this.manifest.visemeBox) {
      let midKey = (top1 === "A" || top1 === "O") ? `${top1}_50` : null;
      let pFull = this._getImg(famMap[top1]) || this._getImg(this.manifest.visemes?.neutral?.[top1]);
      let pMid = midKey ? (this._getImg(famMap[midKey]) || this._getImg(this.manifest.visemes?.neutral?.[midKey])) : null;

      if (pFull) {
        this._lastViseme = { pFull, pMid, visRefAnchor };
      } else if (this._lastViseme) {
        // Avoid a one-frame flash to the base mouth while the requested patch loads.
        pFull = this._lastViseme.pFull;
        pMid = this._lastViseme.pMid;
        visRefAnchor = this._lastViseme.visRefAnchor;
      }

      if (pMid && pFull && w1 < 0.72) {
        // Two-stage neural mouth opening/closing: rest -> half-open (A_50/O_50) -> full
        if (w1 <= 0.38) {
          this._drawFeatheredPatch(
            pMid, this.manifest.visemeBox, visRefAnchor, curAnchors?.mouth,
            this._mouthScratch, this._mouthCtx, this._mouthMask, clamp(w1 / 0.38, 0, 1)
          );
        } else {
          const t = smoothstep01((w1 - 0.38) / 0.34);
          const { w, h, x, y } = this.manifest.visemeBox;
          const sctx = this._mouthCtx;
          sctx.clearRect(0, 0, w, h);
          sctx.globalCompositeOperation = "source-over";
          sctx.globalAlpha = 1;
          sctx.drawImage(pMid, 0, 0, w, h);
          sctx.globalAlpha = t;
          sctx.drawImage(pFull, 0, 0, w, h);
          sctx.globalAlpha = 1;
          sctx.globalCompositeOperation = "destination-in";
          sctx.drawImage(this._mouthMask, 0, 0, w, h);
          sctx.globalCompositeOperation = "source-over";
          const dx = curAnchors?.mouth && visRefAnchor ? clamp(curAnchors.mouth.cx - visRefAnchor.cx, -14, 14) : 0;
          const dy = curAnchors?.mouth && visRefAnchor ? clamp(curAnchors.mouth.cy - visRefAnchor.cy, -14, 14) : 0;
          ctx.save();
          ctx.globalAlpha = 1;
          ctx.drawImage(this._mouthScratch, Math.round(x + dx), Math.round(y + dy), w, h);
          ctx.restore();
        }
      } else {
        this._drawFeatheredPatch(
          pFull, this.manifest.visemeBox, visRefAnchor, curAnchors?.mouth,
          this._mouthScratch, this._mouthCtx, this._mouthMask, clamp(w1 * 1.15, 0, 1)
        );
      }
    }

    // 5. Per-Emotion Gaze & Strictly Monotonic Blink compositing
    if (this.manifest.eyeBox && this.director) {
      const gw = this.director.gazeWeight || 0;
      const gk = this.director.gazeKey;
      if (gk && gw > 0.03 && !actOwnsUpper && this._facialAction?.id !== "gaze.return") {
        this._drawEmotionAlignedEyePatch(gk, 1, ei, curAnchors);
      }

      const bp = this.director.blinkPhase || 0;
      const fa = this._facialAction;
      const faId = fa?.id || "";
      // Blink naturally over gaze and subtle expressions. Skip only when an
      // action already closes or strongly changes the eyes.
      const closesEyes = faId === "wink" || faId === "nose.wrinkle" || faId === "eyes.inspect";
      if (bp > 0.02 && !(closesEyes && actAlpha > 0.15)) {
        this._drawMonotonicBlink(bp, ei, curAnchors);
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
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this._compCanvas);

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
      // Match natural portrait framing in 2D fallback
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
