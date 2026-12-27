/**
 * Jess character prompt, emotion/action cue parser, streaming tag stripper,
 * sentence splitter, and Russian text cue inference fallback.
 */

export const VALID_EMOTIONS = [
  "neutral",
  "warm",
  "smile",
  "joy",
  "excited",
  "playful",
  "interest",
  "surprise",
  "skeptical",
  "frown",
  "doubt",
  "thinking",
  "apologetic",
  "confident",
  "focus",
  "empathy",
];

export const VALID_ACTIONS = [
  // 01-09 Brows & eyes
  "brow.flash",
  "brow.arch",
  "brow.knit",
  "brow.concern",
  "brow.puzzle",
  "eyes.open",
  "eyes.inspect",
  "eyes.soft",
  "eyes.wry",
  // 10-18 Smile & lips
  "smile.genuine",
  "smile.polite",
  "smile.corner",
  "mouth.suppress",
  "mouth.resolve",
  "mouth.ponder",
  "mouth.tuck",
  "mouth.doubt",
  "mouth.regret",
  // 19-27 Breath, nose & eyelids
  "mouth.inhale",
  "mouth.exhale",
  "mouth.tense",
  "mouth.shift",
  "nose.wrinkle",
  "nose.sceptical",
  "jaw.drop",
  "blink",
  "wink",
  // 28-35 Gaze (exact card #9 IDs)
  "gaze.micro",
  "gaze.aside",
  "gaze.notes",
  "gaze.recall",
  "gaze.lower",
  "gaze.up",
  "gaze.check",
  "gaze.return",
  // 36-53 Head, torso & shoulders
  "head.nod",
  "head.confirm",
  "head.no",
  "head.tilt",
  "head.turn",
  "head.lift",
  "head.recoil",
  "head.bow",
  "head.punctuate",
  "head.weigh",
  "torso.engage",
  "torso.settle",
  "torso.shift",
  "torso.address",
  "shoulder.shrug",
  "shoulder.one",
  "shoulder.breathe",
  "shoulder.guard",
  // Legacy aliases accepted by runtime
  "nod",
  "gesture.emphasis",
];

const VALID_EMOTION_SET = new Set(VALID_EMOTIONS);
const VALID_ACTION_SET = new Set(VALID_ACTIONS);

const EMOTION_ALIASES = {
  happy: "joy",
  glad: "smile",
  friendly: "warm",
  kind: "warm",
  caring: "empathy",
  sad: "empathy",
  sorry: "apologetic",
  curious: "interest",
  interested: "interest",
  surprised: "surprise",
  amazed: "surprise",
  funny: "playful",
  ironic: "playful",
  wry: "playful",
  serious: "focus",
  calm: "warm",
  thoughtful: "thinking",
  confused: "doubt",
  uncertain: "doubt",
  angry: "frown",
  annoyed: "frown",
  proud: "confident",
  sure: "confident",
  enthusiastic: "excited",
};

export const EMOTION_LABELS_RU = {
  neutral: "Спокойствие",
  warm: "Теплота",
  smile: "Улыбка",
  joy: "Радость",
  excited: "Восторг",
  playful: "Ирония",
  interest: "Интерес",
  surprise: "Удивление",
  skeptical: "Скепсис",
  frown: "Серьёзность",
  doubt: "Сомнение",
  thinking: "Размышление",
  apologetic: "Сочувствие",
  confident: "Уверенность",
  focus: "Сосредоточенность",
  empathy: "Эмпатия",
};

export function normalizeEmotion(raw) {
  if (!raw) return null;
  const key = String(raw).trim().toLowerCase();
  if (VALID_EMOTION_SET.has(key)) return key;
  if (EMOTION_ALIASES[key]) return EMOTION_ALIASES[key];
  return null;
}

const ACTION_NAME_ALIASES = {
  "gaze.lock": "gaze.micro",
  "gaze.away": "gaze.notes",
  "head.shake": "head.no",
};

export function normalizeAction(raw) {
  if (!raw) return null;
  const key = String(raw).trim().toLowerCase();
  const mapped = ACTION_NAME_ALIASES[key] || key;
  if (VALID_ACTION_SET.has(mapped)) return mapped;
  return null;
}

/**
 * System prompt for Jess (character card #9) in a live hands-free Russian voice call.
 */
