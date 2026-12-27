/**
 * Multi-provider LLM client for direct browser calls
 * (Grok xAI, OpenAI, Anthropic, OpenRouter, Custom OpenAI-compatible).
 * Keys are stored ONLY in browser localStorage and sent ONLY to the chosen provider.
 */

export const STORAGE_KEY = "avatar_app_settings_v1";

export const XAI_FEMALE_VOICES = [
  { id: "ara", label: "Ara — тёплый и дружелюбный (женский)" },
  { id: "luna", label: "Luna — мягкий и нежный (женский)" },
  { id: "iris", label: "Iris — живой и обаятельный (женский)" },
  { id: "aurora", label: "Aurora — спокойный и ясный (женский)" },
  { id: "carina", label: "Carina — бархатный и заботливый (женский)" },
  { id: "celeste", label: "Celeste — уверенный и тёплый (женский)" },
  { id: "eve", label: "Eve — энергичный и выразительный (женский)" },
  { id: "liora", label: "Liora — уравновешенный (женский)" },
];

export const OPENAI_FEMALE_VOICES = [
  { id: "nova", label: "Nova — естественный женский" },
  { id: "shimmer", label: "Shimmer — мягкий женский" },
  { id: "coral", label: "Coral — выразительный женский" },
  { id: "sage", label: "Sage — спокойный женский" },
];

export const PROVIDERS = {
  xai: {
    id: "xai",
    label: "Grok (xAI)",
    endpoint: "https://api.x.ai/v1/chat/completions",
    modelsEndpoint: "https://api.x.ai/v1/models",
    ttsEndpoint: "https://api.x.ai/v1/tts",
    defaultModel: "grok-4.7",
    fallbackModels: ["grok-4.7", "grok-4-fast-non-reasoning", "grok-3", "grok-3-mini"],
    format: "openai",
    hasTts: true,
    corsNote: "Прямые запросы и нейроголос xAI работают из браузера. Из РФ может потребоваться VPN.",
    keyPlaceholder: "xai-...",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    endpoint: "https://api.openai.com/v1/chat/completions",
    modelsEndpoint: "https://api.openai.com/v1/models",
    ttsEndpoint: "https://api.openai.com/v1/audio/speech",
    defaultModel: "gpt-5.6-luna",
    fallbackModels: ["gpt-5.6-luna", "gpt-4.1-mini", "gpt-4o-mini"],
    format: "openai",
    hasTts: true,
    corsNote: "Прямые запросы поддерживаются. Из РФ требуется VPN. При неверном ключе браузер покажет сетевую ошибку.",
    keyPlaceholder: "sk-...",
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic (Claude)",
    endpoint: "https://api.anthropic.com/v1/messages",
    modelsEndpoint: "https://api.anthropic.com/v1/models",
    ttsEndpoint: "",
    defaultModel: "claude-haiku-5-5",
    fallbackModels: ["claude-haiku-5-5", "claude-sonnet-5-6"],
    format: "anthropic",
    hasTts: false,
    corsNote: "Прямые запросы поддерживаются (CORS включён). Из РФ может потребоваться VPN.",
    keyPlaceholder: "sk-ant-...",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    modelsEndpoint: "https://openrouter.ai/api/v1/models",
    ttsEndpoint: "",
    defaultModel: "x-ai/grok-4.7",
    fallbackModels: ["x-ai/grok-4.7", "openai/gpt-4o-mini", "anthropic/claude-haiku-5-5"],
    format: "openai",
    hasTts: false,
    corsNote: "Единый ключ для Grok, GPT и Claude с поддержкой CORS из браузера.",
    keyPlaceholder: "sk-or-v1-...",
  },
  custom: {
    id: "custom",
    label: "Свой OpenAI-совместимый API",
    endpoint: "",
    modelsEndpoint: "",
    ttsEndpoint: "",
    defaultModel: "gpt-4o-mini",
    fallbackModels: [],
    format: "openai",
    hasTts: false,
    corsNote: "Укажите базовый URL (например, https://openrouter.ai/api/v1). Сервер должен разрешать CORS.",
    keyPlaceholder: "API-ключ",
  },
};

