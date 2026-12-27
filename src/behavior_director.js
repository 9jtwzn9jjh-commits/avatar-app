/**
 * JESS Autonomous Behavior Director (Card #9 Rules)
 * - Natural blinks (single & occasional double, suppressed during wink)
 * - Viewer-anchored eye contact with state-appropriate brief glances (ZERO idle left-right wandering)
 * - State-aware micro-actions (listening, thinking, speaking, idle) with anti-repetition ring buffer
 * - Strict card rules: out-of-speech actions (13-22, 25) are never triggered while speaking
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

export const ACTION_ALIASES = {
  nod: "head.nod",
  "gesture.emphasis": "head.punctuate",
  "head.shake": "head.no",
  "gaze.lock": "gaze.micro",
  "gaze.away": "gaze.notes",
};

const STATE_POOLS = {
  idle: [
    "shoulder.breathe",
    "eyes.soft",
    "gaze.micro",
    "smile.polite",
  ],
  listening: [
    "head.nod",
    "head.tilt",
    "eyes.soft",
    "smile.polite",
    "gaze.micro",
    "torso.engage",
  ],
  thinking: [
    "gaze.up",
    "gaze.recall",
    "gaze.notes",
    "mouth.ponder",
    "brow.knit",
    "head.tilt",
  ],
  speaking: [
    "brow.flash",
    "brow.arch",
    "head.punctuate",
    "head.nod",
    "head.tilt",
    "eyes.soft",
    "eyes.wry",
    "smile.polite",
    "torso.engage",
    "shoulder.one",
  ],
};

export class BehaviorDirector {
  constructor() {
    this.dialogueState = "idle";
    this.idleEnabled = true;
    this.userSpeechLevel = 0;

    // Blink state
    this.blinkPhase = 0; // 0 = open, 1 = fully closed
    this._blinkTimer = 0;
    this._blinkActive = false;
    this._blinkDuration = 0.19;
    this._nextBlinkIn = this._rand(2.4, 5.2);
    this._doubleBlinkPending = false;

    // Gaze glance state (viewer-anchored by default)
    this.gazeKey = null;
    this.gazeWeight = 0;
    this._glanceTimer = 0;
    this._glanceDuration = 0;
    this._nextGlanceIn = this._rand(4.5, 8.5);

    // Autonomous micro-actions with anti-repetition ring buffer
    this._nextAutoActionIn = this._rand(3.2, 5.8);
    this._recentActions = [];

    // Listener backchannel nod detector
    this._userWasSpeaking = false;
    this._userPauseTimer = 0;
  }

  _rand(lo, hi) {
    return lo + Math.random() * (hi - lo);
  }

  setDialogueState(state) {
    if (this.dialogueState === state) return;
    this.dialogueState = state || "idle";
    this._userPauseTimer = 0;

    if (state === "listening") {
      // Immediately lock warm attentive gaze back onto the user
      this.gazeKey = null;
      this.gazeWeight = 0;
      this._glanceTimer = 0;
      this._nextGlanceIn = this._rand(6.5, 11.0);
      this._nextAutoActionIn = this._rand(2.6, 4.6);
    } else if (state === "thinking") {
      this._nextGlanceIn = this._rand(0.4, 1.1);
      this._nextAutoActionIn = this._rand(0.9, 1.8);
    } else if (state === "speaking") {
      this._nextGlanceIn = this._rand(3.8, 7.2);
      this._nextAutoActionIn = this._rand(2.0, 3.8);
    } else {
      // Idle: calm, steady viewer contact
      this.gazeKey = null;
      this.gazeWeight = 0;
      this._nextGlanceIn = this._rand(8.0, 14.0);
      this._nextAutoActionIn = this._rand(5.0, 8.5);
    }
  }

  setUserSpeechLevel(level) {
    this.userSpeechLevel = Math.max(0, Math.min(1, Number(level) || 0));
    if (this.userSpeechLevel > 0.14) {
      this._userWasSpeaking = true;
      this._userPauseTimer = 0;
    }
  }

  setIdleEnabled(enabled) {
    this.idleEnabled = !!enabled;
    if (!this.idleEnabled) {
      this.gazeKey = null;
      this.gazeWeight = 0;
    }
  }

  triggerBlink() {
    this._blinkActive = true;
    this._blinkTimer = 0;
    this._blinkDuration = this._rand(0.17, 0.22);
  }

  triggerGlance({ key = "gaze_up", duration = 0.65 } = {}) {
    this.gazeKey = key;
    this._glanceDuration = Math.max(0.28, duration);
    this._glanceTimer = 0;
  }

  notifyActionPlayed(id) {
    if (!id) return;
    this._recentActions.push(id);
    if (this._recentActions.length > 4) this._recentActions.shift();
  }

  _pickFromPool(state, isSpeaking) {
    const raw = STATE_POOLS[state] || STATE_POOLS.idle;
    const valid = raw.filter((id) => !(isSpeaking && OUT_OF_SPEECH_ONLY.has(id)));
    if (!valid.length) return null;

    // Avoid repeating any of the last 3 actions when alternatives exist
    const recentSet = new Set(this._recentActions.slice(-3));
    let candidates = valid.filter((id) => !recentSet.has(id));
    if (!candidates.length) {
      const lastOne = this._recentActions[this._recentActions.length - 1];
      candidates = valid.filter((id) => id !== lastOne);
    }
    if (!candidates.length) candidates = valid;

    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    this.notifyActionPlayed(picked);
    return picked;
  }

  update(dt, { isSpeaking = false, hasActiveAction = false } = {}) {
    let suggestedAction = null;

    // 1. Natural blink controller
    if (this._blinkActive) {
      this._blinkTimer += dt;
      const u = this._blinkTimer / this._blinkDuration;
      if (u >= 1) {
        this._blinkActive = false;
        this.blinkPhase = 0;
        if (this._doubleBlinkPending) {
          this._doubleBlinkPending = false;
          this._nextBlinkIn = this._rand(0.14, 0.24);
        } else {
          this._nextBlinkIn = this._rand(2.4, 5.6);
        }
      } else {
        // Fast close (0..0.38), brief full hold (0.38..0.52), smooth open (0.52..1.0)
        if (u < 0.38) {
          this.blinkPhase = u / 0.38;
        } else if (u < 0.52) {
          this.blinkPhase = 1.0;
        } else {
          this.blinkPhase = 1.0 - (u - 0.52) / 0.48;
        }
      }
    } else if (this.idleEnabled) {
      this._nextBlinkIn -= dt;
      if (this._nextBlinkIn <= 0) {
        this.triggerBlink();
        this._doubleBlinkPending = Math.random() < 0.14;
      }
    }

    // 2. Viewer-anchored gaze glances (NO idle left-right wandering!)
    if (this.gazeKey) {
      this._glanceTimer += dt;
      const u = this._glanceTimer / Math.max(0.05, this._glanceDuration);
      if (u >= 1) {
        this.gazeKey = null;
        this.gazeWeight = 0;
        this._nextGlanceIn =
          this.dialogueState === "thinking"
            ? this._rand(2.2, 4.0)
            : this._rand(5.0, 9.0);
      } else {
        const ramp = u < 0.22 ? u / 0.22 : u > 0.72 ? (1 - u) / 0.28 : 1.0;
        this.gazeWeight = ramp * ramp * (3 - 2 * ramp);
      }
    } else if (this.idleEnabled) {
      this._nextGlanceIn -= dt;
      if (this._nextGlanceIn <= 0) {
        if (this.dialogueState === "thinking") {
          const opts = ["gaze_up", "gaze_up_left", "gaze_up_right", "gaze_down"];
          this.triggerGlance({
            key: opts[Math.floor(Math.random() * opts.length)],
            duration: this._rand(0.75, 1.2),
          });
        } else if (this.dialogueState === "speaking") {
          // Occasional brief natural glance while speaking, mostly upward/recall
          const opts = ["gaze_up", "gaze_up_left", "gaze_up_right"];
          this.triggerGlance({
            key: opts[Math.floor(Math.random() * opts.length)],
            duration: this._rand(0.45, 0.7),
          });
        } else {
          // Listening & idle: stay viewer-anchored (no left-right wandering)
          this._nextGlanceIn = this._rand(7.0, 12.0);
        }
      }
    }

    // 3. Backchannel listener nod when user pauses after speaking
    if (this.dialogueState === "listening" && this._userWasSpeaking && this.userSpeechLevel < 0.08) {
      this._userPauseTimer += dt;
      if (this._userPauseTimer > 0.42 && !hasActiveAction) {
        this._userWasSpeaking = false;
        this._userPauseTimer = 0;
        const backchannel = Math.random() < 0.65 ? "head.nod" : "head.tilt";
        this.notifyActionPlayed(backchannel);
        suggestedAction = { id: backchannel, options: {} };
        this._nextAutoActionIn = this._rand(2.8, 5.0);
        return suggestedAction;
      }
    }

    // 4. Periodic state-appropriate autonomous micro-actions
    if (this.idleEnabled && !hasActiveAction) {
      this._nextAutoActionIn -= dt;
      if (this._nextAutoActionIn <= 0) {
        const picked = this._pickFromPool(this.dialogueState, isSpeaking);
        if (picked) {
          suggestedAction = { id: picked, options: {} };
        }
        this._nextAutoActionIn =
          this.dialogueState === "speaking"
            ? this._rand(2.4, 4.4)
            : this.dialogueState === "thinking"
              ? this._rand(1.8, 3.2)
              : this.dialogueState === "listening"
                ? this._rand(3.2, 5.6)
                : this._rand(5.5, 9.0);
      }
    }

    return suggestedAction;
  }
}
