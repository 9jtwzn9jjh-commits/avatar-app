import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * Reusable real-time 3D Avatar Controller (v7).
 * Loads ict_head.glb + expressions.json (or any drop-in rig with the same interface)
 * and drives:
 *   - 53 ICT-FaceKit morph targets with distinct lip shapes, crisp PBM closure & vivid upper-face expression
 *   - 3-bone weighted neck/head deformation (BustRoot -> NeckBone -> HeadBone)
 *   - eyeball saccades (Eye_L, Eye_R parented to HeadBone), viewer-locked by default
 *   - seamless bust-bottom fade into the radial studio backdrop
 *   - dialogue state hooks: setDialogueState('idle'|'listening'|'thinking'|'speaking'),
 *     interrupt(), playAction(id) aligned with Jess Character Card #9 acceptance criteria
 */

const ACTION_RECIPES = {
  "brow.flash": {
    duration: 0.48,
    shapes: { browInnerUp_L: 0.72, browInnerUp_R: 0.72, browOuterUp_L: 0.76, browOuterUp_R: 0.76, eyeWide_L: 0.32, eyeWide_R: 0.32 },
    head: { pitch: -0.025, yaw: 0, roll: 0.015 },
  },
  "brow.arch": {
    duration: 0.95,
    shapes: { browOuterUp_R: 0.88, browInnerUp_R: 0.42, browDown_L: 0.48, eyeSquint_L: 0.28, eyeWide_R: 0.24 },
    head: { pitch: 0.012, yaw: -0.025, roll: -0.055 },
  },
  "brow.knit": {
    duration: 0.85,
    shapes: { browDown_L: 0.72, browDown_R: 0.72, eyeSquint_L: 0.36, eyeSquint_R: 0.36 },
    head: { pitch: 0.025, yaw: -0.01, roll: -0.02 },
  },
  "brow.concern": {
    duration: 1.05,
    shapes: { browInnerUp_L: 0.85, browInnerUp_R: 0.85, browDown_L: 0.22, browDown_R: 0.22, eyeSquint_L: 0.24, eyeSquint_R: 0.24 },
    head: { pitch: 0.03, yaw: 0.015, roll: 0.055 },
  },
  "brow.puzzle": {
    duration: 0.9,
    shapes: { browInnerUp_L: 0.56, browDown_L: 0.45, browOuterUp_R: 0.72, eyeSquint_L: 0.32 },
    head: { pitch: 0.015, yaw: -0.02, roll: 0.05 },
  },
  "eyes.open": {
    duration: 0.65,
    shapes: { eyeWide_L: 0.76, eyeWide_R: 0.76, browInnerUp_L: 0.46, browInnerUp_R: 0.46, browOuterUp_L: 0.44, browOuterUp_R: 0.44 },
    head: { pitch: -0.03, yaw: 0, roll: 0 },
  },
  "eyes.soft": {
    duration: 1.1,
    shapes: { eyeSquint_L: 0.38, eyeSquint_R: 0.36, cheekSquint_L: 0.46, cheekSquint_R: 0.44, mouthSmile_L: 0.36, mouthSmile_R: 0.34 },
    head: { pitch: -0.015, yaw: 0.01, roll: 0.045 },
  },
  "eyes.wry": {
    duration: 0.95,
    shapes: { eyeSquint_L: 0.52, eyeSquint_R: 0.16, browOuterUp_L: 0.72, browDown_R: 0.34, cheekSquint_L: 0.54, mouthSmile_L: 0.52, mouthSmile_R: 0.16 },
    head: { pitch: -0.015, yaw: -0.022, roll: 0.068 },
  },
  "smile.genuine": {
    duration: 1.15,
    shapes: { mouthSmile_L: 0.72, mouthSmile_R: 0.68, cheekSquint_L: 0.68, cheekSquint_R: 0.66, eyeSquint_L: 0.44, eyeSquint_R: 0.42 },
    head: { pitch: -0.02, yaw: 0, roll: 0.035 },
  },
  "smile.polite": {
    duration: 0.9,
    shapes: { mouthSmile_L: 0.44, mouthSmile_R: 0.42, cheekSquint_L: 0.32, cheekSquint_R: 0.3 },
    head: { pitch: 0.015, yaw: 0, roll: 0.025 },
  },
  "smile.corner": {
    duration: 0.85,
    shapes: { mouthSmile_L: 0.76, mouthSmile_R: 0.18, mouthDimple_L: 0.44, cheekSquint_L: 0.58, eyeSquint_L: 0.36, browOuterUp_L: 0.52 },
    head: { pitch: -0.01, yaw: -0.02, roll: 0.06 },
  },
  "mouth.ponder": {
    duration: 0.95,
    shapes: { mouthPress_L: 0.36, mouthPress_R: 0.36, mouthRight: 0.28, browDown_L: 0.44, browOuterUp_R: 0.52 },
    head: { pitch: -0.015, yaw: 0.03, roll: 0.05 },
  },
  "mouth.doubt": {
    duration: 0.9,
    shapes: { mouthFrown_L: 0.44, mouthFrown_R: 0.3, mouthShrugLower: 0.34, browOuterUp_R: 0.66, browDown_L: 0.52 },
    head: { pitch: 0.02, yaw: -0.02, roll: -0.045 },
  },
  "nose.sceptical": {
    duration: 0.75,
    shapes: { noseSneer_L: 0.46, browDown_L: 0.62, browOuterUp_R: 0.68, eyeSquint_L: 0.44 },
    head: { pitch: 0.015, yaw: -0.02, roll: -0.05 },
  },
  "jaw.drop": {
    duration: 0.75,
    shapes: { jawOpen: 0.36, eyeWide_L: 0.78, eyeWide_R: 0.78, browInnerUp_L: 0.82, browInnerUp_R: 0.82, browOuterUp_L: 0.8, browOuterUp_R: 0.8 },
    head: { pitch: -0.04, yaw: 0, roll: -0.02 },
  },
  "wink": {
    duration: 0.36,
    shapes: { eyeBlink_L: 1.0, cheekSquint_L: 0.62, mouthSmile_L: 0.68, mouthSmile_R: 0.26, browOuterUp_R: 0.42 },
    head: { pitch: -0.01, yaw: -0.02, roll: 0.055 },
  },
  "head.tilt": {
    duration: 0.95,
    shapes: { browInnerUp_L: 0.38, browOuterUp_L: 0.44, eyeWide_L: 0.22, eyeWide_R: 0.22 },
    head: { pitch: -0.015, yaw: 0.02, roll: 0.075 },
  },
  "gesture.emphasis": {
    duration: 0.62,
    shapes: { browInnerUp_L: 0.42, browInnerUp_R: 0.42, browOuterUp_L: 0.48, browOuterUp_R: 0.48, cheekSquint_L: 0.28, cheekSquint_R: 0.28 },
    head: { pitch: 0.045, yaw: -0.018, roll: -0.032 },
  },
};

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
    this.renderer.toneMappingExposure = 1.04;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x14171f);

    const aspect = this.width / this.height;
    this.camera = new THREE.PerspectiveCamera(25, aspect, 0.05, 10.0);
    this._updateCameraForAspect(aspect);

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

    this._dialogueState = "idle"; // 'idle' | 'listening' | 'thinking' | 'speaking'
    this._dialogueStateTime = 0;
    this._userSpeechLevel = 0;

    this._targetEmotionWeights = { warm: 0.55, neutral: 0.45 };
    this._currentEmotionWeights = { warm: 0.55, neutral: 0.45 };
    this._emotionSpeed = 8.5;

    this._targetVisemeWeights = {};
    this._currentVisemeWeights = {};
    this._visemeSpeed = 24.0;

    this._targetExtraShapes = {};
    this._currentExtraShapes = {};

    this._activeAction = null; // { id, t, duration, shapes, head }
    this._lastActionId = null;

    this._headOverride = null;
    this._currentHead = { yaw: 0, pitch: 0, roll: 0 };

    this._gazeTarget = { yaw: 0, pitch: 0 };
    this._currentGaze = { yaw: 0, pitch: 0 };
    this._activeGlance = null;
    this._glanceTimer = 0;
    this._nextGlanceIn = 6.5 + Math.random() * 5.0;
    this._activeNod = null;
    this._lastAppliedShapes = {};

    this._blinkTimer = 0;
    this._nextBlinkIn = 2.6;
    this._blinkPhase = -1; // >=0 while blinking

    // Optional live audio analyser for automatic mouth movement
    this._audioCtx = null;
    this._analyser = null;
    this._audioData = null;
    this._audioSource = null;
    this._audioMouthLevel = 0;
  }

  _updateCameraForAspect(aspect) {
    // Portrait phone viewports need slightly wider framing so head & shoulders sit cleanly above call controls
    if (aspect < 0.72) {
      this.camera.fov = 29;
      this.camera.position.set(0.0, 0.042, 0.96);
      this.camera.lookAt(0.0, 0.022, 0.0);
    } else {
      this.camera.fov = 25;
      this.camera.position.set(0.0, 0.056, 0.87);
      this.camera.lookAt(0.0, 0.045, 0.0);
    }
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  _setupLighting() {
    const hemi = new THREE.HemisphereLight(0xdce6f5, 0x3b322e, 0.72);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff2e4, 1.62);
    key.position.set(-0.65, 0.85, 1.15);
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0xc2d4f0, 0.72);
    fill.position.set(0.95, 0.25, 0.9);
    this.scene.add(fill);

    const rim = new THREE.DirectionalLight(0xb8d0ff, 0.96);
    rim.position.set(0.45, 0.85, -1.0);
    this.scene.add(rim);

    const eyeGlint = new THREE.PointLight(0xffffff, 0.42, 3.0);
    eyeGlint.position.set(-0.18, 0.24, 0.65);
    this.scene.add(eyeGlint);
  }

  _setupBackdrop() {
    const bgCanvas = document.createElement("canvas");
    bgCanvas.width = 512;
    bgCanvas.height = 512;
    const ctx = bgCanvas.getContext("2d");
    const grad = ctx.createRadialGradient(256, 195, 30, 256, 256, 370);
    grad.addColorStop(0.0, "#2a303e");
    grad.addColorStop(0.55, "#191d26");
    grad.addColorStop(1.0, "#0d1016");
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
        .replace("#include <common>", "#include <common>\nvarying float vBustWorldY;")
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
            float fade = smoothstep(-0.195, -0.055, vBustWorldY);
            if (fade < 0.999) {
              vec2 screenUV = gl_FragCoord.xy / uResolution;
              vec3 bgCol = texture2D(uBackdropRaw, screenUV).rgb;
              gl_FragColor.rgb = mix(bgCol, gl_FragColor.rgb, fade);
            }
          }`
        );
    };
    material.customProgramCacheKey = () => "bust-fade-v1";
  }

  resize(width, height) {
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this._updateCameraForAspect(width / height);
    if (this._bustFadeRes) {
      this._bustFadeRes.set(width * this.pixelRatio, height * this.pixelRatio);
    }
    this.renderer.render(this.scene, this.camera);
  }

  async load(glbUrl, expressionsUrl, onProgress) {
    const loader = new GLTFLoader();
    const [gltf, exprData] = await Promise.all([
      new Promise((resolve, reject) =>
        loader.load(
          glbUrl,
          resolve,
          (xhr) => {
            if (onProgress && xhr.total) {
              onProgress(Math.min(1, xhr.loaded / xhr.total));
            }
          },
          reject
        )
      ),
      fetch(expressionsUrl).then((r) => r.json()),
    ]);

    this.expressions = exprData;
    const root = gltf.scene;
    this.scene.add(root);

    this.headRig = root.getObjectByName("HeadRig") || root;
    this.neckBone = root.getObjectByName("NeckBone") || null;
    this.headBone = root.getObjectByName("HeadBone") || null;
    this.eyeL = root.getObjectByName("Eye_L") || null;
    this.eyeR = root.getObjectByName("Eye_R") || null;

    this.headMeshes = [];
    root.traverse((obj) => {
      if (obj.isMesh && obj.morphTargetDictionary && obj.morphTargetInfluences) {
        this.headMeshes.push(obj);
      }
      if (obj.isMesh && obj.name === "HeadMesh") {
        obj.material.roughness = 0.62;
        obj.material.metalness = 0.0;
        this._applyBustFadeShader(obj.material);
      }
      if (obj.isMesh && (obj.name === "Eye_L" || obj.name === "Eye_R")) {
        obj.material.roughness = 0.08;
        obj.material.metalness = 0.02;
      }
    });

    this.applyFrame({ shapes: {}, head: { yaw: 0, pitch: 0, roll: 0 }, eyes: { yaw: 0, pitch: 0 } });
    this.renderer.render(this.scene, this.camera);
    return this;
  }

  async loadTimeline(timelineUrl) {
    this.timeline = await fetch(timelineUrl).then((r) => r.json());
    return this.timeline;
  }

  getAvailableEmotions() {
    return this.expressions ? Object.keys(this.expressions.emotions) : [];
  }

  getAvailableVisemes() {
    return this.expressions ? Object.keys(this.expressions.visemes) : [];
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

    // Upper-face / cheek / brow expressions stay vivid (1.15x boost) while mouth yields cleanly to visemes
    for (const [eName, ew] of Object.entries(emotionWeights)) {
      if (ew <= 1e-4) continue;
      const emo = expr.emotions[eName];
      if (!emo) continue;
      for (const [shape, val] of Object.entries(emo.shapes)) {
        let scale = 1.15;
        if (smileSet.has(shape)) {
          scale = 1.0 - smileDamp * 0.85;
        } else if (mouthSet.has(shape)) {
          scale = 1.0 - mouthDamp;
        }
        out[shape] = (out[shape] || 0) + val * ew * scale;
      }
    }

    // Distinct, articulate viseme shapes (amplified slightly for clear mobile readability)
    for (const [vName, vw] of Object.entries(visemeWeights)) {
      if (vw <= 1e-4) continue;
      const vis = expr.visemes[vName];
      if (!vis) continue;
      for (const [shape, val] of Object.entries(vis.shapes)) {
        const gain = vName === "PBM" ? 1.25 : 1.14;
        out[shape] = (out[shape] || 0) + val * vw * gain;
      }
    }

    for (const [shape, val] of Object.entries(extraShapes)) {
      // During speech, avoid overriding mouth visemes with action mouth shapes
      if (Object.keys(visemeWeights).length > 0 && mouthSet.has(shape) && shape !== "mouthSmile_L" && shape !== "mouthSmile_R") {
        continue;
      }
      out[shape] = (out[shape] || 0) + val;
    }

    // Crisp bilabial lip closure on м/п/б: jaw closes completely, lips press together
    if (pbmWeight > 0.05) {
      const t = Math.min(1.0, pbmWeight / 0.65);
      const closure = t * t * (3.0 - 2.0 * t);
      if (out.jawOpen) out.jawOpen *= 1.0 - closure;
      if (out.mouthLowerDown_L) out.mouthLowerDown_L *= 1.0 - closure;
      if (out.mouthLowerDown_R) out.mouthLowerDown_R *= 1.0 - closure;
      if (out.mouthUpperUp_L) out.mouthUpperUp_L *= 1.0 - closure;
      if (out.mouthUpperUp_R) out.mouthUpperUp_R *= 1.0 - closure;
      out.mouthPress_L = Math.max(out.mouthPress_L || 0, 0.78 * closure);
      out.mouthPress_R = Math.max(out.mouthPress_R || 0, 0.78 * closure);
      out.mouthRollLower = Math.max(out.mouthRollLower || 0, 0.24 * closure);
      out.mouthRollUpper = Math.max(out.mouthRollUpper || 0, 0.18 * closure);
    }

    const roundSum = (out.mouthPucker || 0) + (out.mouthFunnel || 0);
    if (roundSum > 0.35) {
      const rNorm = Math.min(1.0, (roundSum - 0.35) / 0.65);
      const lowDamp = 1.0 - 0.78 * rNorm;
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
  // DIALOGUE & CHARACTER BEHAVIOR HOOKS (Jess Card #9)
  // ------------------------------------------------------------------

  /**
   * Set dialogue phase: 'idle' | 'listening' | 'thinking' | 'speaking'.
   */
  setDialogueState(state) {
    if (!["idle", "listening", "thinking", "speaking"].includes(state)) return;
    if (this._dialogueState === state) return;
    this._dialogueState = state;
    this._dialogueStateTime = 0;

    if (state === "idle") {
      this.setViseme("rest", 0);
      this.setEmotion("warm", 0.55, { transitionSpeed: 4.5 });
      this.setGazeTarget({ yaw: 0, pitch: 0 });
    } else if (state === "listening") {
      this.setViseme("rest", 0);
      this.setEmotion("warm", 0.72, { transitionSpeed: 6.5 });
      this.setGazeTarget({ yaw: 0, pitch: 0 });
    } else if (state === "thinking") {
      this.setViseme("rest", 0);
      // Card #9 6-11s: slight one-brow arch, gaze briefly shifts aside then returns
      this.setEmotion("thinking", 0.9, { transitionSpeed: 7.0 });
      this.playAction("brow.arch");
      this.glance({ yaw: 0.15, pitch: -0.04, duration: 0.85 });
    } else if (state === "speaking") {
      this.setGazeTarget({ yaw: 0, pitch: 0 });
    }
  }

  /**
   * Feed live user mic RMS level (0..1) while listening so Jess responds with subtle attentive cues.
   */
  setUserSpeechLevel(level) {
    this._userSpeechLevel = Math.max(0, Math.min(1, Number(level) || 0));
  }

  /**
   * Immediately interrupt active speech/action/visemes without resuming them.
   * Per Card #9 (19-23s): stop visemes & active gesture smoothly while letting any in-progress blink finish.
   */
  interrupt() {
    this._targetVisemeWeights = {};
    this._visemeSpeed = 28.0;
    this._activeAction = null;
    this._activeNod = null;
    this._activeGlance = null;
    this._targetExtraShapes = {};
    this._gazeTarget = { yaw: 0, pitch: 0 };
    // Notice: this._blinkPhase is intentionally untouched so an in-progress blink completes cleanly!
    this.setDialogueState("listening");
  }

  /**
   * Trigger a named Jess Behavior 1.0.0 action ID (e.g., 'brow.arch', 'eyes.wry', 'gaze.recall', 'nod').
   */
  playAction(id, options = {}) {
    if (!id) return false;
    const key = String(id).trim().toLowerCase();
    this._lastActionId = key;

    if (key === "blink") {
      this.triggerBlink();
      return true;
    }
    if (key === "nod") {
      this.nod({ strength: options.strength || 0.068, duration: options.duration || 0.46 });
      return true;
    }
    if (key === "gaze.aside") {
      this.glance({ yaw: options.side === "left" ? -0.18 : 0.18, pitch: 0, duration: options.duration || 0.75 });
      return true;
    }
    if (key === "gaze.recall") {
      this.glance({ yaw: 0.16, pitch: -0.07, duration: options.duration || 0.8 });
      return true;
    }
    if (key === "gaze.lower") {
      this.glance({ yaw: 0.04, pitch: 0.12, duration: options.duration || 0.75 });
      return true;
    }
    if (key === "gaze.up") {
      this.glance({ yaw: -0.05, pitch: -0.12, duration: options.duration || 0.7 });
      return true;
    }
    if (key === "gaze.return") {
      this._activeGlance = null;
      this.setGazeTarget({ yaw: 0, pitch: 0 });
      return true;
    }

    const recipe = ACTION_RECIPES[key];
    if (!recipe) return false;

    this._activeAction = {
      id: key,
      t: 0,
      duration: options.duration || recipe.duration,
      shapes: recipe.shapes || {},
      head: recipe.head || { yaw: 0, pitch: 0, roll: 0 },
      intensity: options.intensity ?? 1.0,
    };
    return true;
  }

  // ------------------------------------------------------------------
  // LIVE INTERACTIVE CONTROL API
  // ------------------------------------------------------------------

  setIdleEnabled(enabled) {
    this._idleEnabled = !!enabled;
  }

  setEmotion(emotionName, intensity = 1.0, { transitionSpeed } = {}) {
    if (transitionSpeed !== undefined) this._emotionSpeed = transitionSpeed;
    const clamped = Math.max(0, Math.min(1, intensity));
    if (emotionName === "neutral" || clamped <= 0) {
      this._targetEmotionWeights = { neutral: 1.0 };
    } else if (clamped < 1.0) {
      this._targetEmotionWeights = { [emotionName]: clamped, neutral: 1.0 - clamped };
    } else {
      this._targetEmotionWeights = { [emotionName]: 1.0 };
    }
  }

  setEmotionWeights(weightsMap, { transitionSpeed } = {}) {
    if (transitionSpeed !== undefined) this._emotionSpeed = transitionSpeed;
    this._targetEmotionWeights = { ...weightsMap };
  }

  setViseme(visemeName, weight = 1.0) {
    if (!visemeName || visemeName === "rest" || weight <= 0) {
      this._targetVisemeWeights = {};
    } else {
      this._targetVisemeWeights = { [visemeName]: Math.max(0, Math.min(1.2, weight)) };
    }
  }

  setVisemeWeights(weightsMap) {
    this._targetVisemeWeights = { ...weightsMap };
  }

  setExtraShapes(shapesMap) {
    this._targetExtraShapes = { ...shapesMap };
  }

  setHeadTarget(rot) {
    this._headOverride = rot ? { yaw: rot.yaw || 0, pitch: rot.pitch || 0, roll: rot.roll || 0 } : null;
  }

  setGazeTarget({ yaw = 0, pitch = 0 } = {}) {
    this._gazeTarget = { yaw, pitch };
  }

  glance({ yaw = 0.16, pitch = -0.04, duration = 0.42 } = {}) {
    this._activeGlance = { yaw, pitch, t: 0, duration };
  }

  triggerBlink() {
    this._blinkPhase = 0;
  }

  nod({ strength = 0.068, duration = 0.46 } = {}) {
    this._activeNod = { strength, t: 0, duration };
  }

  getDebugState() {
    return {
      dialogueState: this._dialogueState,
      targetEmotions: { ...this._targetEmotionWeights },
      currentEmotions: { ...this._currentEmotionWeights },
      targetVisemes: { ...this._targetVisemeWeights },
      currentVisemes: { ...this._currentVisemeWeights },
      activeAction: this._activeAction ? this._activeAction.id : null,
      lastActionId: this._lastActionId,
      appliedShapes: { ...this._lastAppliedShapes },
      head: { ...this._currentHead },
      gaze: { ...this._currentGaze },
      blinking: this._blinkPhase >= 0,
    };
  }

  setMouthFromAudioLevel(level) {
    this._audioMouthLevel = Math.max(0, Math.min(1, level));
  }

  attachAudioElement(audioEl) {
    if (!this._audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this._audioCtx = new AC();
    }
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
    const tick = (nowMs) => {
      if (!this._liveRunning) return;
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this._lastTimeMs) / 1000));
      this._lastTimeMs = nowMs;
      this.stepLive(dt);
      this._liveRafId = requestAnimationFrame(tick);
    };
    this._liveRafId = requestAnimationFrame(tick);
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
    this._dialogueStateTime += dt;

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

    // Irregular natural blink envelope (160ms full closure)
    let blinkVal = 0;
    if (this._idleEnabled) {
      this._blinkTimer += dt;
      if (this._blinkPhase < 0 && this._blinkTimer >= this._nextBlinkIn) {
        this._blinkPhase = 0;
        this._blinkTimer = 0;
        this._nextBlinkIn = 2.4 + Math.random() * 2.8;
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

    // Active one-shot Jess action envelope (smooth attack, hold, release)
    let actionHead = { yaw: 0, pitch: 0, roll: 0 };
    if (this._activeAction) {
      this._activeAction.t += dt;
      const u = this._activeAction.t / Math.max(0.08, this._activeAction.duration);
      if (u >= 1.0) {
        this._activeAction = null;
      } else {
        const env = u < 0.22
          ? u / 0.22
          : u < 0.65
            ? 1.0
            : (1.0 - u) / 0.35;
        const w = Math.max(0, Math.min(1, env)) * this._activeAction.intensity;
        for (const [shape, val] of Object.entries(this._activeAction.shapes)) {
          extra[shape] = Math.max(extra[shape] || 0, val * w);
        }
        actionHead.yaw += (this._activeAction.head.yaw || 0) * w;
        actionHead.pitch += (this._activeAction.head.pitch || 0) * w;
        actionHead.roll += (this._activeAction.head.roll || 0) * w;
      }
    }

    // Subtle attentive eyebrow lift while user is speaking in listening mode
    if (this._dialogueState === "listening" && this._userSpeechLevel > 0.08) {
      const att = Math.min(0.28, this._userSpeechLevel * 0.35);
      extra.browInnerUp_L = (extra.browInnerUp_L || 0) + att;
      extra.browInnerUp_R = (extra.browInnerUp_R || 0) + att * 0.85;
    }

    if (audioLevel > 0.02 && Object.keys(this._currentVisemeWeights).length === 0) {
      extra.jawOpen = (extra.jawOpen || 0) + audioLevel * 0.38;
      extra.mouthLowerDown_L = (extra.mouthLowerDown_L || 0) + audioLevel * 0.12;
      extra.mouthLowerDown_R = (extra.mouthLowerDown_R || 0) + audioLevel * 0.12;
    }

    const shapes = this.composeShapes({
      visemeWeights: this._currentVisemeWeights,
      emotionWeights: this._currentEmotionWeights,
      extraShapes: extra,
    });

    // Head target: explicit override or weighted emotion headOffsets + active action head
    let targetHead = { yaw: actionHead.yaw, pitch: actionHead.pitch, roll: actionHead.roll };
    if (this._headOverride) {
      targetHead.yaw += this._headOverride.yaw;
      targetHead.pitch += this._headOverride.pitch;
      targetHead.roll += this._headOverride.roll;
    } else {
      for (const [eName, w] of Object.entries(this._currentEmotionWeights)) {
        const off = this.expressions.emotions[eName]?.headOffset;
        if (!off || w <= 1e-4) continue;
        targetHead.yaw += (off.yaw || 0) * w;
        targetHead.pitch += (off.pitch || 0) * w;
        targetHead.roll += (off.roll || 0) * w;
      }
    }

    // Dialogue-aware living head & gaze motion
    if (this._idleEnabled) {
      const t = this._elapsed;
      const breathAmp = this._dialogueState === "speaking" ? 1.45 : 1.0;
      targetHead.pitch += Math.sin(t * 1.18) * 0.014 * breathAmp;
      targetHead.yaw += Math.sin(t * 0.65) * 0.015 * breathAmp;
      targetHead.roll += Math.sin(t * 0.85 + 1.2) * 0.013 * breathAmp;

      // Occasional subtle gaze shift while listening or idle
      this._glanceTimer += dt;
      if (!this._activeGlance && this._glanceTimer >= this._nextGlanceIn && this._dialogueState !== "thinking") {
        this._glanceTimer = 0;
        this._nextGlanceIn = this._dialogueState === "listening" ? 5.5 + Math.random() * 4.5 : 8.5 + Math.random() * 6.0;
        const dir = Math.random() < 0.5 ? -1 : 1;
        this.glance({ yaw: dir * (0.10 + Math.random() * 0.05), pitch: -0.02, duration: 0.42 });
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

    const headAlpha = 1 - Math.exp(-5.5 * dt);
    this._currentHead.yaw += (targetHead.yaw - this._currentHead.yaw) * headAlpha;
    this._currentHead.pitch += (targetHead.pitch - this._currentHead.pitch) * headAlpha;
    this._currentHead.roll += (targetHead.roll - this._currentHead.roll) * headAlpha;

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

    const gazeAlpha = 1 - Math.exp(-12.0 * dt);
    this._currentGaze.yaw += (targetGaze.yaw - this._currentGaze.yaw) * gazeAlpha;
    this._currentGaze.pitch += (targetGaze.pitch - this._currentGaze.pitch) * gazeAlpha;

    this.applyFrame({
      shapes,
      head: this._currentHead,
      eyes: this._currentGaze,
    });
    this.renderer.render(this.scene, this.camera);
  }

  evaluateAt(t) {
    if (!this.timeline || !this.expressions) return null;
    const tl = this.timeline;

    const visemeWeights = {};
    for (const ev of tl.visemes) {
      if (t >= ev.start && t <= ev.end) {
        const d = ev.end - ev.start;
        const ramp = Math.min(0.035, d * 0.35);
        let w = 1.0;
        if (t - ev.start < ramp) w = (t - ev.start) / ramp;
        else if (ev.end - t < ramp) w = (ev.end - t) / ramp;
        visemeWeights[ev.viseme] = Math.max(visemeWeights[ev.viseme] || 0, w * (ev.weight ?? 1.0));
      }
    }

    const emotionWeights = {};
    for (const ev of tl.emotions) {
      const fade = ev.fade ?? 0.28;
      if (t >= ev.start - fade && t <= ev.end + fade) {
        let w = 1.0;
        if (t < ev.start) w = (t - (ev.start - fade)) / fade;
        else if (t > ev.end) w = ((ev.end + fade) - t) / fade;
        w = w * w * (3 - 2 * w);
        emotionWeights[ev.emotion] = Math.max(emotionWeights[ev.emotion] || 0, w * (ev.weight ?? 1.0));
      }
    }

    const extraShapes = {};
    for (const b of tl.blinks || []) {
      const half = (b.duration ?? 0.16) * 0.5;
      if (Math.abs(t - b.time) <= half) {
        const u = 1.0 - Math.abs(t - b.time) / half;
        const w = Math.sin(u * Math.PI * 0.5);
        extraShapes.eyeBlink_L = Math.max(extraShapes.eyeBlink_L || 0, w);
        extraShapes.eyeBlink_R = Math.max(extraShapes.eyeBlink_R || 0, w);
      }
    }

    const shapes = this.composeShapes({ visemeWeights, emotionWeights, extraShapes });

    let head = { yaw: 0, pitch: 0, roll: 0 };
    for (const [eName, w] of Object.entries(emotionWeights)) {
      const off = this.expressions.emotions[eName]?.headOffset;
      if (!off) continue;
      head.yaw += (off.yaw || 0) * w;
      head.pitch += (off.pitch || 0) * w;
      head.roll += (off.roll || 0) * w;
    }

    const eyes = { yaw: 0, pitch: 0 };
    this.applyFrame({ shapes, head, eyes });
    this.renderer.render(this.scene, this.camera);
    return { shapes, head, eyes };
  }
}
