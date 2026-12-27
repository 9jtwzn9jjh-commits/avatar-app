/**
 * JESS Autonomous Behavior Director (Card #9 Rules, v2.4)
 * - Natural blinks (single & occasional double, suppressed during wink)
 * - Viewer-anchored eye contact with occasional brief glances
 * - Autonomous actions are subtle and fit the current state and emotion.
 *   Strong or specific actions come from LLM cues or text inference.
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

// Subtle autonomous actions only. Glances are handled separately below.
const STATE_POOLS = {
  idle: ["shoulder.breathe", "eyes.soft", "gaze.micro", "torso.settle"],
  listening: ["gaze.micro", "head.nod", "eyes.soft", "shoulder.breathe", "head.tilt", "smile.polite"],
  thinking: ["gaze.up", "gaze.recall", "gaze.lower", "mouth.ponder", "brow.knit", "head.weigh"],
  speaking: ["gaze.micro", "head.nod", "head.punctuate", "eyes.soft", "head.tilt", "brow.flash", "torso.engage"],
};

// Gentle emotion-specific flavor.
const EMOTION_POOLS = {
  calm: ["eyes.soft", "gaze.micro", "shoulder.breathe"],
  irony: ["eyes.wry", "smile.corner", "head.tilt"],
  laughter: ["smile.genuine", "head.nod", "eyes.soft"],
  concentration: ["brow.knit", "gaze.micro", "eyes.inspect"],
  empathy: ["brow.concern", "eyes.soft", "head.nod"],
  surprise: ["eyes.open", "brow.flash"],
};

// Stronger actions that only match a particular emotion; used rarely.
const RARE_EMOTION_ACTIONS = {
  irony: ["wink", "nose.sceptical"],
  laughter: ["mouth.suppress"],
  concentration: ["mouth.ponder"],
  empathy: ["mouth.regret", "gaze.lower"],
  surprise: ["jaw.drop", "head.recoil"],
};

// Relaxed actions after a sentence, matched to the emotion.
const POST_SENTENCE_POOLS = {
  calm: ["mouth.exhale", "smile.polite"],
  irony: ["smile.corner", "mouth.suppress"],
  laughter: ["mouth.suppress", "mouth.exhale"],
  concentration: ["mouth.ponder", "mouth.exhale"],
  empathy: ["mouth.exhale", "eyes.soft"],
  surprise: ["mouth.exhale"],
};

// Actions incompatible with a displayed emotion.
const CONFLICTS = {
  laughter: {
    "brow.flash": null,
    "eyes.open": null,
    "eyes.inspect": null,
    "brow.arch": "eyes.soft",
    "brow.knit": null,
    "brow.puzzle": null,
    "brow.concern": null,
    "nose.wrinkle": null,
    "nose.sceptical": null,
    "mouth.doubt": null,
    "mouth.regret": null,
    "mouth.tense": null,
    "mouth.shift": null,
    "jaw.drop": null,
    "shoulder.guard": null,
  },
  empathy: {
    "wink": null,
    "eyes.wry": "eyes.soft",
    "smile.corner": "eyes.soft",
    "nose.wrinkle": null,
    "nose.sceptical": null,
    "eyes.open": null,
    "brow.flash": null,
    "jaw.drop": null,
  },
  surprise: {
    "eyes.inspect": null,
    "mouth.suppress": null,
    "wink": null,
  },
  concentration: {
    "wink": null,
    "eyes.open": null,
    "jaw.drop": null,
  },
  irony: {
    "eyes.open": null,
    "jaw.drop": null,
  },
};

/**
 * Resolve an action against an emotion.
 * Returns null to suppress it, or the action id and a strength multiplier.
 */
