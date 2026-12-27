/**
 * JESS Autonomous Behavior Director (v3.1)
 * - Organic physiological blinks (fast close, brief hold, smooth slower open)
 * - Viewer-anchored eye contact (~80-85%) with occasional brief natural glances (listening, thinking & speaking)
 * - Subtle continuous micro-saccade eye life so gaze never reads as a frozen stare
 * - Visible, modest, non-periodic conversational head nods & tilts tied to speech and listening
 * - Zero horizontal head wandering, zero regular sine waves
 */

export const OUT_OF_SPEECH_ONLY = new Set([
  "mouth.suppress",
  "mouth.resolve",
  "mouth.ponder",
  "mouth.tuck",
  "mouth.doubt",
  "mouth.regret",
  "mouth.inhale",
  "mouth.exhale",
  "mouth.tense",
  "mouth.shift",
  "jaw.drop",
]);

export const MOTION_ACTIONS = new Set([
  "head.nod", "head.confirm", "head.no", "head.tilt", "head.turn",
  "head.lift", "head.recoil", "head.bow", "head.punctuate", "head.weigh",
  "torso.engage", "torso.settle", "torso.shift", "torso.address",
  "shoulder.shrug", "shoulder.one", "shoulder.breathe", "shoulder.guard",
]);

export const ACTION_ALIASES = {
  nod: "head.nod",
  "gesture.emphasis": "head.punctuate",
  "head.shake": "head.no",
  "gaze.lock": "gaze.micro",
  "gaze.away": "gaze.notes",
};

export function resolveCompatibleAction(id, emotion, intensity = 1) {
  if (!id) return null;
  const canonical = ACTION_ALIASES[id] || id;
  if (emotion === "happy" && intensity >= 0.4) {
    if (canonical === "brow.knit" || canonical === "brow.concern" || canonical === "mouth.doubt" || canonical === "mouth.regret") {
      return null;
    }
  }
  return { id: canonical, scale: 1 };
}

