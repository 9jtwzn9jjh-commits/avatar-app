/**
 * Multi-provider LLM client for direct browser calls
 * (Grok xAI, OpenAI, Anthropic, OpenRouter, Custom OpenAI-compatible).
 * Keys are stored only on the user's device and sent directly to the chosen provider.
 */

export const STORAGE_KEY = "avatar_app_settings_v1";

export const DEFAULT_CHAT_TIMEOUT_MS = 35000;
export const DEFAULT_TEST_TIMEOUT_MS = 20000;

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
    sttEndpoint: "https://api.x.ai/v1/stt",
    hasStt: true,
    defaultModel: "grok-4.7",
    fallbackModels: ["grok-4.7", "grok-4.3", "grok-4-fast-non-reasoning", "grok-3", "grok-3-mini"],
    format: "openai",
    hasTts: true,
    corsNote: "Есть встроенный женский голос. В некоторых регионах требуется VPN.",
    keyPlaceholder: "xai-...",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    endpoint: "https://api.openai.com/v1/chat/completions",
    modelsEndpoint: "https://api.openai.com/v1/models",
    ttsEndpoint: "https://api.openai.com/v1/audio/speech",
    sttEndpoint: "https://api.openai.com/v1/audio/transcriptions",
    hasStt: true,
    defaultModel: "gpt-5.6-luna",
    fallbackModels: ["gpt-5.6-luna", "gpt-5.6-terra", "gpt-4.1-mini"],
    format: "openai",
    hasTts: true,
    corsNote: "Есть встроенный женский голос. В некоторых регионах требуется VPN.",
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
    hasStt: false,
    corsNote: "Голосовой ввод через браузер и голос устройства. В некоторых регионах требуется VPN.",
    keyPlaceholder: "sk-ant-...",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    modelsEndpoint: "https://openrouter.ai/api/v1/models",
    ttsEndpoint: "",
    defaultModel: "x-ai/grok-4.7",
    fallbackModels: ["x-ai/grok-4.7", "openai/gpt-4.1-mini", "anthropic/claude-haiku-5-5"],
    format: "openai",
    hasTts: false,
    hasStt: false,
    corsNote: "Один ключ для Grok, GPT и Claude. Голосовой ввод через браузер и голос устройства.",
    keyPlaceholder: "sk-or-v1-...",
  },
  custom: {
    id: "custom",
    label: "Свой сервер API",
    endpoint: "",
    modelsEndpoint: "",
    ttsEndpoint: "",
    defaultModel: "gpt-4.1-mini",
    fallbackModels: [],
    format: "openai",
    hasTts: false,
    hasStt: true,
    corsNote: "Укажите адрес вашего OpenAI-совместимого сервера API.",
    keyPlaceholder: "Ключ доступа",
  },
};

