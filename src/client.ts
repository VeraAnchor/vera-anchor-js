import { buildBearerAuthHeader, type HfLocalAuth } from "./auth.js";

export type HfLocalClientConfig = Readonly<{
  baseUrl: string;
  auth: HfLocalAuth;
  defaultHeaders?: Readonly<Record<string, string>>;
  /** Per-request timeout in milliseconds. Default DEFAULT_REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
  /**
   * Permit plain http to any host. Default false: http is allowed only to loopback
   * (localhost, ::1, 127.0.0.0/8); anything else must be https.
   */
  allowInsecureHttp?: boolean;
}>;

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export class HfLocalClientError extends Error {
  statusCode: number;
  code: string;
  detail?: unknown;

  constructor(
    message: string,
    opts?: { statusCode?: number; code?: string; detail?: unknown }
  ) {
    super(message);
    this.name = "HfLocalClientError";
    this.statusCode = opts?.statusCode ?? 500;
    this.code = opts?.code ?? "HF_LOCAL_CLIENT_ERROR";
    this.detail = opts?.detail;
  }
}

function resolveAllowInsecureHttp(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== "boolean") throw new Error("postJson_invalid_allow_insecure_http");
  return value;
}

function normalizeBaseUrl(baseUrl: unknown, allowInsecureHttp = false): string {
  const s = String(baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!s) throw new Error("normalizeBaseUrl_missing_base_url");
  if (!/^https?:\/\//i.test(s)) {
    throw new Error("normalizeBaseUrl_invalid_base_url");
  }
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error("normalizeBaseUrl_invalid_base_url");
  }
  // The bearer key must not travel in clear text: plain http only to a loopback host.
  if (url.protocol !== "https:" && !allowInsecureHttp && !isLoopbackHost(url.hostname)) {
    throw new Error("normalizeBaseUrl_insecure_base_url");
  }
  return s;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

// With redirect: "error", fetch (undici) rejects with TypeError("fetch failed") whose cause
// says "unexpected redirect"; browsers reject with a TypeError naming the redirect.
function isRedirectError(e: unknown): boolean {
  const err = e as { name?: string; message?: string; cause?: { message?: string } } | null;
  if (err?.name !== "TypeError") return false;
  return /redirect/i.test(String(err.cause?.message ?? "")) || /redirect/i.test(String(err.message ?? ""));
}

function resolveTimeoutMs(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_REQUEST_TIMEOUT_MS;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error("postJson_invalid_timeout_ms");
  }
  return value;
}

export function buildJsonHeaders(config: HfLocalClientConfig): Record<string, string> {
  return {
    "content-type": "application/json",
    "authorization": buildBearerAuthHeader(config.auth),
    ...(config.defaultHeaders ? { ...config.defaultHeaders } : {}),
  };
}

export async function postJson<TResponse>(
  config: HfLocalClientConfig,
  path: string,
  body: unknown,
  opts?: { idempotencyKey?: string }
): Promise<TResponse> {
  const baseUrl = normalizeBaseUrl(config.baseUrl, resolveAllowInsecureHttp(config.allowInsecureHttp));
  const route = String(path ?? "").trim();
  if (!route.startsWith("/")) {
    throw new Error("postJson_invalid_path");
  }

  const headers: Record<string, string> = {
    ...buildJsonHeaders(config),
  };

  if (opts?.idempotencyKey) {
    headers["idempotency-key"] = String(opts.idempotencyKey).trim();
  }

  const timeoutMs = resolveTimeoutMs(config.timeoutMs);
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
      // Never follow redirects: the bearer key and body must reach only the configured host.
      redirect: "error",
    });
    text = await res.text();
  } catch (e) {
    if ((e as { name?: string } | null)?.name === "TimeoutError") {
      throw new HfLocalClientError("hf_request_timeout", { statusCode: 504, code: "HF_REQUEST_TIMEOUT" });
    }
    if (isRedirectError(e)) {
      throw new HfLocalClientError("hf_redirect_rejected", { statusCode: 502, code: "HF_REDIRECT_REJECTED" });
    }
    throw e;
  }
  // 3xx statuses fetch does not treat as redirects (300, 304) are rejected the same way (Python parity).
  if (res.status >= 300 && res.status < 400) {
    throw new HfLocalClientError("hf_redirect_rejected", { statusCode: 502, code: "HF_REDIRECT_REJECTED" });
  }
  let parsed: any = null;

  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new HfLocalClientError("hf_response_not_json", {
        statusCode: res.status,
        code: "HF_RESPONSE_NOT_JSON",
        detail: { body: text.slice(0, 1000) },
      });
    }
  }

  if (!res.ok || parsed?.ok === false) {
    throw new HfLocalClientError(
      parsed?.message || `hf_request_failed_${res.status}`,
      {
        statusCode: res.status,
        code: parsed?.error || "HF_REQUEST_FAILED",
        detail: parsed?.detail ?? parsed ?? null,
      }
    );
  }

  return (parsed?.result ?? parsed) as TResponse;
}