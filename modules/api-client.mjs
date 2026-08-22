const apiStorageKey = "englishCoachApiBaseUrl";

function normalizeBaseUrl(value) {
  const trimmed = String(value || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    if (!["http:", "https:"].includes(url.protocol)) return "";
    return url.href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function getApiBaseUrl() {
  const metaValue = document.querySelector('meta[name="english-coach-api"]')?.content;
  return normalizeBaseUrl(localStorage.getItem(apiStorageKey) || metaValue || "");
}

export function setApiBaseUrl(value) {
  const normalized = normalizeBaseUrl(value);
  if (value && !normalized) throw new Error("请输入以 http:// 或 https:// 开头的有效地址");
  if (normalized) localStorage.setItem(apiStorageKey, normalized);
  else localStorage.removeItem(apiStorageKey);
  return normalized;
}

export function apiUrl(path) {
  return `${getApiBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}

export async function apiFetch(path, options = {}, timeoutMs = 25_000) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(apiUrl(path), {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(options.headers || {}),
      },
    });
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("服务响应超时，请稍后重试");
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}