export function cleanApiKey(raw) {
  return String(raw || "")
    .replace(/[\u200B-\u200D\uFEFF\r\n\t]/g, "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
}

export function detectProviderFromKey(rawKey) {
  const key = cleanApiKey(rawKey);
  if (!key) return null;
  if (/^xai-/i.test(key)) return "xai";
  if (/^sk-ant-/i.test(key)) return "anthropic";
  if (/^sk-or-/i.test(key)) return "openrouter";
  if (/^sk-/i.test(key)) return "openai";
  return null;
}

export function getDefaultSettings() {
  return {
    provider: "xai",
    apiKeys: { xai: "", openai: "", anthropic: "", openrouter: "", custom: "" },
    models: {
      xai: PROVIDERS.xai.defaultModel,
      openai: PROVIDERS.openai.defaultModel,
      anthropic: PROVIDERS.anthropic.defaultModel,
      openrouter: PROVIDERS.openrouter.defaultModel,
      custom: PROVIDERS.custom.defaultModel,
    },
    customBaseUrl: "",
    voiceURI: "",
    ttsMode: "auto", // "auto" (provider neural TTS -> browser fallback) | "browser"
    xaiVoice: "ara",
    openaiVoice: "nova",
    muted: false,
  };
}

export function loadSettings() {
  const defaults = getDefaultSettings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const mergedKeys = { ...defaults.apiKeys, ...(parsed.apiKeys || {}) };
    for (const k of Object.keys(mergedKeys)) {
      mergedKeys[k] = cleanApiKey(mergedKeys[k]);
    }
    return {
      ...defaults,
      ...parsed,
      provider: PROVIDERS[parsed.provider] ? parsed.provider : defaults.provider,
      apiKeys: mergedKeys,
      models: { ...defaults.models, ...(parsed.models || {}) },
      ttsMode: parsed.ttsMode === "browser" ? "browser" : "auto",
      xaiVoice: parsed.xaiVoice || defaults.xaiVoice,
      openaiVoice: parsed.openaiVoice || defaults.openaiVoice,
    };
  } catch (_) {
    return defaults;
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch (_) {
    return false;
  }
}

export function normalizeCustomEndpoint(baseUrl) {
  const trimmed = (baseUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

function normalizeCustomModelsEndpoint(baseUrl) {
  const trimmed = (baseUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.endsWith("/chat/completions")) return trimmed.replace(/\/chat\/completions$/, "/models");
  if (trimmed.endsWith("/v1")) return `${trimmed}/models`;
  return `${trimmed}/v1/models`;
}

function isModelUnavailableError(status, bodyText) {
  const lower = (bodyText || "").toLowerCase();
  if (status === 404) return true;
  return (
    lower.includes("model_not_found") ||
    lower.includes("not_found_error") ||
    (lower.includes("model") &&
      (lower.includes("does not exist") ||
        lower.includes("not found") ||
        lower.includes("not available") ||
        lower.includes("deprecated") ||
        lower.includes("invalid model")))
  );
}

export function formatHttpError(status, bodyText, providerId) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  const providerLabel = cfg.label;
  const lower = (bodyText || "").toLowerCase();

  // Region / country restrictions (common for users in Russia without VPN)
  if (
    lower.includes("unsupported_country") ||
    lower.includes("country, region, or territory not supported") ||
    lower.includes("not available in your country") ||
    lower.includes("region is not supported") ||
    lower.includes("geo") && status === 403 ||
    (status === 403 && (lower.includes("cloudflare") || lower.includes("access denied") || lower.includes("forbidden")))
  ) {
    return `Доступ к ${providerLabel} ограничен в вашем регионе (код ${status}). Включите VPN и попробуйте снова.`;
  }

  // Invalid / missing API key (note: xAI returns HTTP 400 with "Incorrect API key provided")
  if (
    status === 401 ||
    lower.includes("incorrect api key") ||
    lower.includes("invalid_api_key") ||
    lower.includes("invalid api key") ||
    lower.includes("invalid x-api-key") ||
    lower.includes("authentication_error") ||
    lower.includes("unauthorized")
  ) {
    return `Неверный API-ключ для ${providerLabel}. Проверьте, что ключ скопирован полностью и выбран правильный провайдер.`;
  }

  // No credits / billing
  if (
    status === 402 ||
    lower.includes("insufficient_quota") ||
    lower.includes("credit") ||
    lower.includes("balance") ||
    lower.includes("billing") ||
    lower.includes("exceeded your current quota") ||
    lower.includes("payment required") ||
    lower.includes("no credits")
  ) {
    return `На балансе ${providerLabel} нет средств или закончились кредиты. Пополните счёт в кабинете провайдера.`;
  }

  if (status === 403) {
    return `Нет доступа к ${providerLabel} (403). Возможна блокировка по региону (нужен VPN) или ограничения у ключа.`;
  }

  if (status === 429) {
    return `Превышен лимит запросов или квота ${providerLabel} (429). Подождите немного или проверьте баланс.`;
  }

  if (isModelUnavailableError(status, bodyText)) {
    return `Модель не найдена или недоступна у ${providerLabel} (код ${status}). Укажите другую модель в настройках.`;
  }

  if (status >= 500) {
    return `Сервер ${providerLabel} временно недоступен (код ${status}). Попробуйте повторить через несколько секунд.`;
  }

  // Try to extract short provider message if available
  let detail = "";
  try {
    const parsed = JSON.parse(bodyText);
    detail = parsed?.error?.message || parsed?.error || parsed?.message || "";
    if (typeof detail !== "string") detail = "";
  } catch (_) {
    // ignore
  }
  const cleanDetail = detail.trim().slice(0, 140);
  return cleanDetail
    ? `Ошибка ${providerLabel} (код ${status}): ${cleanDetail}`
    : `Ошибка ${providerLabel} (код ${status}). Проверьте ключ и настройки.`;
}

export function formatNetworkError(providerId) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  if (providerId === "openai") {
    return `Не удалось связаться с OpenAI. Возможные причины: нужен VPN (региональная блокировка), неверный API-ключ (OpenAI скрывает ошибку 401 от браузера) или нет интернета.`;
  }
  if (providerId === "custom") {
    return `Сетевая ошибка при обращении к вашему API. Проверьте URL, интернет, VPN и разрешение CORS на сервере.`;
  }
  return `Не удалось связаться с ${cfg.label}. Проверьте интернет или включите VPN (провайдер может быть недоступен в вашем регионе).`;
}

function buildHeaders(cfg, key) {
  if (cfg.format === "anthropic") {
    return {
      "Content-Type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    };
  }
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${key}`,
  };
  if (cfg.id === "openrouter") {
    headers["HTTP-Referer"] = typeof location !== "undefined" ? location.origin : "https://9jtwzn9jjh-commits.github.io";
    headers["X-Title"] = "3D Avatar App";
  }
  return headers;
}

const NON_CHAT_MODEL_RE = /(embed|tts|stt|whisper|transcribe|audio|voice|image|video|moderation|rerank|realtime|vision-only|dall-e|sora)/i;

/**
 * Fetch available chat models from the provider's /models endpoint for fallback.
 */
export async function fetchAvailableModels({ providerId, apiKey, customBaseUrl, signal }) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  const key = cleanApiKey(apiKey);
  const url = providerId === "custom" ? normalizeCustomModelsEndpoint(customBaseUrl) : cfg.modelsEndpoint;
  if (!url || !key) return [];

  const headers = cfg.format === "anthropic"
    ? {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      }
    : { Authorization: `Bearer ${key}` };

  try {
    const resp = await fetch(url, { method: "GET", headers, signal });
    if (!resp.ok) return [];
    const data = await resp.json();
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    return list
      .map((m) => (typeof m === "string" ? m : m?.id || m?.name || ""))
      .filter((id) => id && !NON_CHAT_MODEL_RE.test(id));
  } catch (_) {
    return [];
  }
}

function pickFallbackModel(providerId, failedModel, remoteModels) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  const failed = (failedModel || "").trim().toLowerCase();

  // First prefer a known good model that is in remoteModels
  if (remoteModels.length) {
    for (const pref of cfg.fallbackModels || []) {
      if (pref.toLowerCase() === failed) continue;
      if (remoteModels.some((m) => m.toLowerCase() === pref.toLowerCase())) {
        return pref;
      }
    }
    // Otherwise pick the first chat-looking model from remoteModels
    const preferredPrefix =
      providerId === "xai" ? /^grok-/i :
      providerId === "openai" ? /^gpt-/i :
      providerId === "anthropic" ? /^claude-/i : /.*/;
    const match = remoteModels.find((m) => m.toLowerCase() !== failed && preferredPrefix.test(m));
    if (match) return match;
    const any = remoteModels.find((m) => m.toLowerCase() !== failed);
    if (any) return any;
  }

  // Fallback to static list
  for (const pref of cfg.fallbackModels || []) {
    if (pref.toLowerCase() !== failed) return pref;
  }
  return null;
}

async function rawChatFetch({ cfg, endpoint, key, model, messages, systemPrompt, stream, maxTokens, signal }) {
  const headers = buildHeaders(cfg, key);
  let payload;
  if (cfg.format === "anthropic") {
    payload = {
      model,
      max_tokens: maxTokens || 512,
      system: systemPrompt || "",
      stream: !!stream,
      messages: messages.map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: m.content,
      })),
    };
  } else {
    payload = {
      model,
      stream: !!stream,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      messages: [
        ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
        ...messages.map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: m.content,
        })),
      ],
    };
  }

  try {
    return await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new Error(formatNetworkError(cfg.id));
  }
}

/**
 * Call the selected LLM provider with streaming (SSE), JSON fallback,
 * and automatic model fallback when the configured model is unavailable.
 */
export async function sendChatCompletion({
  providerId,
  apiKey,
  model,
  customBaseUrl,
  messages,
  systemPrompt,
  onToken,
  onModelFallback,
  signal,
  stream = true,
  maxTokens = 512,
}) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  const key = cleanApiKey(apiKey);
  if (!key) {
    throw new Error("Не указан API-ключ. Откройте настройки (⚙) и вставьте ключ.");
  }

  let chosenModel = (model || cfg.defaultModel).trim();
  const endpoint = providerId === "custom" ? normalizeCustomEndpoint(customBaseUrl) : cfg.endpoint;
  if (!endpoint) {
    throw new Error("Укажите базовый URL для своего API в настройках.");
  }

  let resp = await rawChatFetch({
    cfg,
    endpoint,
    key,
    model: chosenModel,
    messages,
    systemPrompt,
    stream,
    maxTokens,
    signal,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    if (isModelUnavailableError(resp.status, errText)) {
      const remoteModels = await fetchAvailableModels({ providerId, apiKey: key, customBaseUrl, signal });
      const fallback = pickFallbackModel(providerId, chosenModel, remoteModels);
      if (fallback) {
        chosenModel = fallback;
        onModelFallback?.(fallback);
        resp = await rawChatFetch({
          cfg,
          endpoint,
          key,
          model: chosenModel,
          messages,
          systemPrompt,
          stream,
          maxTokens,
          signal,
        });
        if (!resp.ok) {
          const errText2 = await resp.text().catch(() => "");
          throw new Error(formatHttpError(resp.status, errText2, cfg.id));
        }
      } else {
        throw new Error(formatHttpError(resp.status, errText, cfg.id));
      }
    } else {
      throw new Error(formatHttpError(resp.status, errText, cfg.id));
    }
  }

  const contentType = (resp.headers.get("content-type") || "").toLowerCase();

  // Non-streaming JSON fallback (also supports simple mocks or proxies)
  if (!stream || !contentType.includes("text/event-stream") || !resp.body) {
    const data = await resp.json();
    let full = "";
    if (cfg.format === "anthropic") {
      full = (data.content || [])
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("");
    } else {
      full = data.choices?.[0]?.message?.content || "";
    }
    if (full && onToken) onToken(full, full);
    return { text: full, model: chosenModel };
  }

  // SSE streaming parser
  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let fullText = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith("data:")) continue;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === "[DONE]") continue;

      let parsed;
      try {
        parsed = JSON.parse(dataStr);
      } catch (_) {
        continue;
      }

      let delta = "";
      if (cfg.format === "anthropic") {
        if (parsed.type === "content_block_delta" && parsed.delta?.type === "text_delta") {
          delta = parsed.delta.text || "";
        }
      } else {
        delta = parsed.choices?.[0]?.delta?.content || "";
      }

      if (delta) {
        fullText += delta;
        if (onToken) onToken(delta, fullText);
      }
    }
  }

  return { text: fullText, model: chosenModel };
}

/**
 * Tiny real request to verify provider, key, network/VPN, balance, and model.
 */
export async function testConnection({ providerId, apiKey, model, customBaseUrl, signal }) {
  const t0 = performance.now();
  let usedModel = (model || PROVIDERS[providerId]?.defaultModel || "").trim();
  let fellBackTo = null;

  try {
    const res = await sendChatCompletion({
      providerId,
      apiKey,
      model: usedModel,
      customBaseUrl,
      messages: [{ role: "user", content: "Ответь одним словом: ок" }],
      systemPrompt: "Отвечай предельно кратко.",
      stream: false,
      maxTokens: 16,
      signal,
      onModelFallback: (m) => {
        fellBackTo = m;
        usedModel = m;
      },
    });
    const latencyMs = Math.round(performance.now() - t0);
    return {
      ok: true,
      model: res.model || usedModel,
      fellBackTo,
      latencyMs,
      reply: (res.text || "").trim().slice(0, 60),
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || "Не удалось подключиться к провайдеру.",
    };
  }
}