export function cleanApiKey(raw) {
  return (raw || "")
    .replace(/[\u200B-\u200D\uFEFF\s]+/g, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^Bearer/i, "")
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

export function isLikelyMobileDevice() {
  if (typeof navigator === "undefined") return false;
  if (navigator.userAgentData && typeof navigator.userAgentData.mobile === "boolean") {
    return navigator.userAgentData.mobile;
  }
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android|Mobile|IEMobile|Opera Mini/i.test(ua)) return true;
  if (typeof window !== "undefined" && window.matchMedia) {
    try {
      if (window.matchMedia("(pointer: coarse)").matches && window.innerWidth <= 900) return true;
    } catch (_) {}
  }
  return false;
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
    ttsMode: "auto", // "auto" (provider voice if available, else device) | "browser"
    xaiVoice: "ara",
    openaiVoice: "nova",
    muted: false,
    voiceBargeIn: !isLikelyMobileDevice(),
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

    let provider = PROVIDERS[parsed.provider] ? parsed.provider : defaults.provider;
    let migrated = false;

    // If a previously saved key sits under the wrong provider, move it to the provider its prefix indicates.
    for (const prov of ["xai", "openai", "anthropic", "openrouter"]) {
      const k = mergedKeys[prov];
      if (!k) continue;
      const detected = detectProviderFromKey(k);
      if (detected && detected !== prov) {
        if (!mergedKeys[detected]) {
          mergedKeys[detected] = k;
          mergedKeys[prov] = "";
          if (provider === prov) {
            provider = detected;
          }
          migrated = true;
        }
      }
    }

    const result = {
      ...defaults,
      ...parsed,
      provider,
      apiKeys: mergedKeys,
      models: { ...defaults.models, ...(parsed.models || {}) },
      ttsMode: parsed.ttsMode === "browser" ? "browser" : "auto",
      xaiVoice: parsed.xaiVoice || defaults.xaiVoice,
      openaiVoice: parsed.openaiVoice || defaults.openaiVoice,
      voiceBargeIn: typeof parsed.voiceBargeIn === "boolean" ? parsed.voiceBargeIn : defaults.voiceBargeIn,
    };

    if (migrated) {
      saveSettings(result);
    }
    return result;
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

function isUnsupportedParamError(status, bodyText) {
  if (status !== 400 && status !== 422) return false;
  const lower = (bodyText || "").toLowerCase();
  return (
    lower.includes("reasoning_effort") ||
    lower.includes("max_completion_tokens") ||
    lower.includes("max_tokens")
  );
}

export function formatHttpError(status, bodyText, providerId) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  const providerLabel = cfg.label;
  const lower = (bodyText || "").toLowerCase();

  if (
    lower.includes("unsupported_country") ||
    lower.includes("country, region, or territory not supported") ||
    lower.includes("not available in your country") ||
    lower.includes("region is not supported") ||
    (lower.includes("geo") && status === 403) ||
    (status === 403 && (lower.includes("cloudflare") || lower.includes("access denied") || lower.includes("forbidden")))
  ) {
    return `Доступ к ${providerLabel} ограничен в вашем регионе. Включите VPN и попробуйте снова.`;
  }

  if (
    status === 401 ||
    lower.includes("incorrect api key") ||
    lower.includes("invalid_api_key") ||
    lower.includes("invalid api key") ||
    lower.includes("invalid x-api-key") ||
    lower.includes("authentication_error") ||
    lower.includes("unauthorized")
  ) {
    return `Неверный API-ключ для ${providerLabel}. Проверьте, что ключ скопирован полностью.`;
  }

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
    return `Доступ к ${providerLabel} ограничен (403). Попробуйте включить VPN или проверьте права ключа.`;
  }

  if (status === 429) {
    return `Превышен лимит запросов ${providerLabel} (429). Подождите немного или проверьте баланс.`;
  }

  if (isModelUnavailableError(status, bodyText)) {
    return `Модель недоступна у ${providerLabel} (код ${status}). Выберите другую модель в настройках.`;
  }

  if (status >= 500) {
    return `Сервер ${providerLabel} временно недоступен (код ${status}). Попробуйте чуть позже.`;
  }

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
    return "Не удалось подключиться к OpenAI. Проверьте интернет, ключ или включите VPN.";
  }
  if (providerId === "custom") {
    return "Не удалось подключиться к вашему серверу API. Проверьте адрес и интернет.";
  }
  return `Не удалось подключиться к ${cfg.label}. Проверьте интернет или включите VPN.`;
}

