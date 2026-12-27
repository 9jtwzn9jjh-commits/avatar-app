/**
 * JESS Autonomous Behavior Director (v3.0)
 * - Natural monotonic blinks (2.8–5.5s, occasional gentle double blink)
 * - Viewer-anchored eye contact with rare, brief, subtle glances
 * - Calm attentive listening (occasional subtle backchannel nod when user pauses)
 * - Subtle thoughtful focus while thinking (NO extreme side-eye grimaces)
 * - Zero random grotesque facial actions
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

export class BehaviorDirector {
  constructor() {
    this.dialogueState = "idle";
    this.idleEnabled = true;
    this.userSpeechLevel = 0;

    // Blink state: 0 = open, 1 = fully closed
    this.blinkPhase = 0;
    this._blinkTimer = 0;
    this._blinkActive = false;
    this._blinkDuration = 0.17;
    this._nextBlinkIn = this._rand(2.6, 4.8);
    this._doubleBlinkPending = false;

    // Subtle gaze glance state (viewer-anchored by default)
    this.gazeKey = null;      // "gaze_left" | "gaze_right" | "gaze_up" | "gaze_down"
    this.gazeWeight = 0;      // 0..1
    this._glanceTimer = 0;
    this._glanceDuration = 0;
    this._nextGlanceIn = this._rand(6.5, 11.0);

    // Subtle autonomous motion timing
    this._nextAutoMotionIn = this._rand(4.5, 7.5);
    this._thinkingGlanceDone = false;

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
      this.dialogueState = next;
      if (next === "listening" || next === "speaking") {
        // Immediately return eye contact to the viewer when listening or speaking
        this._clearGlance();
      }
      if (next === "thinking") {
        this._thinkingGlanceDone = false;
        this._nextGlanceIn = this._rand(0.55, 0.95);
      } else if (next === "listening") {
        this._nextGlanceIn = this._rand(7.0, 12.0);
        this._nextAutoMotionIn = this._rand(5.0, 8.5);
      } else if (next === "speaking") {
        this._nextGlanceIn = this._rand(8.0, 13.0);
        this._nextAutoMotionIn = this._rand(3.8, 6.5);
      }
    }
  }

  setIdleEnabled(enabled) {
    this.idleEnabled = !!enabled;
    if (!this.idleEnabled) {
      this._clearGlance();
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

  triggerBlink() {
    if (!this._blinkActive) {
      this._blinkActive = true;
      this._blinkTimer = 0;
      this._blinkDuration = this._rand(0.155, 0.195);
    }
  }

  triggerGlance({ key = "gaze_right", duration = 0.65 } = {}) {
    const valid = new Set(["gaze_left", "gaze_right", "gaze_up", "gaze_down"]);
    this.gazeKey = valid.has(key) ? key : "gaze_right";
    this._glanceTimer = 0;
    this._glanceDuration = Math.max(0.32, Math.min(1.2, duration));
    this.gazeWeight = 0.01;
  }

  update(dt, { isSpeaking = false, hasMotionAction = false, suppressBlink = false } = {}) {
    this._sinceCue += dt;
    this._sinceBackchannel += dt;

    // 1. Natural monotonic blinks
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
          this._nextBlinkIn = this._rand(0.14, 0.22);
        } else {
          this._nextBlinkIn = this._rand(2.8, 5.4);
        }
      } else {
        // Fast close (0..0.42), brief hold (0.42..0.54), smooth open (0.54..1.0)
        if (u < 0.42) {
          this.blinkPhase = u / 0.42;
        } else if (u < 0.54) {
          this.blinkPhase = 1.0;
        } else {
          this.blinkPhase = 1.0 - (u - 0.54) / 0.46;
        }
      }
    } else {
      this.blinkPhase = 0;
      this._nextBlinkIn -= dt;
      if (this._nextBlinkIn <= 0) {
        this.triggerBlink();
        if (Math.random() < 0.14) this._doubleBlinkPending = true;
      }
    }

    // 2. Viewer-anchored eye contact with rare, brief, subtle glances
    if (this.gazeKey) {
      this._glanceTimer += dt;
      const u = this._glanceTimer / Math.max(0.25, this._glanceDuration);
      if (u >= 1) {
        this._clearGlance();
      } else if (u < 0.18) {
        this.gazeWeight = u / 0.18;
      } else if (u > 0.80) {
        this.gazeWeight = (1 - u) / 0.20;
      } else {
        this.gazeWeight = 1.0;
      }
    } else if (this.idleEnabled) {
      this._nextGlanceIn -= dt;
      if (this._nextGlanceIn <= 0) {
        if (this.dialogueState === "thinking" && !this._thinkingGlanceDone) {
          this._thinkingGlanceDone = true;
          this.triggerGlance({ key: "gaze_up", duration: this._rand(0.55, 0.85) });
          this._nextGlanceIn = this._rand(3.0, 5.0);
        } else if (this.dialogueState === "listening" || this.dialogueState === "idle") {
          const keys = ["gaze_left", "gaze_right", "gaze_down"];
          const pick = keys[Math.floor(Math.random() * keys.length)];
          this.triggerGlance({ key: pick, duration: this._rand(0.45, 0.72) });
          this._nextGlanceIn = this._rand(7.5, 13.0);
        } else {
          this._nextGlanceIn = this._rand(6.0, 10.0);
        }
      }
    }

    // 3. Listener backchannel nod when user pauses after speaking
    if (this.dialogueState === "listening" && this._userWasSpeaking && this.userSpeechLevel < 0.08) {
      this._userPauseTimer += dt;
      if (this._userPauseTimer > 0.40 && !hasMotionAction) {
        this._userWasSpeaking = false;
        this._userPauseTimer = 0;
        if (this.idleEnabled && this._sinceBackchannel > 3.5 && Math.random() < 0.75) {
          this._sinceBackchannel = 0;
          return { id: "head.nod", options: { source: "auto", strength: 0.42 } };
        }
      }
    }

    // 4. Very subtle autonomous breathing / conversational micro-motion (NO head wandering!)
    if (this.idleEnabled && !hasMotionAction && this._sinceCue > 2.2) {
      this._nextAutoMotionIn -= dt;
      if (this._nextAutoMotionIn <= 0) {
        if (this.dialogueState === "speaking" && isSpeaking) {
          this._nextAutoMotionIn = this._rand(3.6, 6.2);
          const pick = Math.random() < 0.65 ? "head.nod" : "head.tilt";
          return { id: pick, options: { source: "auto", strength: 0.36 } };
        }
        if (this.dialogueState === "thinking") {
          this._nextAutoMotionIn = this._rand(3.0, 5.0);
          return { id: "head.tilt", options: { source: "auto", strength: 0.32 } };
        }
        this._nextAutoMotionIn = this._rand(6.5, 11.0);
        return { id: "shoulder.breathe", options: { source: "auto", strength: 0.35 } };
      }
    }

    return null;
  }
}
