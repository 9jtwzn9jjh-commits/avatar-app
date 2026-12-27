/**
 * Multi-provider LLM client for direct browser calls (Grok xAI, OpenAI, Anthropic, Custom).
 * Keys are stored ONLY in browser localStorage and sent ONLY to the chosen provider.
 */

export const STORAGE_KEY = "avatar_app_settings_v1";

export const PROVIDERS = {
  xai: {
    id: "xai",
    label: "Grok (xAI)",
    endpoint: "https://api.x.ai/v1/chat/completions",
    defaultModel: "grok-4.7",
    format: "openai",
    corsSupported: true,
    corsNote: "Прямые запросы из браузера поддерживаются (CORS: Access-Control-Allow-Origin: *).",
    keyPlaceholder: "xai-...",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    endpoint: "https://api.openai.com/v1/chat/completions",
    defaultModel: "gpt-5.6-luna",
    format: "openai",
    corsSupported: true,
    corsNote: "Прямые запросы из браузера поддерживаются (CORS проверен). Модель по умолчанию — экономичная gpt-5.6-luna.",
    keyPlaceholder: "sk-...",
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic (Claude)",
    endpoint: "https://api.anthropic.com/v1/messages",
    defaultModel: "claude-haiku-5-5",
    format: "anthropic",
    corsSupported: true,
    corsNote: "Прямые запросы из браузера поддерживаются (с заголовком anthropic-dangerous-direct-browser-access: true). Модель по умолчанию — быстрая и недорогая claude-haiku-5-5.",
    keyPlaceholder: "sk-ant-...",
  },
  custom: {
    id: "custom",
    label: "Свой OpenAI-совместимый API",
    endpoint: "",
    defaultModel: "gpt-5.6-luna",
    format: "openai",
    corsSupported: true,
    corsNote: "Укажите базовый URL (например, https://openrouter.ai/api/v1). Сервер должен разрешать CORS-запросы из браузера.",
    keyPlaceholder: "API-ключ",
  },
};

export function getDefaultSettings() {
  return {
    provider: "xai",
    apiKeys: { xai: "", openai: "", anthropic: "", custom: "" },
    models: {
      xai: PROVIDERS.xai.defaultModel,
      openai: PROVIDERS.openai.defaultModel,
      anthropic: PROVIDERS.anthropic.defaultModel,
      custom: PROVIDERS.custom.defaultModel,
    },
    customBaseUrl: "",
    voiceURI: "",
    muted: false,
  };
}

export function loadSettings() {
  const defaults = getDefaultSettings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      ...defaults,
      ...parsed,
      apiKeys: { ...defaults.apiKeys, ...(parsed.apiKeys || {}) },
      models: { ...defaults.models, ...(parsed.models || {}) },
    };
  } catch (_) {
    return defaults;
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch (_) {
    // ignore storage quota errors
  }
}

function normalizeCustomEndpoint(baseUrl) {
  const trimmed = (baseUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

function formatHttpError(status, bodyText, providerLabel) {
  const lower = (bodyText || "").toLowerCase();
  if (status === 401 || status === 403 || lower.includes("invalid_api_key") || lower.includes("authentication")) {
    return `Неверный API-ключ для ${providerLabel} или нет доступа. Проверьте ключ в настройках.`;
  }
  if (
    status === 402 ||
    lower.includes("insufficient_quota") ||
    lower.includes("credit") ||
    lower.includes("balance") ||
    lower.includes("billing")
  ) {
    return `Недостаточно средств на балансе ${providerLabel}. Пополните счёт у провайдера.`;
  }
  if (status === 429) {
    return `Превышен лимит запросов или квота ${providerLabel} (429). Попробуйте позже или проверьте баланс.`;
  }
  if (status === 404 || lower.includes("model_not_found") || lower.includes("not_found_error")) {
    return `Модель или адрес API не найдены у ${providerLabel} (404). Проверьте название модели в настройках.`;
  }
  if (status >= 500) {
    return `Сервер ${providerLabel} временно недоступен (${status}). Попробуйте повторить через пару секунд.`;
  }
  return `Ошибка ${providerLabel} (код ${status}). Проверьте настройки и повторите попытку.`;
}

/**
 * Call the selected LLM provider with streaming (SSE) and automatic JSON fallback.
 */
export async function sendChatCompletion({
  providerId,
  apiKey,
  model,
  customBaseUrl,
  messages,
  systemPrompt,
  onToken,
  signal,
}) {
  const cfg = PROVIDERS[providerId] || PROVIDERS.xai;
  const key = (apiKey || "").trim();
  if (!key) {
    throw new Error("Не указан API-ключ. Откройте настройки и вставьте ключ.");
  }

  const chosenModel = (model || cfg.defaultModel).trim();
  const endpoint = providerId === "custom" ? normalizeCustomEndpoint(customBaseUrl) : cfg.endpoint;
  if (!endpoint) {
    throw new Error("Укажите базовый URL для своего API в настройках.");
  }

  let headers;
  let payload;

  if (cfg.format === "anthropic") {
    headers = {
      "Content-Type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    };
    payload = {
      model: chosenModel,
      max_tokens: 512,
      system: systemPrompt,
      stream: true,
      messages: messages.map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: m.content,
      })),
    };
  } else {
    headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    };
    payload = {
      model: chosenModel,
      stream: true,
      messages: [
        { role: "system", content: systemPrompt },
        ...messages.map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: m.content,
        })),
      ],
    };
  }

  let resp;
  try {
    resp = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new Error(
      `Сетевая ошибка при обращении к ${cfg.label}. Проверьте интернет, VPN или поддержку CORS.`
    );
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(formatHttpError(resp.status, errText, cfg.label));
  }

  const contentType = (resp.headers.get("content-type") || "").toLowerCase();

  // Non-streaming JSON fallback (also supports simple mocks or proxies)
  if (!contentType.includes("text/event-stream") || !resp.body) {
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
    return full;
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

  return fullText;
}