function createTimeoutController(externalSignal, timeoutMs) {
  const ctrl = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    ctrl.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      ctrl.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, timeoutMs)
    : null;

  return {
    signal: ctrl.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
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

function getReasoningEffort(providerId, model) {
  const m = (model || "").toLowerCase();
  if (providerId === "openai") {
    // GPT-5.x models default to medium reasoning; "none" makes live dialogue fast and avoids empty replies.
    if (/^gpt-5/.test(m)) return "none";
    return null;
  }
  if (providerId === "xai") {
    // grok-4.7 / 4.6 / 4.5 default to "high" reasoning and accept "low"; grok-4.3 accepts "none".
    if (/^grok-4\.3/.test(m)) return "none";
    if (/^grok-4\.[567]/.test(m)) return "low";
    return null;
  }
  return null;
}

const NON_CHAT_MODEL_RE = /(embed|tts|stt|whisper|transcribe|audio|voice|image|video|moderation|rerank|realtime|vision-only|dall-e|sora)/i;

/**
 * Fetch available chat models from the provider's /models endpoint for fallback.
 */
export async function fetchAvailableModels({ providerId, apiKey, customBaseUrl, signal, timeoutMs = 10000 }) {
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

  const tc = createTimeoutController(signal, timeoutMs);
  try {
    const resp = await fetch(url, { method: "GET", headers, signal: tc.signal });
    if (!resp.ok) return [];
    const data = await resp.json();
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    return list
      .map((m) => (typeof m === "string" ? m : m?.id || m?.name || ""))
      .filter((id) => id && !NON_CHAT_MODEL_RE.test(id));
  } catch (_) {
    return [];
  } finally {
    tc.cleanup();
  }
}

function pickFallbackModel(providerId, failedModel, remoteModels) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  const failed = (failedModel || "").trim().toLowerCase();

  if (remoteModels.length) {
    for (const pref of cfg.fallbackModels || []) {
      if (pref.toLowerCase() === failed) continue;
      if (remoteModels.some((m) => m.toLowerCase() === pref.toLowerCase())) {
        return pref;
      }
    }
    const preferredPrefix =
      providerId === "xai" ? /^grok-/i :
      providerId === "openai" ? /^gpt-/i :
      providerId === "anthropic" ? /^claude-/i : /.*/;
    const match = remoteModels.find((m) => m.toLowerCase() !== failed && preferredPrefix.test(m));
    if (match) return match;
    const any = remoteModels.find((m) => m.toLowerCase() !== failed);
    if (any) return any;
  }

  for (const pref of cfg.fallbackModels || []) {
    if (pref.toLowerCase() !== failed) return pref;
  }
  return null;
}

function buildChatPayload({ cfg, model, messages, systemPrompt, stream, maxTokens, stripOptional = false }) {
  if (cfg.format === "anthropic") {
    return {
      model,
      max_tokens: maxTokens || 2048,
      system: systemPrompt || "",
      stream: !!stream,
      messages: messages.map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: m.content,
      })),
    };
  }

  const payload = {
    model,
    stream: !!stream,
    messages: [
      ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
      ...messages.map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: m.content,
      })),
    ],
  };

  if (!stripOptional) {
    const effort = getReasoningEffort(cfg.id, model);
    if (effort) {
      payload.reasoning_effort = effort;
    }

    if (cfg.id === "openai") {
      // Modern OpenAI models require max_completion_tokens instead of max_tokens.
      if (maxTokens) payload.max_completion_tokens = maxTokens;
    } else if (cfg.id === "xai") {
      // Omit max_tokens on xAI normal chat so reasoning models never starve content.
      if (maxTokens && maxTokens >= 1024) {
        payload.max_completion_tokens = maxTokens;
      }
    } else if (maxTokens) {
      payload.max_tokens = maxTokens;
    }
  }

  return payload;
}

async function rawChatFetch({
  cfg,
  endpoint,
  key,
  model,
  messages,
  systemPrompt,
  stream,
  maxTokens,
  signal,
  timeoutMs = DEFAULT_CHAT_TIMEOUT_MS,
  stripOptional = false,
}) {
  const headers = buildHeaders(cfg, key);
  const payload = buildChatPayload({ cfg, model, messages, systemPrompt, stream, maxTokens, stripOptional });
  const tc = createTimeoutController(signal, timeoutMs);

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: tc.signal,
    });
    return { resp, tc };
  } catch (err) {
    const timedOut = tc.isTimedOut();
    tc.cleanup();
    if (timedOut) {
      throw new Error(`Превышено время ожидания ответа от ${cfg.label}. Проверьте интернет или VPN.`);
    }
    if (err?.name === "AbortError") throw err;
    throw new Error(formatNetworkError(cfg.id));
  }
}

function extractTextFromJsonResponse(data, cfg) {
  if (data?.error) {
    const msg = typeof data.error === "string" ? data.error : data.error?.message || "";
    throw new Error(msg ? `Ошибка ${cfg.label}: ${msg.slice(0, 140)}` : `Ошибка ${cfg.label}.`);
  }
  if (cfg.format === "anthropic") {
    return (data.content || [])
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
  }
  const choice = data.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part?.text || "")).join("");
  }
  return "";
}

