/**
 * Emotion tag parsing, Russian heuristic fallback, and multi-beat expression scheduler
 * for the 17 ICT-FaceKit emotions in data/expressions.json.
 */

export const EMOTION_LIST = [
  "neutral", "warm", "smile", "joy", "excited", "playful",
  "interest", "surprise", "skeptical", "frown", "doubt",
  "thinking", "apologetic", "confident", "focus", "concern", "empathy",
];

export const EMOTION_SET = new Set(EMOTION_LIST);

export const EMOTION_LABELS_RU = {
  neutral: "Спокойствие",
  warm: "Теплота",
  smile: "Улыбка",
  joy: "Радость",
  excited: "Воодушевление",
  playful: "Игривость",
  interest: "Интерес",
  surprise: "Удивление",
  skeptical: "Скепсис",
  frown: "Недовольство",
  doubt: "Сомнение",
  thinking: "Раздумье",
  apologetic: "Извинение",
  confident: "Уверенность",
  focus: "Сосредоточенность",
  concern: "Забота",
  empathy: "Сочувствие",
};

const TAG_REGEX = /\[\s*emotion\s*:\s*([a-zA-Z_]+)\s*\]/gi;

export function buildSystemPrompt() {
  return [
    "Ты — живой, дружелюбный и выразительный голосовой AI-собеседник с 3D-аватаром. Общайся по-русски, живо и естественно, как в настоящем диалоге.",
    "Отвечай достаточно кратко (обычно 1–4 предложения), чтобы речь звучала естественно вслух, без длинных списков и markdown-разметки.",
    "ОБЯЗАТЕЛЬНО начинай каждый ответ с тега эмоции в квадратных скобках, например [emotion:warm] или [emotion:joy].",
    "В более длинных ответах (2+ предложения) можешь вставлять второй тег эмоции перед предложением, где меняется интонация.",
    `Доступные эмоции: ${EMOTION_LIST.join(", ")}.`,
    "Не упоминай сами теги в тексте и не используй звёздочки, решётки или эмодзи вместо тегов.",
  ].join("\n");
}

/**
 * Simple Russian heuristic emotion detector when an explicit tag is missing.
 */
export function inferRussianEmotion(text, fallback = "warm") {
  const s = (text || "").toLowerCase();
  if (!s.trim()) return fallback;

  if (/(ого|вау|невероятно|ничего себе|серьёзно\?|серьезно\?|удивительно)/.test(s)) {
    return "surprise";
  }
  if (/(ха-ха|хаха|шутк|смешн|прикол|подмиг|хитр)/.test(s)) {
    return "playful";
  }
  if (/(извини|прости|сожале|виноват|к сожалению)/.test(s)) {
    return "apologetic";
  }
  if (/(понимаю тебя|не переживай|тяжело|сочувств|поддерж|всё наладится|все наладится)/.test(s)) {
    return "empathy";
  }
  if (/(осторожн|риск|проблем|тревог|опасн|беспоко)/.test(s)) {
    return "concern";
  }
  if (/(сомнева|не уверен|вряд ли|спорно|хм\b)/.test(s)) {
    return "doubt";
  }
  if (/(серьёзно|ну да|как бы не так|скептич)/.test(s)) {
    return "skeptical";
  }
  if (/(подума|разберём|разберем|проанализир|представь|давай посчита)/.test(s)) {
    return "thinking";
  }
  if (/(супер|отлично|класс|прекрасно|ура|замечательно|обожаю|восторг)/.test(s)) {
    return s.includes("!") ? "excited" : "joy";
  }
  if (/(привет|здравствуй|рад[а]? |добр|приятно|спасибо|пожалуйста)/.test(s)) {
    return "warm";
  }
  if (/(точно|конечно|уверен|однозначно|гарантир|безусловно|верно)/.test(s)) {
    return "confident";
  }
  if (s.includes("?")) {
    return "interest";
  }
  if (s.includes("!")) {
    return "smile";
  }
  return fallback;
}

/**
 * Strip complete [emotion:...] tags and any incomplete trailing [emotion:... during streaming.
 */
