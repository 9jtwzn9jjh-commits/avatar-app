import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * Reusable real-time 3D Avatar Controller (v6).
 * Loads ict_head.glb + expressions.json and drives:
 *   - 53 ICT-FaceKit morph targets with conversational speech tuning & smile preservation
 *   - 3-bone weighted neck/head deformation (BustRoot -> NeckBone -> HeadBone)
 *   - eyeball saccades (Eye_L, Eye_R parented to HeadBone), viewer-locked by default
 *   - seamless bust-bottom fade into the radial studio backdrop
 *   - LIVE interactive control (smooth emotion transitions, visemes, audio-level lip sync,
 *     blinks, glances, subtle idle breathing) + prebaked timeline evaluation
 */
export class AvatarController {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.width = options.width || canvas.clientWidth || 1080;
    this.height = options.height || canvas.clientHeight || 1080;
    this.pixelRatio = options.pixelRatio || Math.min(window.devicePixelRatio || 1, 2);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x181b22);

    const aspect = this.width / this.height;
    this.camera = new THREE.PerspectiveCamera(25, aspect, 0.05, 10.0);
    // Closer portrait framing: head fills frame nicely while keeping full crown & fading bust inside
    this.camera.position.set(0.0, 0.056, 0.87);
    this.camera.lookAt(0.0, 0.048, 0.0);

    this.backdropRawTexture = null;
    this._setupLighting();
    this._setupBackdrop();

    this.headRig = null;
    this.neckBone = null;
    this.headBone = null;
    this.headMeshes = [];
    this.eyeL = null;
    this.eyeR = null;
    this.expressions = null;
    this.timeline = null;

    // Live interactive state
    this._liveRunning = false;
    this._liveRafId = null;
    this._lastTimeMs = 0;
    this._elapsed = 0;
    this._idleEnabled = true;

    this._targetEmotionWeights = { neutral: 1.0 };
    this._currentEmotionWeights = { neutral: 1.0 };
    this._emotionSpeed = 7.5;

    this._targetVisemeWeights = {};
    this._currentVisemeWeights = {};
    this._visemeSpeed = 22.0;

    this._targetExtraShapes = {};
    this._currentExtraShapes = {};

    this._headOverride = null; // null => derive from active emotion headOffset
    this._currentHead = { yaw: 0, pitch: 0, roll: 0 };

    this._gazeTarget = { yaw: 0, pitch: 0 }; // 0,0 = looking straight at the viewer
    this._currentGaze = { yaw: 0, pitch: 0 };
    this._activeGlance = null;
    this._glanceTimer = 0;
    this._nextGlanceIn = 9.0 + Math.random() * 6.0;
    this._activeNod = null;
    this._lastAppliedShapes = {};

    this._blinkTimer = 0;
    this._nextBlinkIn = 2.8;
    this._blinkPhase = -1; // >=0 while blinking

    // Optional live audio analyser for automatic mouth movement
    this._audioCtx = null;
    this._analyser = null;
    this._audioData = null;
    this._audioSource = null;
    this._audioMouthLevel = 0;
  }

  _setupLighting() {
    const hemi = new THREE.HemisphereLight(0xdce6f5, 0x3b322e, 0.68);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff2e4, 1.56);
    key.position.set(-0.65, 0.85, 1.15);
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0xc2d4f0, 0.68);
    fill.position.set(0.95, 0.25, 0.9);
    this.scene.add(fill);

    const rim = new THREE.DirectionalLight(0xb8d0ff, 0.92);
    rim.position.set(0.45, 0.85, -1.0);
    this.scene.add(rim);

    const eyeGlint = new THREE.PointLight(0xffffff, 0.38, 3.0);
    eyeGlint.position.set(-0.18, 0.24, 0.65);
    this.scene.add(eyeGlint);
  }

  _setupBackdrop() {
    const bgCanvas = document.createElement("canvas");
    bgCanvas.width = 512;
    bgCanvas.height = 512;
    const ctx = bgCanvas.getContext("2d");
    const grad = ctx.createRadialGradient(256, 210, 30, 256, 256, 360);
    grad.addColorStop(0.0, "#2c313d");
    grad.addColorStop(0.55, "#1c2029");
    grad.addColorStop(1.0, "#101318");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);

    const tex = new THREE.CanvasTexture(bgCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.scene.background = tex;

    const rawTex = new THREE.CanvasTexture(bgCanvas);
    rawTex.colorSpace = THREE.NoColorSpace;
    rawTex.needsUpdate = true;
    this.backdropRawTexture = rawTex;
  }

  _applyBustFadeShader(material) {
    const res = new THREE.Vector2(this.width * this.pixelRatio, this.height * this.pixelRatio);
    this._bustFadeRes = res;
    const bgTex = this.backdropRawTexture;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uBackdropRaw = { value: bgTex };
      shader.uniforms.uResolution = { value: res };

      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying float vBustWorldY;"
        )
        .replace(
          "#include <project_vertex>",
          "#include <project_vertex>\nvBustWorldY = (modelMatrix * vec4(transformed, 1.0)).y;"
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nuniform sampler2D uBackdropRaw;\nuniform vec2 uResolution;\nvarying float vBustWorldY;"
        )
        .replace(
          "#include <dithering_fragment>",
          `#include <dithering_fragment>
          {
            float bustFade = smoothstep(-0.135, -0.070, vBustWorldY);
            if (bustFade < 0.999) {
              vec2 screenUv = gl_FragCoord.xy / uResolution;
              vec3 bgCol = texture2D(uBackdropRaw, screenUv).rgb;
              gl_FragColor.rgb = mix(bgCol, gl_FragColor.rgb, bustFade);
            }
          }`
        );
    };
    material.needsUpdate = true;
  }

  resize(width, height) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setSize(this.width, this.height, false);
    const aspect = this.width / this.height;
    this.camera.aspect = aspect;
    // Keep head nicely framed on both narrow portrait and wide landscape canvases
    const zDist = aspect < 0.85 ? 0.87 / Math.max(0.70, aspect * 1.06) : 0.87;
    this.camera.position.set(0.0, 0.056, Math.min(1.12, Math.max(0.84, zDist)));
    this.camera.lookAt(0.0, 0.048, 0.0);
    this.camera.updateProjectionMatrix();
    if (this._bustFadeRes) {
      this._bustFadeRes.set(this.width * this.pixelRatio, this.height * this.pixelRatio);
    }
    this.render();
  }

  async load(glbUrl, expressionsUrl, onProgress) {
    const [gltf, exprResp] = await Promise.all([
      new Promise((resolve, reject) => {
        new GLTFLoader().load(
          glbUrl,
          resolve,
          (xhr) => {
            if (onProgress && xhr.lengthComputable && xhr.total > 0) {
              onProgress(Math.min(1, xhr.loaded / xhr.total));
            }
          },
          reject
        );
      }),
      fetch(expressionsUrl).then((r) => r.json()),
    ]);

    this.expressions = exprResp;
    this.root = gltf.scene;
    this.scene.add(this.root);

    this.headRig = this.root.getObjectByName("HeadRig") || this.root;
    this.neckBone = this.root.getObjectByName("NeckBone") || null;
    this.headBone = this.root.getObjectByName("HeadBone") || null;
    this.eyeL = this.root.getObjectByName("Eye_L");
    this.eyeR = this.root.getObjectByName("Eye_R");

    this.headMeshes = [];
    this.root.traverse((obj) => {
      if (obj.isMesh && obj.morphTargetDictionary && obj.morphTargetInfluences) {
        obj.frustumCulled = false;
        this.headMeshes.push(obj);
      }
      if (obj.isMesh && obj.material) {
        if (obj.material.name === "Mat_Skin") {
          obj.material.roughness = 0.54;
          obj.material.metalness = 0.0;
          this._applyBustFadeShader(obj.material);
        } else if (obj.material.name === "Mat_Eye") {
          obj.material.roughness = 0.06;
          obj.material.metalness = 0.02;
        } else if (obj.material.name === "Mat_Teeth") {
          obj.material.roughness = 0.32;
          obj.material.metalness = 0.0;
        } else if (obj.material.name === "Mat_MouthInterior" || obj.material.name === "Mat_GumsTongue") {
          obj.material.roughness = 0.92;
          obj.material.metalness = 0.0;
        }
      }
    });
  }

  async loadTimeline(timelineUrl) {
    this.timeline = await fetch(timelineUrl).then((r) => r.json());
    return this.timeline;
  }

  getAvailableEmotions() {
    if (!this.expressions) return [];
    return Object.entries(this.expressions.emotions).map(([id, obj]) => ({
      id,
      label: obj.label || id,
    }));
  }

  getAvailableVisemes() {
    if (!this.expressions) return [];
    return Object.entries(this.expressions.visemes).map(([id, obj]) => ({
      id,
      label: obj.label || id,
      phonemes: obj.phonemes || [],
    }));
  }

  composeShapes({ visemeWeights = {}, emotionWeights = {}, extraShapes = {} }) {
    const expr = this.expressions;
    const limits = expr.limits;
    const mouthSet = new Set(limits.emotionMouthShapes || []);
    const smileSet = new Set(limits.emotionSmileShapes || []);

    let mouthDamp = 0.0;
    let smileDamp = 0.0;
    const pbmWeight = visemeWeights.PBM || 0.0;
    for (const [vName, w] of Object.entries(visemeWeights)) {
      if (w <= 0) continue;
      const mFactor = limits.visemeEmotionMouthDamping[vName] ?? 0.5;
      const sFactor = (limits.visemeEmotionSmileDamping || {})[vName] ?? 0.25;
      mouthDamp = Math.max(mouthDamp, Math.min(1.0, w * mFactor));
      smileDamp = Math.max(smileDamp, Math.min(1.0, w * sFactor));
    }

    const out = {};

    for (const [eName, ew] of Object.entries(emotionWeights)) {
      if (ew <= 1e-4) continue;
      const emo = expr.emotions[eName];
      if (!emo) continue;
      for (const [shape, val] of Object.entries(emo.shapes)) {
        let scale = 1.0;
        if (smileSet.has(shape)) {
          scale = 1.0 - smileDamp;
        } else if (mouthSet.has(shape)) {
          scale = 1.0 - mouthDamp;
        }
        out[shape] = (out[shape] || 0) + val * ew * scale;
      }
    }

    for (const [vName, vw] of Object.entries(visemeWeights)) {
      if (vw <= 1e-4) continue;
      const vis = expr.visemes[vName];
      if (!vis) continue;
      for (const [shape, val] of Object.entries(vis.shapes)) {
        out[shape] = (out[shape] || 0) + val * vw;
      }
    }

    for (const [shape, val] of Object.entries(extraShapes)) {
      out[shape] = (out[shape] || 0) + val;
    }

    if (pbmWeight > 0 && out.jawOpen) {
      const t = Math.min(1.0, pbmWeight / 0.80);
      const closure = t * t * (3.0 - 2.0 * t);
      out.jawOpen *= 1.0 - closure;
    }

    const roundSum = (out.mouthPucker || 0) + (out.mouthFunnel || 0);
    if (roundSum > 0.35) {
      const rNorm = Math.min(1.0, (roundSum - 0.35) / 0.65);
      const lowDamp = 1.0 - 0.80 * rNorm;
      if (out.mouthLowerDown_L) out.mouthLowerDown_L *= lowDamp;
      if (out.mouthLowerDown_R) out.mouthLowerDown_R *= lowDamp;
      if (out.mouthShrugLower) out.mouthShrugLower *= lowDamp;
    }

    if ((out.mouthClose || 0) > 0) {
      out.mouthClose = Math.min(out.mouthClose, (out.jawOpen || 0) * 0.9);
    }

    for (const [shape, val] of Object.entries(out)) {
      const maxW = limits.maxWeights[shape] ?? limits.defaultMax;
      out[shape] = Math.max(0.0, Math.min(maxW, val));
    }

    return out;
  }

  applyFrame({ shapes = {}, head = { yaw: 0, pitch: 0, roll: 0 }, eyes = { yaw: 0, pitch: 0 } }) {
    this._lastAppliedShapes = shapes;
    for (const mesh of this.headMeshes) {
      mesh.morphTargetInfluences.fill(0);
      const dict = mesh.morphTargetDictionary;
      for (const [name, val] of Object.entries(shapes)) {
        const idx = dict[name];
        if (idx !== undefined) {
          mesh.morphTargetInfluences[idx] = val;
        }
      }
    }

    const yaw = head.yaw || 0;
    const pitch = head.pitch || 0;
    const roll = head.roll || 0;

    if (this.neckBone && this.headBone) {
      this.neckBone.rotation.set(pitch * 0.42, yaw * 0.42, roll * 0.42, "YXZ");
      this.headBone.rotation.set(pitch * 0.58, yaw * 0.58, roll * 0.58, "YXZ");
    } else if (this.headRig) {
      this.headRig.rotation.set(pitch, yaw, roll, "YXZ");
    }

    if (this.eyeL && this.eyeR) {
      const ey = eyes.yaw || 0;
      const ep = eyes.pitch || 0;
      this.eyeL.rotation.set(ep, ey, 0, "YXZ");
      this.eyeR.rotation.set(ep, ey, 0, "YXZ");
    }
  }

  // ------------------------------------------------------------------
  // LIVE INTERACTIVE CONTROL API (for real-time dialogue & apps)
  // ------------------------------------------------------------------

  setIdleEnabled(enabled) {
    this._idleEnabled = !!enabled;
  }

  setEmotion(emotionName, intensity = 1.0, { transitionSpeed } = {}) {
    if (transitionSpeed !== undefined) this._emotionSpeed = transitionSpeed;
    const w = Math.max(0, Math.min(1, intensity));
    if (!this.expressions || !this.expressions.emotions[emotionName]) {
      this._targetEmotionWeights = { neutral: 1.0 };
      return;
    }
    if (emotionName === "neutral" || w >= 0.999) {
      this._targetEmotionWeights = { [emotionName]: w };
    } else {
      this._targetEmotionWeights = { [emotionName]: w, neutral: 1.0 - w };
    }
  }

  setEmotionWeights(weightsMap, { transitionSpeed } = {}) {
    if (transitionSpeed !== undefined) this._emotionSpeed = transitionSpeed;
    this._targetEmotionWeights = { ...(weightsMap || { neutral: 1.0 }) };
  }

  setViseme(visemeName, weight = 1.0) {
    if (!visemeName || visemeName === "rest" || weight <= 1e-4) {
      this._targetVisemeWeights = {};
    } else {
      this._targetVisemeWeights = { [visemeName]: Math.max(0, Math.min(1, weight)) };
    }
  }

  setVisemeWeights(weightsMap) {
    this._targetVisemeWeights = { ...(weightsMap || {}) };
  }

  setExtraShapes(shapesMap) {
    this._targetExtraShapes = { ...(shapesMap || {}) };
  }

  setHeadTarget(rot) {
    // Pass null to return to automatic emotion-driven head offset
    this._headOverride = rot ? { yaw: rot.yaw || 0, pitch: rot.pitch || 0, roll: rot.roll || 0 } : null;
  }

  setGazeTarget({ yaw = 0, pitch = 0 } = {}) {
    this._gazeTarget = { yaw, pitch };
  }

  glance({ yaw = 0.16, pitch = -0.04, duration = 0.42 } = {}) {
    this._activeGlance = { yaw, pitch, duration: Math.max(0.15, duration), t: 0 };
  }

  triggerBlink() {
    this._blinkPhase = 0;
  }

  nod({ strength = 0.065, duration = 0.48 } = {}) {
    this._activeNod = { strength, duration: Math.max(0.2, duration), t: 0 };
  }

  getDebugState() {
    return {
      running: this._liveRunning,
      emotions: { ...this._currentEmotionWeights },
      targetEmotions: { ...this._targetEmotionWeights },
      visemes: { ...this._currentVisemeWeights },
      targetVisemes: { ...this._targetVisemeWeights },
      jawOpen: this._lastAppliedShapes.jawOpen || 0,
      mouthPress_L: this._lastAppliedShapes.mouthPress_L || 0,
      mouthPress_R: this._lastAppliedShapes.mouthPress_R || 0,
      head: { ...this._currentHead },
      gaze: { ...this._currentGaze },
    };
  }

  setMouthFromAudioLevel(level) {
    this._audioMouthLevel = Math.max(0, Math.min(1, level));
  }

  attachAudioElement(audioEl) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!this._audioCtx) this._audioCtx = new AudioCtx();
    if (this._audioCtx.state === "suspended") this._audioCtx.resume();
    this._analyser = this._audioCtx.createAnalyser();
    this._analyser.fftSize = 256;
    this._audioData = new Uint8Array(this._analyser.frequencyBinCount);
    this._audioSource = this._audioCtx.createMediaElementSource(audioEl);
    this._audioSource.connect(this._analyser);
    this._analyser.connect(this._audioCtx.destination);
  }

  startLiveLoop() {
    if (this._liveRunning) return;
    this._liveRunning = true;
    this._lastTimeMs = performance.now();
    const step = (nowMs) => {
      if (!this._liveRunning) return;
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this._lastTimeMs) / 1000));
      this._lastTimeMs = nowMs;
      this.stepLive(dt);
      this._liveRafId = requestAnimationFrame(step);
    };
    this._liveRafId = requestAnimationFrame(step);
  }

  stopLiveLoop() {
    this._liveRunning = false;
    if (this._liveRafId !== null) {
      cancelAnimationFrame(this._liveRafId);
      this._liveRafId = null;
    }
  }

  stepLive(dt) {
    if (!this.expressions) return;
    this._elapsed += dt;

    const dampMap = (cur, tgt, speed) => {
      const alpha = 1 - Math.exp(-speed * dt);
      const keys = new Set([...Object.keys(cur), ...Object.keys(tgt)]);
      for (const k of keys) {
        const v = (cur[k] || 0) + ((tgt[k] || 0) - (cur[k] || 0)) * alpha;
        if (Math.abs(v) < 1e-4 && !(k in tgt)) delete cur[k];
        else cur[k] = v;
      }
    };

    dampMap(this._currentEmotionWeights, this._targetEmotionWeights, this._emotionSpeed);
    dampMap(this._currentVisemeWeights, this._targetVisemeWeights, this._visemeSpeed);
    dampMap(this._currentExtraShapes, this._targetExtraShapes, 16.0);

    // Optional live audio analyser RMS -> smooth mouth opening
    let audioLevel = this._audioMouthLevel;
    if (this._analyser && this._audioData) {
      this._analyser.getByteTimeDomainData(this._audioData);
      let sum = 0;
      for (let i = 0; i < this._audioData.length; i++) {
        const s = (this._audioData[i] - 128) / 128;
        sum += s * s;
      }
      const rms = Math.sqrt(sum / this._audioData.length);
      audioLevel = Math.max(audioLevel, Math.min(1, Math.max(0, (rms - 0.015) * 4.5)));
    }

    // Blink envelope (smooth 160ms blink)
    let blinkVal = 0;
    if (this._idleEnabled) {
      this._blinkTimer += dt;
      if (this._blinkPhase < 0 && this._blinkTimer >= this._nextBlinkIn) {
        this._blinkPhase = 0;
        this._blinkTimer = 0;
        this._nextBlinkIn = 2.6 + Math.random() * 2.4;
      }
    }
    if (this._blinkPhase >= 0) {
      this._blinkPhase += dt / 0.16;
      if (this._blinkPhase >= 1.0) {
        this._blinkPhase = -1;
      } else {
        blinkVal = Math.sin(this._blinkPhase * Math.PI);
      }
    }

    const extra = { ...this._currentExtraShapes };
    if (blinkVal > 1e-3) {
      extra.eyeBlink_L = Math.max(extra.eyeBlink_L || 0, blinkVal);
      extra.eyeBlink_R = Math.max(extra.eyeBlink_R || 0, blinkVal);
    }
    if (audioLevel > 0.02 && Object.keys(this._currentVisemeWeights).length === 0) {
      extra.jawOpen = (extra.jawOpen || 0) + audioLevel * 0.36;
      extra.mouthLowerDown_L = (extra.mouthLowerDown_L || 0) + audioLevel * 0.10;
      extra.mouthLowerDown_R = (extra.mouthLowerDown_R || 0) + audioLevel * 0.10;
    }

    const shapes = this.composeShapes({
      visemeWeights: this._currentVisemeWeights,
      emotionWeights: this._currentEmotionWeights,
      extraShapes: extra,
    });

    // Head target: either explicit override or weighted sum of active emotion headOffsets
    let targetHead = { yaw: 0, pitch: 0, roll: 0 };
    if (this._headOverride) {
      targetHead = { ...this._headOverride };
    } else {
      for (const [eName, w] of Object.entries(this._currentEmotionWeights)) {
        const off = this.expressions.emotions[eName]?.headOffset;
        if (!off || w <= 1e-4) continue;
        targetHead.yaw += (off.yaw || 0) * w;
        targetHead.pitch += (off.pitch || 0) * w;
        targetHead.roll += (off.roll || 0) * w;
      }
    }

    // Gentle front-facing idle breathing motion (never darts around)
    if (this._idleEnabled) {
      const t = this._elapsed;
      targetHead.pitch += Math.sin(t * 1.15) * 0.012;
      targetHead.yaw += Math.sin(t * 0.62) * 0.012;
      targetHead.roll += Math.sin(t * 0.83 + 1.2) * 0.010;

      // Occasional brief glance aside and back (~every 10-16s, 0.38s duration)
      this._glanceTimer += dt;
      if (!this._activeGlance && this._glanceTimer >= this._nextGlanceIn) {
        this._glanceTimer = 0;
        this._nextGlanceIn = 10.0 + Math.random() * 6.5;
        const dir = Math.random() < 0.5 ? -1 : 1;
        this.glance({ yaw: dir * (0.12 + Math.random() * 0.04), pitch: -0.02, duration: 0.38 });
      }
    }

    if (this._activeNod) {
      this._activeNod.t += dt;
      const u = this._activeNod.t / this._activeNod.duration;
      if (u >= 1.0) {
        this._activeNod = null;
      } else {
        targetHead.pitch += Math.sin(u * Math.PI) * this._activeNod.strength;
      }
    }

    const hAlpha = 1 - Math.exp(-6.0 * dt);
    this._currentHead.yaw += (targetHead.yaw - this._currentHead.yaw) * hAlpha;
    this._currentHead.pitch += (targetHead.pitch - this._currentHead.pitch) * hAlpha;
    this._currentHead.roll += (targetHead.roll - this._currentHead.roll) * hAlpha;

    // Gaze: viewer-locked by default, with optional brief glance
    let targetGaze = { ...this._gazeTarget };
    if (this._activeGlance) {
      this._activeGlance.t += dt;
      const u = this._activeGlance.t / this._activeGlance.duration;
      if (u >= 1.0) {
        this._activeGlance = null;
      } else {
        const env = Math.sin(u * Math.PI);
        targetGaze.yaw += this._activeGlance.yaw * env;
        targetGaze.pitch += this._activeGlance.pitch * env;
      }
    }
    const gAlpha = 1 - Math.exp(-18.0 * dt);
    this._currentGaze.yaw += (targetGaze.yaw - this._currentGaze.yaw) * gAlpha;
    this._currentGaze.pitch += (targetGaze.pitch - this._currentGaze.pitch) * gAlpha;

    // Subtle counter-rotation so eyes stay locked on the viewer during small head turns
    const eyesOut = {
      yaw: this._currentGaze.yaw - this._currentHead.yaw * 0.35,
      pitch: this._currentGaze.pitch - this._currentHead.pitch * 0.35,
    };

    this.applyFrame({ shapes, head: this._currentHead, eyes: eyesOut });
    this.render();
  }

  // ------------------------------------------------------------------
  // DETERMINISTIC POSE & TIMELINE EVALUATION
  // ------------------------------------------------------------------

  setPose({ viseme = "rest", emotion = "neutral", blink = 0, head = null, eyes = { yaw: 0, pitch: 0 } }) {
    const emoObj = this.expressions.emotions[emotion] || this.expressions.emotions.neutral;
    const shapes = this.composeShapes({
      visemeWeights: viseme === "rest" ? {} : { [viseme]: 1.0 },
      emotionWeights: { [emotion]: 1.0 },
      extraShapes: blink > 0 ? { eyeBlink_L: blink, eyeBlink_R: blink } : {},
    });
    const headRot = head || emoObj.headOffset || { yaw: 0, pitch: 0, roll: 0 };
    this.applyFrame({ shapes, head: headRot, eyes });
    this.render();
  }

  evaluateTimelineAt(t) {
    const tl = this.timeline;
    if (!tl || !tl.frames || tl.frames.length === 0) return null;
    const fps = tl.fps || 30;
    const idxFloat = Math.max(0, Math.min(tl.frames.length - 1, t * fps));
    const i0 = Math.floor(idxFloat);
    const i1 = Math.min(tl.frames.length - 1, i0 + 1);
    const a = idxFloat - i0;

    const f0 = tl.frames[i0];
    const f1 = tl.frames[i1];

    const lerpObj = (o0, o1) => {
      const res = {};
      const keys = new Set([...Object.keys(o0 || {}), ...Object.keys(o1 || {})]);
      for (const k of keys) {
        const v = (o0?.[k] || 0) * (1 - a) + (o1?.[k] || 0) * a;
        if (Math.abs(v) > 1e-4) res[k] = v;
      }
      return res;
    };

    const shapes = lerpObj(f0.shapes, f1.shapes);
    const head = {
      yaw: (f0.head?.yaw || 0) * (1 - a) + (f1.head?.yaw || 0) * a,
      pitch: (f0.head?.pitch || 0) * (1 - a) + (f1.head?.pitch || 0) * a,
      roll: (f0.head?.roll || 0) * (1 - a) + (f1.head?.roll || 0) * a,
    };
    const eyes = {
      yaw: (f0.eyes?.yaw || 0) * (1 - a) + (f1.eyes?.yaw || 0) * a,
      pitch: (f0.eyes?.pitch || 0) * (1 - a) + (f1.eyes?.pitch || 0) * a,
    };

    this.applyFrame({ shapes, head, eyes });
    this.render();
    return {
      emotion: f0.emotion || "neutral",
      emotionLabel: f0.emotionLabel || "",
      viseme: f0.viseme || "rest",
      subtitle: f0.subtitle || "",
    };
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