function processSseLine(rawLine, cfg) {
  const line = rawLine.trim();
  if (!line || !line.startsWith("data:")) return { delta: "", done: false };
  const dataStr = line.slice(5).trim();
  if (!dataStr || dataStr === "[DONE]") return { delta: "", done: dataStr === "[DONE]" };

  let parsed;
  try {
    parsed = JSON.parse(dataStr);
  } catch (_) {
    return { delta: "", done: false };
  }

  if (parsed.error || parsed.type === "error") {
    const rawMsg =
      typeof parsed.error === "string"
        ? parsed.error
        : parsed.error?.message || parsed.message || "";
    throw new Error(
      rawMsg
        ? `Ошибка ${cfg.label}: ${rawMsg.slice(0, 140)}`
        : `Ошибка потока ответа ${cfg.label}.`
    );
  }

  let delta = "";
  if (cfg.format === "anthropic") {
    if (parsed.type === "content_block_delta" && parsed.delta?.type === "text_delta") {
      delta = parsed.delta.text || "";
    }
  } else {
    const c = parsed.choices?.[0]?.delta?.content;
    if (typeof c === "string") delta = c;
    else if (Array.isArray(c)) {
      delta = c.map((part) => (typeof part === "string" ? part : part?.text || "")).join("");
    }
  }
  return { delta, done: false };
}

async function executeChatAttempt({
  cfg,
  providerId,
  endpoint,
  key,
  model,
  customBaseUrl,
  messages,
  systemPrompt,
  stream,
  maxTokens,
  signal,
  timeoutMs,
  onToken,
  onModelFallback,
}) {
  let chosenModel = model;
  let { resp, tc } = await rawChatFetch({
    cfg,
    endpoint,
    key,
    model: chosenModel,
    messages,
    systemPrompt,
    stream,
    maxTokens,
    signal,
    timeoutMs,
  });

  try {
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");

      // Retry once without optional params (reasoning_effort / max_completion_tokens) if rejected
      if (isUnsupportedParamError(resp.status, errText)) {
        tc.cleanup();
        ({ resp, tc } = await rawChatFetch({
          cfg,
          endpoint,
          key,
          model: chosenModel,
          messages,
          systemPrompt,
          stream,
          maxTokens,
          signal,
          timeoutMs,
          stripOptional: true,
        }));
        if (!resp.ok) {
          const errTextRetry = await resp.text().catch(() => "");
          throw new Error(formatHttpError(resp.status, errTextRetry, cfg.id));
        }
      } else if (isModelUnavailableError(resp.status, errText)) {
        tc.cleanup();
        const remoteModels = await fetchAvailableModels({ providerId, apiKey: key, customBaseUrl, signal });
        const fallback = pickFallbackModel(providerId, chosenModel, remoteModels);
        if (!fallback) {
          throw new Error(formatHttpError(resp.status, errText, cfg.id));
        }
        chosenModel = fallback;
        onModelFallback?.(fallback);
        ({ resp, tc } = await rawChatFetch({
          cfg,
          endpoint,
          key,
          model: chosenModel,
          messages,
          systemPrompt,
          stream,
          maxTokens,
          signal,
          timeoutMs,
        }));
        if (!resp.ok) {
          const errText2 = await resp.text().catch(() => "");
          throw new Error(formatHttpError(resp.status, errText2, cfg.id));
        }
      } else {
        throw new Error(formatHttpError(resp.status, errText, cfg.id));
      }
    }

    const contentType = (resp.headers.get("content-type") || "").toLowerCase();

    if (!stream || !contentType.includes("text/event-stream") || !resp.body) {
      const data = await resp.json();
      const full = extractTextFromJsonResponse(data, cfg);
      if (onToken && full) onToken(full, full);
      return { text: full, model: chosenModel };
    }

    // Stream SSE chunks
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let fullText = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";

      for (const rawLine of lines) {
        const { delta } = processSseLine(rawLine, cfg);
        if (delta) {
          fullText += delta;
          if (onToken) onToken(delta, fullText);
        }
      }
    }

    // Flush trailing SSE buffer if final line had no trailing newline
    if (buffer.trim()) {
      for (const rawLine of buffer.split(/\r?\n/)) {
        const { delta } = processSseLine(rawLine, cfg);
        if (delta) {
          fullText += delta;
          if (onToken) onToken(delta, fullText);
        }
      }
    }

    return { text: fullText, model: chosenModel };
  } catch (err) {
    if (tc.isTimedOut()) {
      throw new Error(`Превышено время ожидания ответа от ${cfg.label}. Проверьте интернет или VPN.`);
    }
    throw err;
  } finally {
    tc.cleanup();
  }
}