export function resolveCompatibleAction(id, emotion, intensity = 1) {
  if (!emotion || emotion === "calm" || intensity < 0.35) return { id, scale: 1 };
  const table = CONFLICTS[emotion];
  if (table && Object.prototype.hasOwnProperty.call(table, id)) {
    const replacement = table[id];
    return replacement ? { id: replacement, scale: 0.6 } : null;
  }
  // A mild smile still has softened eyes; keep wide-eye actions gentle there.
  if (emotion === "laughter" && id.startsWith("brow.")) return { id, scale: 0.6 };
  return { id, scale: 1 };
}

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
    this._sinceCue = 10;
    this._sinceRare = 30;
    this._sinceBackchannel = 10;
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
    } else if (state === "speaking") {
      this._postSpeechTimer = 0;
    }

    // Return to the viewer whenever the conversational turn changes.
    this.gazeKey = null;
    this.gazeWeight = 0;
    this._glanceTimer = 0;
    if (state === "listening") {
      this._nextGlanceIn = this._rand(10.0, 16.0);
      this._nextAutoActionIn = this._rand(3.5, 5.5);
    } else if (state === "thinking") {
      this._nextGlanceIn = this._rand(0.5, 1.0);
      this._nextAutoActionIn = this._rand(1.4, 2.2);
    } else if (state === "speaking") {
      this._nextGlanceIn = this._rand(8.0, 13.0);
      this._nextAutoActionIn = this._rand(3.2, 4.8);
    } else {
      this._nextGlanceIn = this._rand(10.0, 16.0);
      this._nextAutoActionIn = this._rand(5.0, 8.0);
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
    if (this._recentActions[this._recentActions.length - 1] !== id) {
      this._recentActions.push(id);
    }
    if (this._recentActions.length > 6) this._recentActions.shift();
  }

  notifyCue() {
    this._sinceCue = 0;
    this._nextAutoActionIn = Math.max(this._nextAutoActionIn, this._rand(3.0, 4.5));
  }

  getReachableActions() {
    const all = new Set(["blink", "head.nod", "head.confirm", "head.tilt"]);
    for (const pools of [STATE_POOLS, EMOTION_POOLS, RARE_EMOTION_ACTIONS, POST_SENTENCE_POOLS]) {
      for (const arr of Object.values(pools)) arr.forEach((a) => all.add(a));
    }
    return [...all];
  }

  _pickFromPool(state, isSpeaking, emotion = "calm", { allowFacial = true, allowMotion = true, preferPostSpeech = false } = {}) {
    let raw;
    let rare = false;
    const quiet = state === "idle" || state === "listening";
    if (preferPostSpeech && !isSpeaking && allowFacial) {
      raw = POST_SENTENCE_POOLS[emotion] || POST_SENTENCE_POOLS.calm;
    } else if (!quiet && this._sinceRare > 12 && (RARE_EMOTION_ACTIONS[emotion] || []).length && Math.random() < 0.10) {
      raw = RARE_EMOTION_ACTIONS[emotion];
      rare = true;
    } else {
      const statePool = STATE_POOLS[state] || STATE_POOLS.idle;
      const emoPool = EMOTION_POOLS[emotion] || [];
      const useEmotion = emotion !== "calm" && emoPool.length && Math.random() < (quiet ? 0.25 : 0.45);
      raw = useEmotion ? emoPool : statePool;
    }

    const filter = (arr) => arr.filter((id) => {
      if (isSpeaking && OUT_OF_SPEECH_ONLY.has(id)) return false;
      if (quiet && (OUT_OF_SPEECH_ONLY.has(id) && !preferPostSpeech)) return false;
      if (quiet && emotion === "surprise" && !preferPostSpeech && id !== "gaze.micro") return false;
      const resolved = resolveCompatibleAction(id, emotion, 1);
      if (!resolved || resolved.id !== id) return false;
      const isMot = MOTION_ACTIONS.has(id);
      if (isMot && !allowMotion) return false;
      if (!isMot && !allowFacial) return false;
      return true;
    });

    let valid = filter(raw);
    if (!valid.length && rare) {
      rare = false;
      valid = filter(STATE_POOLS[state] || STATE_POOLS.idle);
    }
    if (!valid.length) return null;

    const recentSet = new Set(this._recentActions.slice(-3));
    let candidates = valid.filter((id) => !recentSet.has(id));
    if (!candidates.length) {
      const lastOne = this._recentActions[this._recentActions.length - 1];
      candidates = valid.filter((id) => id !== lastOne);
    }
    if (!candidates.length) candidates = valid;

    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    if (rare) this._sinceRare = 0;
    this.notifyActionPlayed(picked);
    return { id: picked, rare };
  }

  update(dt, { isSpeaking = false, hasActiveAction = false, hasFacialAction = null, hasMotionAction = null, emotion = "calm" } = {}) {
    const facialBusy = hasFacialAction !== null ? hasFacialAction : hasActiveAction;
    const motionBusy = hasMotionAction !== null ? hasMotionAction : hasActiveAction;
    let suggestedAction = null;
    this._sinceCue += dt;
    this._sinceRare += dt;
    this._sinceBackchannel += dt;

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

    // 2. Viewer-anchored gaze: fast saccades, mostly looking at the viewer
    if (this.gazeKey) {
      this._glanceTimer += dt;
      const u = this._glanceTimer / Math.max(0.05, this._glanceDuration);
      if (u >= 1) {
        this.gazeKey = null;
        this.gazeWeight = 0;
        this._nextGlanceIn =
          this.dialogueState === "thinking"
            ? this._rand(2.5, 4.5)
            : this._rand(9.0, 16.0);
      } else {
        this.gazeWeight = 1.0;
      }
    } else if (this.idleEnabled) {
      this._nextGlanceIn -= dt;
      if (this._nextGlanceIn <= 0) {
        if (facialBusy) {
          this._nextGlanceIn = this._rand(1.5, 3.0);
        } else if (this.dialogueState === "thinking") {
          const opts = ["gaze_up", "gaze_up_left", "gaze_up_right", "gaze_lower"];
          this.triggerGlance({
            key: opts[Math.floor(Math.random() * opts.length)],
            duration: this._rand(0.7, 1.1),
          });
        } else {
          // Idle, listening and speaking: occasional brief, small glance.
          const opts = this.dialogueState === "speaking"
            ? ["gaze_up", "gaze_lower", "gaze_micro_left", "gaze_micro_right"]
            : ["gaze_lower", "gaze_micro_left", "gaze_micro_right"];
          this.triggerGlance({
            key: opts[Math.floor(Math.random() * opts.length)],
            duration: this._rand(0.35, 0.6),
          });
        }
      }
    }

    // 3. Occasional post-sentence reaction matching the emotion
    if (this._postSpeechTimer > 0 && this.idleEnabled && !isSpeaking) {
      this._postSpeechTimer -= dt;
      if (this._postSpeechTimer <= 0) {
        this._postSpeechTimer = 0;
        if (!facialBusy && this.dialogueState !== "thinking" && Math.random() < 0.35) {
          const picked = this._pickFromPool(this.dialogueState, false, emotion, {
            allowFacial: true,
            allowMotion: false,
            preferPostSpeech: true,
          });
          if (picked) {
            this._nextAutoActionIn = this._rand(3.5, 5.5);
            return { id: picked.id, options: { source: "auto", strength: 0.65 } };
          }
        }
      }
    }

    // 4. Occasional listener nod when the user pauses
    if (this.dialogueState === "listening" && this._userWasSpeaking && this.userSpeechLevel < 0.08) {
      this._userPauseTimer += dt;
      if (this._userPauseTimer > 0.42 && !motionBusy) {
        this._userWasSpeaking = false;
        this._userPauseTimer = 0;
        if (this.idleEnabled && this._sinceBackchannel > 3.5 && Math.random() < 0.7) {
          const backchannel = Math.random() < 0.75 ? "head.nod" : "head.tilt";
          this._sinceBackchannel = 0;
          this.notifyActionPlayed(backchannel);
          this._nextAutoActionIn = this._rand(3.5, 5.5);
          return { id: backchannel, options: { source: "auto", strength: 0.45 } };
        }
      }
    }

    // 5. Periodic state- and emotion-appropriate autonomous micro-actions
    if (this.idleEnabled) {
      this._nextAutoActionIn -= dt;
      if (this._nextAutoActionIn <= 0) {
        this._nextAutoActionIn =
          this.dialogueState === "speaking"
            ? this._rand(3.6, 5.8)
            : this.dialogueState === "thinking"
              ? this._rand(2.0, 3.2)
              : this.dialogueState === "listening"
                ? this._rand(4.5, 7.0)
                : this._rand(6.0, 10.0);
        // Do not pile autonomous gestures on top of an existing one or a recent cue.
        if (!facialBusy && !motionBusy && this._sinceCue > 2.5) {
          const picked = this._pickFromPool(this.dialogueState, isSpeaking, emotion, {
            allowFacial: true,
            allowMotion: true,
          });
          if (picked) {
            const quiet = this.dialogueState === "idle" || this.dialogueState === "listening";
            const isGaze = picked.id.startsWith("gaze.");
            suggestedAction = {
              id: picked.id,
              options: {
                source: "auto",
                strength: isGaze ? 1.0 : picked.rare ? 0.7 : quiet ? 0.5 : 0.65,
              },
            };
          }
        }
      }
    }

    return suggestedAction;
  }
}