export function stripStreamingEmotionTags(rawText) {
  let out = (rawText || "").replace(TAG_REGEX, "");
  // Hide incomplete tag at the end of a streaming chunk, e.g. "[emo" or "[emotion:jo"
  out = out.replace(/\[\s*e(?:m(?:o(?:t(?:i(?:o(?:n(?::[a-zA-Z_]*)?)?)?)?)?)?)?$/i, "");
  return out.replace(/^\s+/, "").replace(/[ \t]{2,}/g, " ");
}

/**
 * Parse [emotion:NAME] tags from a full reply, returning clean text and
 * character-indexed emotion cues for real-time facial expression changes.
 */
export function parseEmotionReply(rawText) {
  const input = rawText || "";
  const rawSegments = [];
  let lastIndex = 0;
  let currentEmotion = null;

  TAG_REGEX.lastIndex = 0;
  let match;
  while ((match = TAG_REGEX.exec(input)) !== null) {
    const before = input.slice(lastIndex, match.index);
    if (before.trim()) {
      rawSegments.push({ emotion: currentEmotion, text: before });
    }
    const candidate = match[1].toLowerCase();
    currentEmotion = EMOTION_SET.has(candidate) ? candidate : currentEmotion;
    lastIndex = match.index + match[0].length;
  }

  const tail = input.slice(lastIndex);
  if (tail.trim()) {
    rawSegments.push({ emotion: currentEmotion, text: tail });
  }

  if (rawSegments.length === 0) {
    const clean = input.replace(TAG_REGEX, "").trim();
    const emo = currentEmotion || inferRussianEmotion(clean, "warm");
    return {
      cleanText: clean,
      primaryEmotion: emo,
      cues: [{ emotion: emo, startChar: 0, endChar: clean.length, nod: false }],
    };
  }

  // Reconstruct cleanText and sentence-level cues so longer replies stay expressive
  let cleanText = "";
  const cues = [];

  for (let sIdx = 0; sIdx < rawSegments.length; sIdx++) {
    const seg = rawSegments[sIdx];
    const segClean = seg.text.replace(/\s+/g, " ").trim();
    if (!segClean) continue;

    if (cleanText.length > 0) cleanText += " ";
    const segStart = cleanText.length;
    cleanText += segClean;

    const baseEmotion = seg.emotion || inferRussianEmotion(segClean, "warm");

    // Split long segments into sentences to add subtle expression variety
    const sentences = segClean.match(/[^.!?…]+[.!?…]*/g) || [segClean];
    if (sentences.length > 1 && !seg.emotion) {
      let localPos = segStart;
      for (let j = 0; j < sentences.length; j++) {
        const sent = sentences[j].trim();
        if (!sent) continue;
        const pos = cleanText.indexOf(sent, localPos);
        const startChar = pos >= 0 ? pos : localPos;
        const sentEmo = inferRussianEmotion(sent, baseEmotion);
        cues.push({
          emotion: sentEmo,
          startChar,
          endChar: startChar + sent.length,
          nod: j > 0 && (sentEmo === "confident" || sentEmo === "warm" || sentEmo === "smile"),
        });
        localPos = startChar + sent.length;
      }
    } else if (sentences.length > 1) {
      // Explicit tag was provided for this segment; keep it on the first sentence
      // and allow gentle natural shifts on subsequent sentences if clearly cued.
      let localPos = segStart;
      for (let j = 0; j < sentences.length; j++) {
        const sent = sentences[j].trim();
        if (!sent) continue;
        const pos = cleanText.indexOf(sent, localPos);
        const startChar = pos >= 0 ? pos : localPos;
        const sentEmo = j === 0 ? baseEmotion : inferRussianEmotion(sent, baseEmotion);
        cues.push({
          emotion: sentEmo,
          startChar,
          endChar: startChar + sent.length,
          nod: j > 0,
        });
        localPos = startChar + sent.length;
      }
    } else {
      cues.push({
        emotion: baseEmotion,
        startChar: segStart,
        endChar: segStart + segClean.length,
        nod: sIdx > 0,
      });
    }
  }

  const primaryEmotion = cues[0]?.emotion || "warm";
  return { cleanText, primaryEmotion, cues };
}