/**
 * Call the selected LLM provider with streaming (SSE), JSON fallback,
 * empty-reply retry, timeout protection, and automatic model fallback.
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
  maxTokens = 2048,
  timeoutMs = DEFAULT_CHAT_TIMEOUT_MS,
}) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  const key = cleanApiKey(apiKey);
  if (!key) {
    throw new Error("Не указан API-ключ. Откройте настройки (⚙) и вставьте ключ.");
  }

  const initialModel = (model || cfg.defaultModel).trim();
  const endpoint = providerId === "custom" ? normalizeCustomEndpoint(customBaseUrl) : cfg.endpoint;
  if (!endpoint) {
    throw new Error("Укажите адрес API в настройках.");
  }

  let res = await executeChatAttempt({
    cfg,
    providerId,
    endpoint,
    key,
    model: initialModel,
    customBaseUrl,
    messages,
    systemPrompt,
    stream,
    maxTokens,
    signal,
    timeoutMs,
    onToken,
    onModelFallback,
  });

  // If streaming returned an empty reply (e.g. hidden reasoning or proxy quirk), retry once without streaming
  if (!res.text || !res.text.trim()) {
    if (stream) {
      res = await executeChatAttempt({
        cfg,
        providerId,
        endpoint,
        key,
        model: res.model || initialModel,
        customBaseUrl,
        messages,
        systemPrompt,
        stream: false,
        maxTokens,
        signal,
        timeoutMs,
        onToken,
        onModelFallback,
      });
    }
    if (!res.text || !res.text.trim()) {
      throw new Error("Модель вернула пустой ответ. Попробуйте ещё раз или выберите другую модель в настройках.");
    }
  }

  return res;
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
      maxTokens: 128,
      timeoutMs: DEFAULT_TEST_TIMEOUT_MS,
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


export function normalizeCustomSttEndpoint(baseUrl) {
  let u = (baseUrl || "").trim().replace(/\/+$/, "");
  if (!u) return "";
  if (u.endsWith("/chat/completions")) return u.replace(/\/chat\/completions$/, "/audio/transcriptions");
  if (u.endsWith("/v1")) return u + "/audio/transcriptions";
  return u + "/v1/audio/transcriptions";
}

export function providerSupportsStt(providerId, customBaseUrl = "") {
  if (providerId === "xai" || providerId === "openai") return true;
  if (providerId === "custom") return Boolean((customBaseUrl || "").trim());
  return false;
}

const STT_HALLUCINATION_PATTERNS = [
  /^продолжение следует$/i,
  /^субтитры\s+(сделал|создавал|подготовил|предоставлены|делал|добавил|написал)/i,
  /^редактор субтитров/i,
  /^корректор\s+[а-яёa-z]/i,
  /^спасибо за просмотр/i,
  /^благодарю за просмотр/i,
  /^спасибо за внимание$/i,
  /^подписывайтесь на (мой )?канал/i,
  /^ставьте лайк/i,
  /^не забудьте подписаться/i,
  /^amara\.org/i,
  /^subtitles by/i,
  /^thank(s| you) for watching/i,
  /^please subscribe/i,
  /^like and subscribe/i,
  /^(музыка|смех|аплодисменты|тишина|music|applause|laughter)$/i,
  /^[♪♫\s.,!?…-]+$/,
];

/**
 * Filter common Whisper / STT silence hallucinations so background silence
 * doesn't trigger phantom turns.
 */