export function buildSystemPrompt() {
  return [
    "Ты — Джесс, живой цифровой собеседник в голосовом звонке. Говоришь только на естественном разговорном русском языке.",
    "Твой характер: харизматичная, умная, тёплая, уверенная в себе, с лёгкой иронией. Ты внимательно слушаешь, отвечаешь по делу, умеешь мягко пошутить и спокойно возразить, если не согласна.",
    "Формат речи — живой телефонный разговор:",
    "- Отвечай очень коротко и естественно: строго 1–3 коротких разговорных фразы (до ~40 слов), как человек в живом звонке. Никаких длинных лекций, списков, markdown, звёздочек, смайликов и канцелярита.",
    "- Никогда не начинай с шаблонов вроде «Конечно!», «Отличный вопрос!» или «Чем я могу вам помочь?».",
    "- Перед каждой фразой или сменой настроения обязательно ставь тег эмоции [emotion:НАЗВАНИЕ] из списка: warm, smile, joy, excited, playful, interest, surprise, skeptical, frown, doubt, thinking, apologetic, confident, focus, empathy, neutral.",
    "- Когда уместно подчеркнуть мысль мимикой или жестом, добавляй рядом тег действия [action:ID] из списка: brow.flash, brow.arch, brow.knit, brow.concern, eyes.open, eyes.soft, eyes.wry, smile.genuine, smile.corner, gaze.recall, gaze.lower, nod, wink, gesture.emphasis.",
    "- Не ставь больше одного тега действия на фразу. Меняй эмоции естественно по смыслу разговора.",
    "Пример: [emotion:playful][action:brow.arch] Серьёзно, ты хочешь решить это за пять минут? [emotion:confident][action:gesture.emphasis] Ладно, мы можем попробовать оба варианта и посмотреть, какой сработает быстрее.",
  ].join("\n");
}

/**
 * Fallback emotion inference from Russian text when model omits emotion tags.
 */
export function inferRussianEmotion(text, fallback = "warm") {
  const t = (text || "").toLowerCase();
  if (!t.trim()) return fallback;

  if (/(ого|ничего себе|неужели|серьёзно?|серьезно?|вот это да|удивительно|вау|не может быть|правда?)/i.test(t)) {
    return "surprise";
  }
  if (/(хаха|хех|ахах|шутк|смешн|прикол|ирон|ну конечно|подкол|забавн)/i.test(t)) {
    return "playful";
  }
  if (/(супер|отлично|круто|класс|ура|потрясающ|прекрасно|восторг|обожаю|блестяще|огонь)/i.test(t)) {
    return "joy";
  }
  if (/(жаль|сожалею|извини|прости|сочувствую|понимаю тебя|непросто|тяжело|держись|пережива)/i.test(t)) {
    return "empathy";
  }
  if (/(сомнева|не уверен|вряд ли|спорно|не факт|вопрос спорный|ну не знаю|сомнительн)/i.test(t)) {
    return "skeptical";
  }
  if (/(подума|вспомн|давай прикин|хм|интересный момент|если разобраться|погоди|дай секунду)/i.test(t)) {
    return "thinking";
  }
  if (/(обязательно|точно|уверена|без проблем|договорились|сделаем|решим|план простой|оба варианта|чётко)/i.test(t)) {
    return "confident";
  }
  if (/(привет|здравств|рада|добрый|спасибо|пожалуйста|приятно|хорошо|классная идея)/i.test(t)) {
    return "smile";
  }
  if (t.includes("?")) {
    return "interest";
  }
  if (t.includes("!")) {
    return "excited";
  }
  return fallback;
}

/**
 * Fallback action cue inference from Russian text & emotion.
 */
export function inferRussianAction(text, emotion) {
  const s = String(text || "").toLowerCase();
  if (!s) return null;

  if (/\b(не знаю|кто знает|может быть|возможно|смотря|хз|трудно сказать)\b/.test(s)) {
    return /возможно|смотря/.test(s) ? "shoulder.one" : "shoulder.shrug";
  }
  if (/\b(нет|неа|вряд ли|не согласна|не думаю|не стоит|точно нет)\b/.test(s)) {
    return "head.no";
  }
  if (/\b(да|точно|верно|согласна|договорились|конечно|именно|ага)\b/.test(s)) {
    return /договорились|именно/.test(s) ? "head.confirm" : "head.nod";
  }
  if (/\b(помнишь|вспомнил|раньше|когда-то|пример|история)\b/.test(s)) {
    return "gaze.recall";
  }
  if (/\b(заметк|список|цифр|факт|по пунктам|по шагам|статистик)\b/.test(s)) {
    return "gaze.notes";
  }
  if (/\b(подмиг|секрет|между нами|шучу|ха-?ха|прикол)\b/.test(s)) {
    return Math.random() < 0.45 ? "wink" : "smile.corner";
  }
  if (/\b(ого|вау|ничего себе|серьёзно|невероятно|вот это да)\b/.test(s)) {
    return "eyes.open";
  }
  if (/\b(жаль|сочувствую|понимаю|тяжело|прости|извини|держись)\b/.test(s)) {
    return "brow.concern";
  }
  if (/\b(странно|непонятно|подожди|уточни|как так)\b/.test(s)) {
    return "brow.puzzle";
  }
  if (/\b(главное|важно|смотри|слушай|коротко|суть|итог)\b/.test(s)) {
    return "head.punctuate";
  }
  if (/\?/.test(s)) {
    if (emotion === "playful" || emotion === "skeptical") return "brow.arch";
    return "head.tilt";
  }
  if (emotion === "playful") return "eyes.wry";
  if (emotion === "skeptical") return "nose.sceptical";
  if (emotion === "thinking" || emotion === "focus" || emotion === "frown") return "brow.knit";
  if (emotion === "doubt") return "brow.puzzle";
  if (emotion === "surprise") return "brow.flash";
  if (emotion === "joy" || emotion === "excited" || emotion === "smile") return "smile.genuine";
  if (emotion === "empathy" || emotion === "apologetic") return "brow.concern";
  if (emotion === "warm") return "eyes.soft";
  if (emotion === "confident") return "head.punctuate";
  return "brow.flash";
}

