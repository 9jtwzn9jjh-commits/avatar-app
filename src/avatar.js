/**
 * JESS Live Avatar Runtime v2.2 (Drop-in AvatarController for avatar-app)
 * - Photorealistic LivePortrait neural expression frames + 4x13 conversational Russian visemes
 * - Per-emotion blink & gaze patches (zero double-eyelid or brow-smear ghosts)
 * - Two-stage neural intermediate transitions (_50 frames) for emotions & high-displacement actions
 * - Edge-safe WebGL volumetric depth-warp for head/shoulder motion & gentle breathing (Canvas2D fallback)
 * - Preloads common frames in load() for flicker-free mobile performance
 */

import { BehaviorDirector, OUT_OF_SPEECH_ONLY, ACTION_ALIASES } from "./behavior_director.js?v=20261227f";

const BASE_EMOTIONS = ["calm", "irony", "laughter", "concentration", "empathy", "surprise"];

const VISEME_LIST = [
  "rest", "PBM", "A", "O", "U", "E", "IY", "FV", "SHZH", "SZC", "TDNL", "R", "KGH",
];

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
  warm:          { base: "empathy",       gain: 0.65, family: "warm" },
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
  "eyes.open", "eyes.soft", "eyes.wry", "smile.genuine", "smile.polite",
  "smile.corner", "mouth.ponder", "mouth.doubt", "nose.sceptical",
  "gaze.micro", "gaze.aside", "gaze.notes", "gaze.recall", "gaze.up", "wink",
];

// Modest, clean runtime depth-warp motion curves for head, torso & shoulder actions (36-53)
function evalMotionAction(id, u, sideSign = 1) {
  const s = Math.sin(u * Math.PI);
  const s2 = Math.sin(u * Math.PI * 2);
  const rawEase = u < 0.25 ? u / 0.25 : u > 0.7 ? (1 - u) / 0.3 : 1.0;
  const ease = rawEase * rawEase * (3 - 2 * rawEase);
  const out = { yaw: 0, pitch: 0, roll: 0, zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };

  switch (id) {
    case "head.nod":
      out.pitch = -0.095 * Math.sin(Math.min(1, u * 1.15) * Math.PI);
      break;
    case "head.confirm": {
      const n1 = u < 0.5 ? Math.sin((u / 0.5) * Math.PI) : 0;
      const n2 = u >= 0.45 ? Math.sin(((u - 0.45) / 0.55) * Math.PI) * 0.72 : 0;
      out.pitch = -0.088 * (n1 + n2);
      break;
    }
    case "head.no":
      out.yaw = 0.105 * Math.sin(u * Math.PI * 2.5) * (1 - u * 0.35);
      break;
    case "head.tilt":
      out.roll = 0.068 * sideSign * ease;
      out.pitch = 0.015 * ease;
      break;
    case "head.turn":
      out.yaw = 0.11 * sideSign * ease;
      break;
    case "head.lift":
      out.pitch = 0.06 * s;
      break;
    case "head.recoil":
      out.pitch = 0.05 * s;
      out.zoom = -0.025 * s;
      out.shoulderL = 0.22 * s;
      out.shoulderR = 0.22 * s;
      break;
    case "head.bow":
      out.pitch = -0.11 * ease;
      out.zoom = 0.018 * ease;
      break;
    case "head.punctuate":
      out.pitch = -0.075 * Math.sin(u * Math.PI);
      out.zoom = 0.015 * s;
      break;
    case "head.weigh":
      out.roll = 0.062 * s2;
      break;
    case "torso.engage":
      out.zoom = 0.042 * ease;
      out.pitch = -0.022 * ease;
      break;
    case "torso.settle":
      out.zoom = -0.024 * ease;
      out.shoulderL = -0.28 * ease;
      out.shoulderR = -0.28 * ease;
      break;
    case "torso.shift":
      out.shiftX = 0.018 * sideSign * ease;
      out.roll = 0.02 * sideSign * ease;
      break;
    case "torso.address":
      out.yaw = 0.065 * sideSign * ease;
      out.shiftX = 0.012 * sideSign * ease;
      break;
    case "shoulder.shrug":
      out.shoulderL = 0.85 * ease;
      out.shoulderR = 0.85 * ease;
      out.roll = 0.028 * sideSign * ease;
      break;
    case "shoulder.one":
      if (sideSign > 0) out.shoulderR = 0.85 * ease;
      else out.shoulderL = 0.85 * ease;
      out.roll = 0.036 * sideSign * ease;
      break;
    case "shoulder.breathe":
      out.shoulderL = 0.34 * s;
      out.shoulderR = 0.34 * s;
      out.zoom = 0.01 * s;
      break;
    case "shoulder.guard":
      out.shoulderL = 0.62 * ease;
      out.shoulderR = 0.62 * ease;
      out.pitch = -0.028 * ease;
      break;
    default:
      break;
  }
  return out;
}