function smooth01(x) {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

export class BehaviorDirector {
  constructor() {
    this.dialogueState = "idle";
    this.idleEnabled = true;
    this.userSpeechLevel = 0;

    // Blink state: 0 = open, 1 = fully closed
    this.blinkPhase = 0;
    this._blinkTimer = 0;
    this._blinkActive = false;
    this._blinkDuration = 0.20;
    this._nextBlinkIn = this._rand(2.0, 4.2);
    this._doubleBlinkPending = false;

    // Brief natural glances aside (viewer-anchored ~82% of the time)
    this.gazeKey = null;      // "gaze_left" | "gaze_right" | "gaze_up" | "gaze_down"
    this.gazeWeight = 0;      // 0..1
    this._glanceTimer = 0;
    this._glanceDuration = 0;
    this._glancePeak = 0.72;
    this._nextGlanceIn = this._rand(3.2, 6.0);

    // Subtle micro-saccade life so eyes never look frozen
    this.microGazeKey = null;
    this.microGazeWeight = 0;
    this._microTimer = 0;
    this._microDuration = 0;
    this._microPeak = 0.14;
    this._nextMicroIn = this._rand(1.4, 2.8);

    // Non-periodic conversational head motion timing
    this._nextAutoMotionIn = this._rand(2.2, 4.2);
    this._thinkingGlanceDone = false;
    this._tiltSign = 1;

    // Listener backchannel nod detector
    this._userWasSpeaking = false;
    this._userPauseTimer = 0;
    this._sinceBackchannel = 10;
    this._sinceCue = 10;
  }

  _rand(lo, hi) {
    return lo + Math.random() * (hi - lo);
  }

  setDialogueState(state) {
    const next = state || "idle";
    if (next !== this.dialogueState) {
      const prev = this.dialogueState;
      this.dialogueState = next;
      if (next === "listening" || next === "speaking") {
        // Gently ease any active glance back to viewer instead of hard-cutting
        if (this.gazeKey && this._glanceTimer < this._glanceDuration * 0.75) {
          this._glanceTimer = this._glanceDuration * 0.75;
        }
      }
      if (next === "thinking") {
        this._thinkingGlanceDone = false;
        this._nextGlanceIn = this._rand(0.35, 0.70);
        this._nextAutoMotionIn = this._rand(0.5, 1.2);
      } else if (next === "listening") {
        this._nextGlanceIn = this._rand(4.2, 7.5);
        this._nextAutoMotionIn = this._rand(3.0, 5.5);
        if (prev === "speaking" && Math.random() < 0.55) {
          // Natural end-of-utterance blink
          this._nextBlinkIn = Math.min(this._nextBlinkIn, this._rand(0.25, 0.65));
        }
      } else if (next === "speaking") {
        this._nextGlanceIn = this._rand(4.2, 7.2);
        this._nextAutoMotionIn = this._rand(2.0, 3.8);
      }
    }
  }

  setIdleEnabled(enabled) {
    this.idleEnabled = !!enabled;
    if (!this.idleEnabled) {
      this._clearGlance();
      this._clearMicro();
    }
  }

  setUserSpeechLevel(level) {
    const lvl = Math.max(0, Math.min(1, Number(level) || 0));
    this.userSpeechLevel = lvl;
    if (lvl > 0.22) {
      this._userWasSpeaking = true;
      this._userPauseTimer = 0;
    }
  }

  notifyCuePlayed() {
    this._sinceCue = 0;
  }

  notifyActionPlayed() {}

  _clearGlance() {
    this.gazeKey = null;
    this.gazeWeight = 0;
    this._glanceTimer = 0;
    this._glanceDuration = 0;
  }

  _clearMicro() {
    this.microGazeKey = null;
    this.microGazeWeight = 0;
    this._microTimer = 0;
    this._microDuration = 0;
  }

  triggerBlink() {
    if (!this._blinkActive) {
      this._blinkActive = true;
      this._blinkTimer = 0;
      this._blinkDuration = this._rand(0.175, 0.235);
    }
  }

  triggerGlance({ key = "gaze_right", duration = 0.62, peak = 0.72 } = {}) {
    const valid = new Set(["gaze_left", "gaze_right", "gaze_up", "gaze_down"]);
    this.gazeKey = valid.has(key) ? key : "gaze_right";
    this._glanceTimer = 0;
    this._glanceDuration = Math.max(0.36, Math.min(1.1, duration));
    this._glancePeak = Math.max(0.25, Math.min(0.85, peak));
    this.gazeWeight = 0.01;
  }

  update(dt, { isSpeaking = false, hasMotionAction = false, suppressBlink = false } = {}) {
    this._sinceCue += dt;
    this._sinceBackchannel += dt;

    // 1. Organic physiological blinks: fast snap close, brief hold, smooth slower open
    if (suppressBlink) {
      this._blinkActive = false;
      this.blinkPhase = 0;
    } else if (this._blinkActive) {
      this._blinkTimer += dt;
      const u = this._blinkTimer / this._blinkDuration;
      if (u >= 1) {
        this._blinkActive = false;
        this.blinkPhase = 0;
        if (this._doubleBlinkPending) {
          this._doubleBlinkPending = false;
          this._nextBlinkIn = this._rand(0.16, 0.26);
        } else {
          this._nextBlinkIn = this._rand(2.4, 4.9);
        }
      } else if (u < 0.36) {
        // Fast ease-out eyelid close (~65-80ms)
        const t = u / 0.36;
        this.blinkPhase = 1.0 - (1.0 - t) * (1.0 - t);
      } else if (u < 0.48) {
        // Brief natural closed hold (~22-28ms)
        this.blinkPhase = 1.0;
      } else {
        // Smooth, slightly slower open (~95-120ms)
        const t = (u - 0.48) / 0.52;
        this.blinkPhase = 1.0 - smooth01(t);
      }
    } else {
      this.blinkPhase = 0;
      this._nextBlinkIn -= dt;
      if (this._nextBlinkIn <= 0) {
        this.triggerBlink();
        if (Math.random() < 0.16) this._doubleBlinkPending = true;
      }
    }

    // 2. Viewer-anchored eye contact with occasional brief natural glances aside
    if (this.gazeKey) {
      this._glanceTimer += dt;
      const u = this._glanceTimer / Math.max(0.28, this._glanceDuration);
      if (u >= 1) {
        this._clearGlance();
      } else if (u < 0.24) {
        this.gazeWeight = smooth01(u / 0.24) * this._glancePeak;
      } else if (u > 0.72) {
        this.gazeWeight = smooth01((1 - u) / 0.28) * this._glancePeak;
      } else {
        this.gazeWeight = this._glancePeak;
      }
    } else if (this.idleEnabled) {
      this._nextGlanceIn -= dt;
      if (this._nextGlanceIn <= 0) {
        if (this.dialogueState === "thinking" && !this._thinkingGlanceDone) {
          this._thinkingGlanceDone = true;
          const k = Math.random() < 0.65 ? "gaze_up" : (Math.random() < 0.5 ? "gaze_left" : "gaze_right");
          this.triggerGlance({ key: k, duration: this._rand(0.55, 0.85), peak: 0.74 });
          this._nextGlanceIn = this._rand(2.8, 4.6);
        } else if (this.dialogueState === "speaking" && isSpeaking) {
          // Occasional brief thoughtful glance while formulating a point, returning quickly to viewer
          const keys = ["gaze_left", "gaze_right", "gaze_up"];
          const pick = keys[Math.floor(Math.random() * keys.length)];
          this.triggerGlance({ key: pick, duration: this._rand(0.44, 0.68), peak: this._rand(0.50, 0.66) });
          this._nextGlanceIn = this._rand(4.8, 8.0);
        } else if (this.dialogueState === "listening" || this.dialogueState === "idle") {
          const keys = ["gaze_left", "gaze_right", "gaze_down", "gaze_up"];
          const pick = keys[Math.floor(Math.random() * keys.length)];
          this.triggerGlance({ key: pick, duration: this._rand(0.46, 0.72), peak: this._rand(0.52, 0.68) });
          this._nextGlanceIn = this._rand(4.8, 8.4);
        } else {
          this._nextGlanceIn = this._rand(4.5, 7.5);
        }
      }
    }

    // 3. Tiny natural micro-saccades (keeps eyes alive while maintaining viewer eye contact)
    if (this.microGazeKey) {
      this._microTimer += dt;
      const u = this._microTimer / Math.max(0.25, this._microDuration);
      if (u >= 1) {
        this._clearMicro();
      } else if (u < 0.30) {
        this.microGazeWeight = smooth01(u / 0.30) * this._microPeak;
      } else if (u > 0.70) {
        this.microGazeWeight = smooth01((1 - u) / 0.30) * this._microPeak;
      } else {
        this.microGazeWeight = this._microPeak;
      }
    } else if (this.idleEnabled && !this.gazeKey) {
      this._nextMicroIn -= dt;
      if (this._nextMicroIn <= 0) {
        const keys = ["gaze_left", "gaze_right", "gaze_up", "gaze_down"];
        this.microGazeKey = keys[Math.floor(Math.random() * keys.length)];
        this._microTimer = 0;
        this._microDuration = this._rand(0.38, 0.68);
        this._microPeak = this._rand(0.10, 0.18);
        this.microGazeWeight = 0.01;
        this._nextMicroIn = this._rand(1.6, 3.4);
      }
    }

    // 4. Listener backchannel nod when user pauses after speaking
    if (this.dialogueState === "listening" && this._userWasSpeaking && this.userSpeechLevel < 0.08) {
      this._userPauseTimer += dt;
      if (this._userPauseTimer > 0.36 && !hasMotionAction) {
        this._userWasSpeaking = false;
        this._userPauseTimer = 0;
        if (this.idleEnabled && this._sinceBackchannel > 3.0 && Math.random() < 0.80) {
          this._sinceBackchannel = 0;
          return { id: "head.nod", options: { source: "auto", strength: this._rand(0.58, 0.78), duration: this._rand(0.48, 0.62) } };
        }
      }
    }

    // 5. Modest, visible, non-periodic conversational head nods & tilts
    if (this.idleEnabled && !hasMotionAction && this._sinceCue > 1.4) {
      this._nextAutoMotionIn -= dt;
      if (this._nextAutoMotionIn <= 0) {
        if (this.dialogueState === "speaking" && isSpeaking) {
          this._nextAutoMotionIn = this._rand(2.4, 4.4);
          if (Math.random() < 0.62) {
            return { id: "head.nod", options: { source: "auto", strength: this._rand(0.52, 0.78), duration: this._rand(0.44, 0.60) } };
          }
          this._tiltSign = -this._tiltSign;
          return { id: "head.tilt", options: { source: "auto", strength: this._rand(0.48, 0.72), sign: this._tiltSign, duration: this._rand(1.1, 1.8) } };
        }
        if (this.dialogueState === "thinking") {
          this._nextAutoMotionIn = this._rand(2.4, 4.2);
          this._tiltSign = -this._tiltSign;
          return { id: "head.tilt", options: { source: "auto", strength: this._rand(0.55, 0.75), sign: this._tiltSign, duration: this._rand(1.4, 2.2) } };
        }
        this._nextAutoMotionIn = this._rand(3.8, 6.8);
        if (Math.random() < 0.55) {
          this._tiltSign = -this._tiltSign;
          return { id: "head.tilt", options: { source: "auto", strength: this._rand(0.36, 0.55), sign: this._tiltSign, duration: this._rand(1.5, 2.4) } };
        }
        return { id: "head.nod", options: { source: "auto", strength: this._rand(0.38, 0.54), duration: this._rand(0.55, 0.72) } };
      }
    }

    return null;
  }
}