export function isLikelySttHallucination(text) {
  const raw = (text || "").trim();
  if (!raw) return true;
  // Bracketed or parenthesized sound effects only, e.g. [музыка], (смех)
  if (/^[\[\(][^\]\)]{1,32}[\]\)]$/.test(raw)) return true;
  const normalized = raw
    .toLowerCase()
    .replace(/[«»"'„“.,!?…:;()\[\]—–-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized || normalized.length < 2) return true;
  return STT_HALLUCINATION_PATTERNS.some((re) => re.test(normalized));
}

function buildSttFormData(providerId, audioBlob, language, minimal = false) {
  const form = new FormData();
  if (providerId === "xai") {
    if (!minimal) {
      form.append("model", "grok-voice-transcribe-2.0");
      if (language) {
        form.append("language", language);
        form.append("format", "true");
      }
    }
    // Per official xAI STT REST docs (POST /v1/stt): file MUST be the last field,
    // and audio_format must NOT be set for container formats like WAV.
    form.append("file", audioBlob, "utterance.wav");
  } else {
    form.append("model", "whisper-1");
    if (!minimal) {
      if (language) form.append("language", language);
      form.append("response_format", "json");
    }
    form.append("file", audioBlob, "utterance.wav");
  }
  return form;
}

/**
 * Transcribe recorded WAV audio via provider Speech-to-Text REST endpoint (CORS-verified):
 *  - xAI (Grok): POST https://api.x.ai/v1/stt (model=grok-voice-transcribe-2.0, format+language, file LAST per xAI docs)
 *  - OpenAI:     POST https://api.openai.com/v1/audio/transcriptions (model=whisper-1)
 *  - Custom:     POST <baseUrl>/audio/transcriptions (OpenAI-compatible)
 *
 * Retries once with a minimal multipart form if the server rejects with 400 or 422.
 */
export async function transcribeAudio({
  providerId,
  apiKey,
  customBaseUrl = "",
  audioBlob,
  language = "ru",
  signal,
  timeoutMs = 20000,
}) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  const key = cleanApiKey(apiKey);
  if (!key) {
    throw new Error("Не указан API-ключ для распознавания речи.");
  }
  if (!audioBlob || audioBlob.size < 100) {
    return { text: "" };
  }

  let endpoint = "";
  if (providerId === "xai") {
    endpoint = cfg.sttEndpoint || "https://api.x.ai/v1/stt";
  } else if (providerId === "openai" || providerId === "custom") {
    endpoint = providerId === "openai"
      ? (cfg.sttEndpoint || "https://api.openai.com/v1/audio/transcriptions")
      : normalizeCustomSttEndpoint(customBaseUrl);
    if (!endpoint) {
      throw new Error("Не указан адрес API для распознавания речи.");
    }
  } else {
    throw new Error(`Провайдер ${cfg.label} не поддерживает прямой STT.`);
  }

  const tc = createTimeoutController(signal, timeoutMs);
  try {
    const attemptFetch = async (minimal) => {
      const form = buildSttFormData(providerId, audioBlob, language, minimal);
      try {
        return await fetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
          },
          body: form,
          signal: tc.signal,
        });
      } catch (err) {
        if (tc.isTimedOut()) {
          throw new Error(`Превышено время ожидания распознавания речи (${cfg.label}).`);
        }
        if (err?.name === "AbortError") throw err;
        throw new Error(formatNetworkError(providerId));
      }
    };

    let resp = await attemptFetch(false);
    if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
      // Retry once with minimal multipart form (just file for xAI, model+file for OpenAI/custom)
      resp = await attemptFetch(true);
    }

    if (!resp.ok) {
      const bodyText = await resp.text().catch(() => "");
      const e = new Error(formatHttpError(resp.status, bodyText, providerId));
      e.status = resp.status;
      throw e;
    }

    const data = await resp.json().catch(() => ({}));
    const text = (data?.text || data?.transcript || "").trim();
    return { text, endpoint };
  } finally {
    tc.cleanup();
  }
}