const MOTION_ONLY_ACTIONS = new Set([
  "head.nod", "head.confirm", "head.no", "head.tilt", "head.turn",
  "head.lift", "head.recoil", "head.bow", "head.punctuate", "head.weigh",
  "torso.engage", "torso.settle", "torso.shift", "torso.address",
  "shoulder.shrug", "shoulder.one", "shoulder.breathe", "shoulder.guard",
]);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep01(t) {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function makeFeatheredMaskCanvas(w, h, rxRatio = 0.44, ryRatio = 0.43, innerRatio = 0.60) {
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

// WebGL1 Edge-Safe Volumetric Depth-Warp Shaders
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

void main() {
  // Cover framing tuned for portrait phone video call (390x844):
  // keep full face + hair + shoulders comfortably framed with clean headroom under top status bar
  float cAsp = u_canvasSize.x / max(1.0, u_canvasSize.y);
  float iAsp = u_imgSize.x / max(1.0, u_imgSize.y);
  vec2 uv = v_uv;

  if (cAsp < iAsp) {
    // Fit slightly wider (~4.5%) and shift gently down for clean studio headroom with ZERO bottom edge stretch
    float scaleX = (cAsp / iAsp) * 1.045;
    uv.x = (uv.x - 0.5) * scaleX + 0.5;
    uv.y = (uv.y - 0.042) * 1.042;
  } else {
    float scaleY = iAsp / cAsp;
    uv.y = uv.y * scaleY + (1.0 - scaleY) * 0.14;
  }

  // Gentle engage/settle zoom around face center
  float zoom = 1.0 + u_body.x + u_breath * 0.004;
  vec2 pivot = vec2(0.5, 0.42);
  uv = (uv - pivot) / zoom + pivot;

  // Read smooth portrait depth map (0 = studio backdrop, 1 = front of face)
  vec2 dUv = clamp(uv, 0.004, 0.996);
  float depth = texture2D(u_depth, dUv).r;

  // Strict border fade so hair crown at top edge NEVER smears or pulls out-of-frame pixels!
  float edgeFade = smoothstep(0.03, 0.16, uv.y)
                 * smoothstep(0.99, 0.90, uv.y)
                 * smoothstep(0.02, 0.10, uv.x)
                 * smoothstep(0.98, 0.90, uv.x);

  float headMask = smoothstep(0.72, 0.54, uv.y) * smoothstep(0.06, 0.36, depth) * edgeFade;
  float torsoMask = smoothstep(0.58, 0.78, uv.y) * smoothstep(0.04, 0.28, depth)
                  * smoothstep(0.995, 0.93, uv.y);
  float leftSh = exp(-pow((uv.x - 0.22) / 0.22, 2.0));
  float rightSh = exp(-pow((uv.x - 0.78) / 0.22, 2.0));

  // Gentle roll around neck/head pivot weighted by edge-safe headMask
  float roll = u_head.z * headMask;
  if (abs(roll) > 0.0001) {
    vec2 rp = vec2(0.5, 0.54);
    vec2 q = uv - rp;
    float cr = cos(roll);
    float sr = sin(roll);
    q.x *= iAsp;
    vec2 rq = vec2(q.x * cr - q.y * sr, q.x * sr + q.y * cr);
    rq.x /= iAsp;
    uv = rq + rp;
  }

  // Modest volumetric depth-based parallax for head yaw & pitch
  vec2 parallax = vec2(
    -u_head.x * 0.038 * depth * headMask,
    u_head.y * 0.030 * depth * headMask
  );

  // Torso shift, shoulder shrugs, and gentle chest breathing
  float shLift = (u_body.z * leftSh + u_body.w * rightSh) * 0.032
               + u_breath * 0.006 * (0.5 + 0.5 * (leftSh + rightSh));
  vec2 bodyShift = vec2(
    -u_body.y * torsoMask,
    shLift * torsoMask
  );

  vec2 finalUv = uv + parallax + bodyShift;

  // Above top edge (headroom above hair) -> sample clean studio wall color smoothly from top corners
  if (finalUv.y < 0.004) {
    vec4 studioTop = mix(texture2D(u_tex, vec2(0.03, 0.02)), texture2D(u_tex, vec2(0.97, 0.02)), clamp(v_uv.x, 0.0, 1.0));
    gl_FragColor = studioTop;
    return;
  }
  // Below bottom edge (below dark shirt) -> extend dark shirt cleanly
  vec2 clampedUv = clamp(finalUv, 0.004, 0.996);
  gl_FragColor = texture2D(u_tex, clampedUv);
}
`;

export class AvatarController {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.options = options;
    this.assetBase = (options.assetBase || "./assets/jess").replace(/\/$/, "");
    this.manifest = null;

    // Image cache (relPath -> HTMLImageElement | ImageBitmap)
    this._images = new Map();
    this._pendingLoads = new Map();
    this._loadPromise = null;
    this._ready = false;

    // Offscreen compositor canvas (768x1024)
    this._compCanvas = document.createElement("canvas");
    this._compCanvas.width = 768;
    this._compCanvas.height = 1024;
    this._compCtx = this._compCanvas.getContext("2d", { alpha: false });

    // Scratch canvases for feathered mouth & eye patches
    this._mouthScratch = document.createElement("canvas");
    this._mouthCtx = this._mouthScratch.getContext("2d");
    this._mouthMask = null;

    this._eyeScratch = document.createElement("canvas");
    this._eyeCtx = this._eyeScratch.getContext("2d");
    this._eyeMask = null;

    // WebGL1 state (falls back cleanly to Canvas2D if unavailable)
    this._gl = null;
    this._glReady = false;
    this._glProg = null;
    this._glTex = null;
    this._glDepthTex = null;
    this._depthUploaded = false;
    this._ctx2d = null;

    // Dialogue & animation state
    this._dialogueState = "idle";
    this._curEmotion = "calm";
    this._targetEmotion = "calm";
    this._targetEmotionRaw = "neutral";
    this._curEmotionIntensity = 1.0;
    this._targetEmotionIntensity = 1.0;
    this._emotionSpeed = 6.5;
    this._activeFamily = "neutral";

    // Visemes
    this._curVisemes = {};
    this._targetVisemes = {};
    for (const v of VISEME_LIST) {
      this._curVisemes[v] = v === "rest" ? 1 : 0;
      this._targetVisemes[v] = v === "rest" ? 1 : 0;
    }
    this._visemeSpeed = 24.0;

    // Active action
    this._activeAction = null;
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

  _initRenderer() {
    try {
      const gl = this.canvas.getContext("webgl", {
        alpha: false,
        antialias: true,
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance",
      });
      if (gl) {
        const vs = this._compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
        const fs = this._compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
        const prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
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
          return;
        }
      }
    } catch {
      // Fallback to Canvas2D
    }
    this._ctx2d = this.canvas.getContext("2d", { alpha: false });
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

  /**
   * Drop-in async loader compatible with app.js:
   *   await avatar.load(AVATAR_MODEL_URL, AVATAR_EXPRESSIONS_URL, onProgress)
   * Accepts either an asset directory URL ("./assets/jess") or a manifest.json URL.
   */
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
      const resp = await fetch(`${this.assetBase}/manifest.json`);
      if (!resp.ok) throw new Error(`Failed to load Jess manifest (${resp.status})`);
      this.manifest = await resp.json();
      report(0.15);

      const W = this.manifest.width || 768;
      const H = this.manifest.height || 1024;
      this._compCanvas.width = W;
      this._compCanvas.height = H;

      if (this.manifest.visemeBox) {
        this._mouthScratch.width = this.manifest.visemeBox.w;
        this._mouthScratch.height = this.manifest.visemeBox.h;
        this._mouthMask = makeFeatheredMaskCanvas(
          this.manifest.visemeBox.w,
          this.manifest.visemeBox.h,
          0.44,
          0.43,
          0.60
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

      // Stage 1: Critical core (neutral + depth + calm)
      await Promise.all([
        this._loadImage(this.manifest.neutral),
        this._loadImage(this.manifest.depth),
        this.manifest.emotions?.calm?.full ? this._loadImage(this.manifest.emotions.calm.full) : null,
      ]);
      this._ready = true;
      this._renderFrame();
      report(0.35);

      // Stage 2: Preload all 6 emotions + intermediates + all per-emotion blink/gaze patches + all 4 viseme families
      const preloadPaths = [];
      for (const emo of BASE_EMOTIONS) {
        const entry = this.manifest.emotions?.[emo];
        if (entry?.full) preloadPaths.push(entry.full);
        if (entry?.mid) preloadPaths.push(entry.mid);
      }
      if (this.manifest.eyesByEmotion) {
        for (const emap of Object.values(this.manifest.eyesByEmotion)) {
          for (const rel of Object.values(emap)) preloadPaths.push(rel);
        }
      } else if (this.manifest.eyes) {
        for (const rel of Object.values(this.manifest.eyes)) preloadPaths.push(rel);
      }
      if (this.manifest.visemes) {
        for (const famMap of Object.values(this.manifest.visemes)) {
          for (const rel of Object.values(famMap)) preloadPaths.push(rel);
        }
      }

      // Deduplicate & load in parallel batches so progress bar moves smoothly
      const uniqueStage2 = [...new Set(preloadPaths)];
      let done = 0;
      const batchSize = 12;
      for (let i = 0; i < uniqueStage2.length; i += batchSize) {
        const batch = uniqueStage2.slice(i, i + batchSize);
        await Promise.all(batch.map((p) => this._loadImage(p).catch(() => null)));
        done += batch.length;
        report(0.35 + 0.55 * (done / Math.max(1, uniqueStage2.length)));
      }

      // Stage 3: Preload common call actions (non-blocking tail or quick batch)
      const commonActPaths = [];
      for (const aid of PRELOAD_ACTIONS) {
        const a = this.manifest.actions?.[aid];
        if (a?.frame) commonActPaths.push(a.frame);
        if (a?.frameMid) commonActPaths.push(a.frameMid);
      }
      const uniqueAct = [...new Set(commonActPaths)];
      for (let i = 0; i < uniqueAct.length; i += 10) {
        await Promise.all(uniqueAct.slice(i, i + 10).map((p) => this._loadImage(p).catch(() => null)));
      }
      report(1.0);
      this._renderFrame();
      return this;
    })();

    return this._loadPromise;
  }

  _loadImage(relPath) {
    if (!relPath) return Promise.resolve(null);
    if (this._images.has(relPath)) return Promise.resolve(this._images.get(relPath));
    if (this._pendingLoads.has(relPath)) return this._pendingLoads.get(relPath);

    const p = new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const finish = () => {
          this._images.set(relPath, img);
          this._pendingLoads.delete(relPath);
          resolve(img);
        };
        if (img.decode) img.decode().then(finish, finish);
        else finish();
      };
      img.onerror = (e) => {
        this._pendingLoads.delete(relPath);
        reject(e);
      };
      img.src = `${this.assetBase}/${relPath}`;
    });
    this._pendingLoads.set(relPath, p);
    return p;
  }

  _getImg(relPath) {
    if (!relPath) return null;
    const cached = this._images.get(relPath);
    if (cached) return cached;
    this._loadImage(relPath).catch(() => {});
    return null;
  }

  _uploadDepthTexture() {
    if (!this._glReady || this._depthUploaded || !this.manifest) return;
    const depthImg = this._images.get(this.manifest.depth);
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
    this._images.clear();
    this._pendingLoads.clear();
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
    this._activeAction = null;
    this.setEmotion("calm", 0.85, { transitionSpeed: 10.0 });
    this._headTarget = { yaw: 0, pitch: 0, roll: 0 };
    if (this.director) {
      this.director.gazeKey = null;
      this.director.gazeWeight = 0;
      this.director.setDialogueState("listening");
    }
  }

  playAction(rawId, options = {}) {
    if (!rawId) return false;
    const id = ACTION_ALIASES[rawId] || rawId;
    const isSpeaking = this._isSpeakingNow();
    if (isSpeaking && OUT_OF_SPEECH_ONLY.has(id) && !options.force) {
      return false;
    }

    this._lastActionId = id;
    if (this.director) this.director.notifyActionPlayed(id);

    if (id === "blink") {
      if (this.director) this.director.triggerBlink();
      return true;
    }

    const meta = this.manifest?.actions?.[id];
    const isMotion = MOTION_ONLY_ACTIONS.has(id);
    if (!meta && !isMotion) return false;

    const side = options.side || (meta?.frameAlt && Math.random() < 0.5 ? "alt" : "primary");
    const useAlt = side === "alt" && !!meta?.frameAlt;
    const framePath = useAlt ? meta.frameAlt : meta?.frame || null;
    const frameMidPath = useAlt ? (meta?.frameAltMid || null) : (meta?.frameMid || null);
    const anchorKey = useAlt ? `act:${id}:alt` : `act:${id}`;
    const sideSign = side === "alt" || side === "left" ? -1 : 1;

    const duration = Math.max(0.2, Number(options.duration) || meta?.duration || 1.0);
    const strength = clamp(Number(options.strength ?? 1.0), 0.1, 1.0);

    // Pre-decode frame before starting timer if not yet cached, preventing mid-action pop/flicker
    const startAction = () => {
      this._activeAction = {
        id,
        isMotion,
        framePath,
        frameMidPath,
        anchorKey,
        sideSign,
        duration,
        strength,
        t: 0,
      };
    };

    if (!isMotion && framePath && !this._images.has(framePath)) {
      const loaders = [this._loadImage(framePath)];
      if (frameMidPath) loaders.push(this._loadImage(frameMidPath));
      Promise.all(loaders).then(startAction).catch(() => {});
    } else {
      startAction();
    }
    return true;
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
    this._activeFamily = mapped.family;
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
    if (rot.yaw != null) this._headTarget.yaw = clamp(rot.yaw, -0.30, 0.30);
    if (rot.pitch != null) this._headTarget.pitch = clamp(rot.pitch, -0.22, 0.22);
    if (rot.roll != null) this._headTarget.roll = clamp(rot.roll, -0.20, 0.20);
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

  /**
   * Computes compatible shape telemetry (jawOpen, mouthPress_L) plus rich Jess runtime debug info.
   */
  getDebugState() {
    const cv = this._curVisemes;
    const pbm = cv.PBM || 0;
    const fv = cv.FV || 0;
    const rawJaw =
      (cv.A || 0) * 0.72 +
      (cv.O || 0) * 0.54 +
      (cv.KGH || 0) * 0.46 +
      (cv.TDNL || 0) * 0.34 +
      (cv.E || 0) * 0.30 +
      (cv.R || 0) * 0.26 +
      (cv.U || 0) * 0.24 +
      (cv.SHZH || 0) * 0.22 +
      (this._activeAction?.id === "jaw.drop" ? 0.85 : 0);
    // Strict PBM closure suppresses jawOpen
    const jawOpen = pbm > 0.35 ? clamp(rawJaw * (1 - pbm), 0, 0.08) : clamp(rawJaw, 0, 1);
    const mouthPress = clamp(pbm * 0.96 + fv * 0.35, 0, 1);

    const targetEmotions = {};
    if (this._targetEmotionRaw) {
      targetEmotions[this._targetEmotionRaw] = Number(this._targetEmotionIntensity.toFixed(2));
    }
    targetEmotions[this._targetEmotion] = Number(this._targetEmotionIntensity.toFixed(2));

    return {
      ready: this._ready,
      webgl: this._glReady,
      fps: this._fps,
      dialogueState: this._dialogueState,
      emotion: this._curEmotion,
      emotionRaw: this._targetEmotionRaw,
      emotionIntensity: Number(this._curEmotionIntensity.toFixed(2)),
      visemeFamily: this._activeFamily,
      activeAction: this._activeAction?.id || null,
      lastActionId: this._lastActionId,
      blinkPhase: Number((this.director?.blinkPhase || 0).toFixed(2)),
      gazeKey: this.director?.gazeKey || null,
      loadedImages: this._images.size,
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

  _isSpeakingNow() {
    if (this._dialogueState === "speaking") return true;
    for (const v of VISEME_LIST) {
      if (v !== "rest" && (this._curVisemes[v] > 0.08 || this._targetVisemes[v] > 0.08)) {
        return true;
      }
    }
    return false;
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

    // 2. Viseme smoothing (snappy PBM closure)
    const pbmSnap = this._targetVisemes.PBM > 0.4 ? 36.0 : this._visemeSpeed;
    const vAlpha = 1 - Math.exp(-pbmSnap * dt);
    for (const v of VISEME_LIST) {
      this._curVisemes[v] += (this._targetVisemes[v] - this._curVisemes[v]) * vAlpha;
    }

    // 3. Active action progress
    let motion = { yaw: 0, pitch: 0, roll: 0, zoom: 0, shiftX: 0, shoulderL: 0, shoulderR: 0 };
    if (this._activeAction) {
      this._activeAction.t += dt;
      const u = clamp(this._activeAction.t / this._activeAction.duration, 0, 1);
      if (this._activeAction.isMotion) {
        const m = evalMotionAction(this._activeAction.id, u, this._activeAction.sideSign);
        const st = this._activeAction.strength;
        motion = {
          yaw: m.yaw * st,
          pitch: m.pitch * st,
          roll: m.roll * st,
          zoom: m.zoom * st,
          shiftX: m.shiftX * st,
          shoulderL: m.shoulderL * st,
          shoulderR: m.shoulderR * st,
        };
      }
      if (u >= 1) this._activeAction = null;
    }

    // 4. Behavior director
    if (this.director) {
      const suggested = this.director.update(dt, {
        isSpeaking: this._isSpeakingNow(),
        hasActiveAction: !!this._activeAction,
      });
      if (suggested) this.playAction(suggested.id, suggested.options);
    }

    // 5. Smooth head & body damping (zero idle left-right wandering!)
    const hAlpha = 1 - Math.exp(-9.0 * dt);
    this._headCur.yaw += (this._headTarget.yaw + motion.yaw - this._headCur.yaw) * hAlpha;
    this._headCur.pitch += (this._headTarget.pitch + motion.pitch - this._headCur.pitch) * hAlpha;
    this._headCur.roll += (this._headTarget.roll + motion.roll - this._headCur.roll) * hAlpha;

    this._bodyCur.zoom += (motion.zoom - this._bodyCur.zoom) * hAlpha;
    this._bodyCur.shiftX += (motion.shiftX - this._bodyCur.shiftX) * hAlpha;
    this._bodyCur.shoulderL += (motion.shoulderL - this._bodyCur.shoulderL) * hAlpha;
    this._bodyCur.shoulderR += (motion.shoulderR - this._bodyCur.shoulderR) * hAlpha;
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

  _renderComposite() {
    if (!this.manifest) return false;
    const ctx = this._compCtx;
    const W = this._compCanvas.width;
    const H = this._compCanvas.height;

    const neutralImg = this._getImg(this.manifest.neutral);
    if (!neutralImg) return false;

    // Detect active speech visemes up front
    let top1 = null, w1 = 0, top2 = null, w2 = 0;
    for (const v of VISEME_LIST) {
      if (v === "rest") continue;
      const w = this._curVisemes[v] || 0;
      if (w > w1) {
        top2 = top1; w2 = w1;
        top1 = v; w1 = w;
      } else if (w > w2) {
        top2 = v; w2 = w;
      }
    }
    const mouthActive = !!(top1 && w1 > 0.05);

    // 1. Base neutral frame
    ctx.globalAlpha = 1;
    ctx.drawImage(neutralImg, 0, 0, W, H);

    // 2. Two-stage emotion blend (neutral -> emo_50 -> emo_full)
    // When speaking during extreme open-mouth emotions (laughter/surprise), gently cap base intensity
    // at ~0.62 so wide laughing teeth never peek outside the feathered viseme mouth patch!
    let activeAnchorKey = "neutral";
    const emoEntry = this.manifest.emotions?.[this._curEmotion];
    let ei = clamp(this._curEmotionIntensity, 0, 1);
    if (mouthActive && (this._curEmotion === "laughter" || this._curEmotion === "surprise")) {
      ei = Math.min(ei, 0.62);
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

    // 3. Two-stage Facial Action overlay (01-35) with _50 intermediate support to eliminate ghosting
    let actAlpha = 0;
    if (this._activeAction && !this._activeAction.isMotion && this._activeAction.framePath) {
      const actImg = this._getImg(this._activeAction.framePath);
      const midImg = this._activeAction.frameMidPath ? this._getImg(this._activeAction.frameMidPath) : null;
      if (actImg) {
        const u = clamp(this._activeAction.t / this._activeAction.duration, 0, 1);
        const rawEnv = u < 0.24 ? u / 0.24 : u > 0.72 ? (1 - u) / 0.28 : 1.0;
        actAlpha = clamp(smoothstep01(rawEnv) * this._activeAction.strength, 0, 1);

        if (midImg) {
          if (actAlpha <= 0.5) {
            ctx.globalAlpha = actAlpha * 2.0;
            ctx.drawImage(midImg, 0, 0, W, H);
          } else {
            ctx.globalAlpha = 1;
            ctx.drawImage(midImg, 0, 0, W, H);
            ctx.globalAlpha = (actAlpha - 0.5) * 2.0;
            ctx.drawImage(actImg, 0, 0, W, H);
          }
        } else {
          ctx.globalAlpha = actAlpha;
          ctx.drawImage(actImg, 0, 0, W, H);
        }

        if (actAlpha > 0.45 && this.manifest.anchors?.[this._activeAction.anchorKey]) {
          activeAnchorKey = this._activeAction.anchorKey;
        }
      }
    }
    ctx.globalAlpha = 1;

    const refAnchors = this.manifest.anchors?.neutral;
    const curAnchors = this.manifest.anchors?.[activeAnchorKey] || refAnchors;

    // 4. Viseme mouth patch compositing
    const famMap = this.manifest.visemes?.[this._activeFamily] || this.manifest.visemes?.neutral;
    if (mouthActive && famMap && this.manifest.visemeBox) {
      const p1 = this._getImg(famMap[top1]) || this._getImg(this.manifest.visemes?.neutral?.[top1]);
      this._drawFeatheredPatch(
        p1, this.manifest.visemeBox, refAnchors?.mouth, curAnchors?.mouth,
        this._mouthScratch, this._mouthCtx, this._mouthMask, Math.min(1, w1 * 1.18)
      );
      if (top2 && w2 > 0.14 && top1 !== "PBM") {
        const p2 = this._getImg(famMap[top2]) || this._getImg(this.manifest.visemes?.neutral?.[top2]);
        this._drawFeatheredPatch(
          p2, this.manifest.visemeBox, refAnchors?.mouth, curAnchors?.mouth,
          this._mouthScratch, this._mouthCtx, this._mouthMask, Math.min(0.55, w2 * 0.65)
        );
      }
    }

    // 5. Per-Emotion Eye Gaze & Blink patch compositing (ZERO double eyelid or brow smear!)
    if (this.manifest.eyeBox && this.director) {
      const eyeEmoKey = ei > 0.35 && this.manifest.eyesByEmotion?.[this._curEmotion]
        ? this._curEmotion
        : "neutral";
      const eyeSet = this.manifest.eyesByEmotion?.[eyeEmoKey] || this.manifest.eyes;

      const actId = this._activeAction?.id || "";
      const actOwnsUpperFace = actAlpha > 0.15 && (
        actId.startsWith("gaze.") ||
        actId.startsWith("brow.") ||
        actId.startsWith("eyes.") ||
        actId.startsWith("nose.") ||
        actId === "wink" ||
        actId === "jaw.drop"
      );

      const gw = this.director.gazeWeight || 0;
      const gk = this.director.gazeKey;
      if (gk && gw > 0.03 && !actOwnsUpperFace) {
        const gImg = this._getImg(eyeSet?.[gk]) || this._getImg(this.manifest.eyes?.[gk]);
        this._drawFeatheredPatch(
          gImg, this.manifest.eyeBox, refAnchors?.eyes, curAnchors?.eyes,
          this._eyeScratch, this._eyeCtx, this._eyeMask, gw
        );
      }

      const bp = this.director.blinkPhase || 0;
      if (bp > 0.04 && actId !== "wink" && !(actOwnsUpperFace && actAlpha > 0.5)) {
        const halfImg = this._getImg(eyeSet?.blink_half) || this._getImg(this.manifest.eyes?.blink_half);
        const fullImg = this._getImg(eyeSet?.blink_full) || this._getImg(this.manifest.eyes?.blink_full);
        if (bp < 0.45 && halfImg) {
          this._drawFeatheredPatch(
            halfImg, this.manifest.eyeBox, refAnchors?.eyes, curAnchors?.eyes,
            this._eyeScratch, this._eyeCtx, this._eyeMask, clamp(bp / 0.45, 0, 1)
          );
        } else if (fullImg) {
          // Draw clean full-blink patch directly (avoid stacking half + full double eyelids!)
          const fullAlpha = bp >= 0.72 ? 1.0 : clamp((bp - 0.35) / 0.37, 0, 1);
          this._drawFeatheredPatch(
            fullImg, this.manifest.eyeBox, refAnchors?.eyes, curAnchors?.eyes,
            this._eyeScratch, this._eyeCtx, this._eyeMask, fullAlpha
          );
        }
      }
    }

    return true;
  }

  _renderFrame() {
    if (!this._renderComposite()) return;
    const breath = 0.5 - 0.5 * Math.cos(this._clock * ((2 * Math.PI) / 4.2));

    if (this._glReady) {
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
      const scale = Math.max(cw / iw, ch / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      const dx = (cw - dw) * 0.5;
      const dy = (ch - dh) * 0.14;
      ctx.drawImage(this._compCanvas, dx, dy, dw, dh);
    }
  }
}