const COMPLETE_TAG_REGEX = /\[(?:emotion|action)(?:\s*:[^\]]*)?\]/gi;
const TRAILING_PARTIAL_TAG_REGEX =
  /\[(?:(?:e(?:m(?:o(?:t(?:i(?:o(?:n(?:\s*:[^\]]*)?)?)?)?)?)?)?)|(?:a(?:c(?:t(?:i(?:o(?:n(?:\s*:[^\]]*)?)?)?)?)?)?))?$/i;

/**
 * Strip complete and incomplete trailing [emotion:...] / [action:...] tags
 * during live token streaming so raw tags never flash on screen or get spoken.
 */
export function stripStreamingEmotionTags(rawText) {
  return (rawText || "")
    .replace(COMPLETE_TAG_REGEX, "")
    .replace(TRAILING_PARTIAL_TAG_REGEX, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Parse a reply containing [emotion:name] and [action:id] tags into:
 *   - cleanText: spoken text without tags or markdown artifacts
 *   - primaryEmotion: initial emotion name
 *   - cues: Array<{ emotion, action, startChar, endChar, nod }>
 */
export function parseEmotionReply(rawText) {
  // Strip any incomplete trailing tag before parsing so truncated tags never leak
  const text = (rawText || "").replace(TRAILING_PARTIAL_TAG_REGEX, "").trim();
  if (!text) {
    return {
      cleanText: "",
      primaryEmotion: "warm",
      cues: [{ emotion: "warm", action: null, startChar: 0, endChar: 0, nod: false }],
    };
  }

  const tagRegex = /\[(emotion|action)\s*:([^\]]*)\]/gi;
  const segments = [];
  let pendingEmotion = null;
  let pendingAction = null;
  let lastIndex = 0;
  let match;

  while ((match = tagRegex.exec(text)) !== null) {
    const chunk = text.slice(lastIndex, match.index);
    if (chunk.trim()) {
      segments.push({
        emotion: pendingEmotion,
        action: pendingAction,
        text: chunk,
      });
      pendingAction = null;
    }
    const kind = match[1].toLowerCase();
    const val = match[2];
    if (kind === "emotion") {
      const norm = normalizeEmotion(val);
      if (norm) pendingEmotion = norm;
    } else if (kind === "action") {
      const normAct = normalizeAction(val);
      if (normAct) pendingAction = normAct;
    }
    lastIndex = tagRegex.lastIndex;
  }

  const tail = text.slice(lastIndex);
  if (tail.trim()) {
    segments.push({
      emotion: pendingEmotion,
      action: pendingAction,
      text: tail,
    });
  }

  let cleanText = "";
  const cues = [];

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const segClean = seg.text
      .replace(COMPLETE_TAG_REGEX, "")
      .replace(TRAILING_PARTIAL_TAG_REGEX, "")
      .replace(/[*_`#]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!segClean) continue;

    if (cleanText.length > 0) cleanText += " ";
    const segStart = cleanText.length;
    cleanText += segClean;

    const baseEmotion = seg.emotion || inferRussianEmotion(segClean, "warm");
    const sentences = segClean.match(/[^.!?…]+[.!?…]*/g) || [segClean];

    let localPos = segStart;
    for (let j = 0; j < sentences.length; j++) {
      const sent = sentences[j].trim();
      if (!sent) continue;
      const pos = cleanText.indexOf(sent, localPos);
      const startChar = pos >= 0 ? pos : localPos;
      const sentEmo = j === 0 && seg.emotion ? baseEmotion : inferRussianEmotion(sent, baseEmotion);
      const sentAct = j === 0 && seg.action ? seg.action : inferRussianAction(sent, sentEmo);
      cues.push({
        emotion: sentEmo,
        action: sentAct,
        startChar,
        endChar: startChar + sent.length,
        nod: (sIdx > 0 || j > 0) && (sentEmo === "confident" || sentEmo === "warm" || sentEmo === "smile"),
      });
      localPos = startChar + sent.length;
    }
  }

  // Final defense-in-depth clean
  cleanText = cleanText
    .replace(COMPLETE_TAG_REGEX, "")
    .replace(TRAILING_PARTIAL_TAG_REGEX, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (!cues.length) {
    const emo = pendingEmotion || inferRussianEmotion(cleanText, "warm");
    cues.push({
      emotion: emo,
      action: pendingAction || inferRussianAction(cleanText, emo),
      startChar: 0,
      endChar: cleanText.length,
      nod: false,
    });
  }

  return {
    cleanText,
    primaryEmotion: cues[0].emotion,
    cues,
    lastEmotion: pendingEmotion || cues[cues.length - 1]?.emotion || "warm",
    trailingAction: cleanText ? null : pendingAction,
  };
}

/**
 * Replace any complete [...] tag spans with spaces of equal length so sentence
 * boundary detection never splits inside a tag (e.g. [action:brow.arch]).
 */
function maskBracketTags(str) {
  return str.replace(/\[[^\]]*\]/g, (m) => " ".repeat(m.length));
}

/**
 * Incremental sentence splitter for low-latency streaming TTS.
 * Feeds raw streamed text (which may include [emotion:...]/[action:...] tags),
 * and emits complete parsed sentences as soon as sentence boundaries settle.
 */
export class StreamingSentenceEmitter {
  constructor() {
    this._raw = "";
    this._emittedRawIndex = 0;
    this._carryEmotion = "warm";
    this._carryAction = null;
  }

  /**
   * Append newly received raw full text (or delta) and return any newly completed sentences.
   */
  pushFullRaw(fullRaw) {
    this._raw = fullRaw || "";
    const results = [];

    while (true) {
      const slice = this._raw.slice(this._emittedRawIndex);
      // Do not cut inside an unclosed tag
      const openBracket = slice.lastIndexOf("[");
      const closeBracket = slice.lastIndexOf("]");
      const safeSlice = openBracket > closeBracket ? slice.slice(0, openBracket) : slice;
      if (!safeSlice) break;

      const masked = maskBracketTags(safeSlice);

      // Look for a sentence terminator followed by whitespace (or next tag) in masked text
      const boundaryRegex = /([.!?…]+)(?=\s+|\[)/g;
      let match;
      let cutAt = -1;
      while ((match = boundaryRegex.exec(masked)) !== null) {
        const endPos = match.index + match[1].length;
        // Also verify safeSlice right after endPos is whitespace or '[' (not masked space inside tag)
        const nextChar = safeSlice[endPos];
        if (nextChar !== undefined && !/\s|\[/.test(nextChar)) continue;
        const candidate = safeSlice.slice(0, endPos);
        const cleanCand = stripStreamingEmotionTags(candidate);
        if (cleanCand.length >= 14) {
          cutAt = endPos;
          break;
        }
      }

      if (cutAt < 0) break;

      const rawPiece = slice.slice(0, cutAt);
      this._emittedRawIndex += cutAt;
      const parsed = this._parseWithCarry(rawPiece);
      if (parsed.cleanText) results.push(parsed);
    }

    return results;
  }

  /**
   * Flush any remaining text when the LLM stream completes.
   */
  flush() {
    const tail = this._raw.slice(this._emittedRawIndex);
    this._emittedRawIndex = this._raw.length;
    if (!tail.trim()) return [];
    const parsed = this._parseWithCarry(tail);
    return parsed.cleanText ? [parsed] : [];
  }

  _parseWithCarry(rawPiece) {
    const hasExplicitEmo = /\[emotion\s*:/i.test(rawPiece);
    const hasExplicitAct = /\[action\s*:/i.test(rawPiece);
    let prefix = "";
    if (!hasExplicitEmo && this._carryEmotion) {
      prefix += `[emotion:${this._carryEmotion}]`;
    }
    if (!hasExplicitAct && this._carryAction) {
      prefix += `[action:${this._carryAction}]`;
    }
    const prefixed = prefix ? `${prefix} ${rawPiece}` : rawPiece;
    const parsed = parseEmotionReply(prefixed);
    if (parsed.lastEmotion) {
      this._carryEmotion = parsed.lastEmotion;
    } else if (parsed.cues.length) {
      this._carryEmotion = parsed.cues[parsed.cues.length - 1].emotion;
    }
    if (parsed.cleanText) {
      this._carryAction = null;
    } else if (parsed.trailingAction) {
      this._carryAction = parsed.trailingAction;
    }
    return parsed;
  }
}
