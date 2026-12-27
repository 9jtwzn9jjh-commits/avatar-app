/**
 * JESS Autonomous Behavior Director (Card #9 Rules, v2.3)
 * - Natural blinks (single & occasional double, suppressed during wink)
 * - Viewer-anchored eye contact with state-appropriate brief glances (ZERO idle left-right wandering)
 * - Full coverage of all 53 card actions across states, emotions, and post-sentence pauses
 * - Supports concurrent facial + motion actions with anti-repetition ring buffer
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

// Widened pools covering all 53 card actions sensibly by dialogue state
const STATE_POOLS = {
  idle: [
    "shoulder.breathe", "eyes.soft", "gaze.micro", "smile.polite",
    "torso.settle", "torso.shift", "head.tilt", "gaze.return",
    "mouth.inhale", "mouth.exhale",
  ],
  listening: [
    "head.nod", "head.confirm", "head.tilt", "head.weigh",
    "eyes.soft", "eyes.inspect", "smile.polite", "smile.corner",
    "brow.flash", "brow.arch", "gaze.micro", "gaze.check", "gaze.return",
    "torso.engage", "torso.shift", "torso.address", "shoulder.breathe",
    "mouth.inhale", "mouth.resolve", "mouth.ponder",
  ],
  thinking: [
    "gaze.up", "gaze.recall", "gaze.notes", "gaze.aside", "gaze.lower",
    "mouth.ponder", "mouth.tuck", "mouth.doubt", "mouth.shift", "mouth.tense",
    "brow.knit", "brow.puzzle", "head.tilt", "head.weigh", "head.turn",
    "head.lift", "shoulder.shrug", "shoulder.one",
  ],
  speaking: [
    "brow.flash", "brow.arch", "brow.knit", "brow.concern", "brow.puzzle",
    "eyes.open", "eyes.inspect", "eyes.soft", "eyes.wry",
    "smile.genuine", "smile.polite", "smile.corner",
    "nose.wrinkle", "nose.sceptical",
    "gaze.micro", "gaze.aside", "gaze.notes", "gaze.recall", "gaze.lower", "gaze.up", "gaze.check", "gaze.return",
    "wink",
    "head.nod", "head.confirm", "head.no", "head.tilt", "head.turn",
    "head.lift", "head.recoil", "head.bow", "head.punctuate", "head.weigh",
    "torso.engage", "torso.settle", "torso.shift", "torso.address",
    "shoulder.shrug", "shoulder.one", "shoulder.breathe", "shoulder.guard",
  ],
};

// Emotion-specific flavor pools blended with state pools so reactions feel contextually alive
const EMOTION_POOLS = {
  calm: [
    "eyes.soft", "smile.polite", "head.nod", "torso.settle", "shoulder.breathe",
    "gaze.micro", "gaze.return", "mouth.exhale", "mouth.resolve",
  ],
  irony: [
    "eyes.wry", "brow.arch", "smile.corner", "nose.sceptical", "wink",
    "head.tilt", "head.turn", "shoulder.one", "shoulder.shrug",
    "mouth.suppress", "mouth.doubt", "gaze.aside", "gaze.check",
  ],
  laughter: [
    "smile.genuine", "smile.polite", "head.nod", "head.lift", "head.recoil",
    "torso.engage", "shoulder.breathe", "mouth.suppress", "mouth.inhale", "eyes.soft",
  ],
  concentration: [
    "brow.knit", "brow.puzzle", "eyes.inspect", "head.weigh", "head.punctuate", "head.no",
    "torso.engage", "torso.address", "gaze.notes", "gaze.recall", "gaze.up",
    "mouth.ponder", "mouth.tense", "mouth.shift", "mouth.resolve",
  ],
  empathy: [
    "brow.concern", "eyes.soft", "head.bow", "head.nod", "head.confirm", "head.tilt",
    "torso.engage", "torso.settle", "shoulder.guard",
    "mouth.regret", "mouth.exhale", "gaze.lower", "gaze.return",
  ],
  surprise: [
    "eyes.open", "brow.flash", "brow.arch", "head.recoil", "head.lift",
    "jaw.drop", "mouth.inhale", "mouth.tuck", "nose.wrinkle",
    "shoulder.shrug", "shoulder.guard",
  ],
};

// Post-sentence pause pool so out-of-speech mouth actions (13-22, 25) get natural chances between utterances
const POST_SENTENCE_POOL = [
  "mouth.exhale", "mouth.inhale", "mouth.resolve", "mouth.ponder",
  "mouth.suppress", "mouth.tuck", "mouth.doubt", "mouth.regret",
  "mouth.tense", "mouth.shift", "jaw.drop",
];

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

    // Gaze glance state (viewer-anchored by default, NO idle left-right wandering)
    this.gazeKey = null;
    this.gazeWeight = 0;
    this._glanceTimer = 0;
    this._glanceDuration = 0;
    this._nextGlanceIn = this._rand(4.5, 8.5);

    // Autonomous micro-actions with anti-repetition ring buffer
    this._nextAutoActionIn = this._rand(2.6, 4.8);
    this._recentActions = [];

    // Listener backchannel nod detector
    this._userWasSpeaking = false;
    this._userPauseTimer = 0;

    // Post-sentence out-of-speech opportunity detector
    this._wasSpeaking = false;
    this._postSpeechTimer = 0;
  }

  _rand(lo, hi) {
    return lo + Math.random() * (hi - lo);
  }

  setDialogueState(state) {
    if (this.dialogueState === state) return;
    const prev = this.dialogueState;
    this.dialogueState = state || "idle";
    this._userPauseTimer = 0;

    if (prev === "speaking" && (state === "listening" || state === "idle")) {
      this._postSpeechTimer = 0.25;
    }

    if (state === "listening") {
      // Immediately lock warm attentive gaze back onto the user
      this.gazeKey = null;
      this.gazeWeight = 0;
      this._glanceTimer = 0;
      this._nextGlanceIn = this._rand(6.5, 11.0);
      this._nextAutoActionIn = this._rand(2.2, 4.2);
    } else if (state === "thinking") {
      this._nextGlanceIn = this._rand(0.4, 1.1);
      this._nextAutoActionIn = this._rand(0.7, 1.5);
    } else if (state === "speaking") {
      this._nextGlanceIn = this._rand(3.8, 7.2);
      this._nextAutoActionIn = this._rand(1.6, 3.2);
    } else {
      // Idle: calm, steady viewer contact
      this.gazeKey = null;
      this.gazeWeight = 0;
      this._nextGlanceIn = this._rand(8.0, 14.0);
      this._nextAutoActionIn = this._rand(4.5, 7.5);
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
    if (this._recentActions.length > 6) this._recentActions.shift();
  }

  getReachableActions() {
    const all = new Set(["blink"]);
    for (const arr of Object.values(STATE_POOLS)) arr.forEach((a) => all.add(a));
    for (const arr of Object.values(EMOTION_POOLS)) arr.forEach((a) => all.add(a));
    POST_SENTENCE_POOL.forEach((a) => all.add(a));
    return [...all];
  }

  _pickFromPool(state, isSpeaking, emotion = "calm", { allowFacial = true, allowMotion = true, preferPostSpeech = false } = {}) {
    let raw;
    if (preferPostSpeech && !isSpeaking && allowFacial) {
      const emoPool = (EMOTION_POOLS[emotion] || []).filter((id) => OUT_OF_SPEECH_ONLY.has(id));
      raw = emoPool.length && Math.random() < 0.65 ? emoPool : POST_SENTENCE_POOL;
    } else {
      const statePool = STATE_POOLS[state] || STATE_POOLS.idle;
      const emoPool = EMOTION_POOLS[emotion] || [];
      raw = emoPool.length && Math.random() < 0.45 ? emoPool : statePool;
    }

    const valid = raw.filter((id) => {
      if (isSpeaking && OUT_OF_SPEECH_ONLY.has(id)) return false;
      const isMot = MOTION_ACTIONS.has(id);
      if (isMot && !allowMotion) return false;
      if (!isMot && !allowFacial) return false;
      return true;
    });
    if (!valid.length) return null;

    // Avoid repeating any of the last 4 actions when alternatives exist
    const recentSet = new Set(this._recentActions.slice(-4));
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

  update(dt, { isSpeaking = false, hasActiveAction = false, hasFacialAction = null, hasMotionAction = null, emotion = "calm" } = {}) {
    const facialBusy = hasFacialAction !== null ? hasFacialAction : hasActiveAction;
    const motionBusy = hasMotionAction !== null ? hasMotionAction : hasActiveAction;
    let suggestedAction = null;

    // Track end-of-sentence speech pause so out-of-speech actions get natural chances
    if (this._wasSpeaking && !isSpeaking) {
      this._postSpeechTimer = 0.22;
    }
    this._wasSpeaking = isSpeaking;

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
          // Occasional brief natural upward/recall glance while speaking
          const opts = ["gaze_up", "gaze_up_left", "gaze_up_right"];
          this.triggerGlance({
            key: opts[Math.floor(Math.random() * opts.length)],
            duration: this._rand(0.45, 0.7),
          });
        } else {
          // Listening & idle: stay viewer-anchored (zero idle left-right wandering)
          this._nextGlanceIn = this._rand(7.0, 12.0);
        }
      }
    }

    // 3. Post-sentence pause opportunity for out-of-speech mouth actions (13-22, 25)
    if (this._postSpeechTimer > 0 && this.idleEnabled && !isSpeaking && !facialBusy) {
      this._postSpeechTimer -= dt;
      if (this._postSpeechTimer <= 0 && Math.random() < 0.55) {
        const picked = this._pickFromPool(this.dialogueState, false, emotion, {
          allowFacial: true,
          allowMotion: false,
          preferPostSpeech: true,
        });
        if (picked) {
          this._nextAutoActionIn = this._rand(2.4, 4.4);
          return { id: picked, options: {} };
        }
      }
    }

    // 4. Backchannel listener nod when user pauses after speaking
    if (this.dialogueState === "listening" && this._userWasSpeaking && this.userSpeechLevel < 0.08) {
      this._userPauseTimer += dt;
      if (this._userPauseTimer > 0.42 && !motionBusy) {
        this._userWasSpeaking = false;
        this._userPauseTimer = 0;
        const r = Math.random();
        const backchannel = r < 0.5 ? "head.nod" : r < 0.8 ? "head.confirm" : "head.tilt";
        this.notifyActionPlayed(backchannel);
        suggestedAction = { id: backchannel, options: {} };
        this._nextAutoActionIn = this._rand(2.6, 4.6);
        return suggestedAction;
      }
    }

    // 5. Periodic state- & emotion-appropriate autonomous micro-actions
    if (this.idleEnabled && (!facialBusy || !motionBusy)) {
      this._nextAutoActionIn -= dt;
      if (this._nextAutoActionIn <= 0) {
        const picked = this._pickFromPool(this.dialogueState, isSpeaking, emotion, {
          allowFacial: !facialBusy,
          allowMotion: !motionBusy,
        });
        if (picked) {
          suggestedAction = { id: picked, options: {} };
        }
        this._nextAutoActionIn =
          this.dialogueState === "speaking"
            ? this._rand(1.8, 3.4)
            : this.dialogueState === "thinking"
              ? this._rand(1.4, 2.6)
              : this.dialogueState === "listening"
                ? this._rand(2.6, 4.8)
                : this._rand(4.8, 8.0);
      }
    }

    return suggestedAction;
  }
}
