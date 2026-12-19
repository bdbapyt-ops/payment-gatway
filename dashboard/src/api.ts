import { getAuth } from "firebase/auth";

const baseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, "");
export const API_BASE_URL = baseUrl ?? "";

export type JsonObject = Record<string, unknown>;

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: unknown; authenticated?: boolean } = {},
): Promise<T> {
  if (!baseUrl) throw new Error("VITE_API_BASE_URL is not configured.");
  const headers = new Headers({ Accept: "application/json" });
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(options.body);
  }
  if (options.authenticated !== false) {
    const user = getAuth().currentUser;
    if (!user) throw new Error("Sign in to continue.");
    headers.set("Authorization", `Bearer ${await user.getIdToken()}`);
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers,
    body,
  });
  const text = await response.text();
  let result: unknown = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      result = text;
    }
  }
  if (!response.ok) {
    const detail =
      typeof result === "object" && result !== null && "message" in result
        ? String((result as JsonObject).message)
        : typeof result === "string" && result
          ? result
          : `Request failed (${response.status}).`;
    throw new ApiError(detail, response.status);
  }
  return result as T;
}

const dashboard = "/api/v1/dashboard";
const json = (method: string, body?: unknown) => ({ method, body });

export const api = {
  bootstrap: () => apiRequest(`${dashboard}/bootstrap`, json("POST", {})),
  overview: () => apiRequest<unknown>(`${dashboard}/overview`),
  transactions: () => apiRequest<unknown>(`${dashboard}/transactions`),
  keys: () => apiRequest<unknown>(`${dashboard}/api-keys`),
  createKey: (body: JsonObject) => apiRequest<unknown>(`${dashboard}/api-keys`, json("POST", body)),
  revokeKey: (id: string) =>
    apiRequest<unknown>(`${dashboard}/api-keys/${encodeURIComponent(id)}/revoke`, json("POST", {})),
  regenerateKey: (id: string) =>
    apiRequest<unknown>(`${dashboard}/api-keys/${encodeURIComponent(id)}/regenerate`, json("POST", {})),
  apiRequests: () => apiRequest<unknown>(`${dashboard}/api-requests`),
  smsTemplates: () => apiRequest<unknown>(`${dashboard}/sms-templates`),
  updateSmsTemplate: (id: string, active: boolean) =>
    apiRequest<unknown>(
      `${dashboard}/sms-templates/${encodeURIComponent(id)}`,
      json("PUT", { active }),
    ),
  pairingCodes: () => apiRequest<unknown>(`${dashboard}/devices/pairing-codes`),
  createPairingCode: (body: JsonObject = {}) =>
    apiRequest<unknown>(`${dashboard}/devices/pairing-codes`, json("POST", body)),
  devices: () => apiRequest<unknown>(`${dashboard}/devices`),
  revokeDevice: (id: string) =>
    apiRequest<unknown>(`${dashboard}/devices/${encodeURIComponent(id)}/revoke`, json("POST", {})),
  deleteRevokedDevice: (id: string) =>
    apiRequest<unknown>(`${dashboard}/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),
  receiverAccounts: () => apiRequest<unknown>(`${dashboard}/receiver-accounts`),
  createReceiverAccount: (body: JsonObject) =>
    apiRequest<unknown>(`${dashboard}/receiver-accounts`, json("POST", body)),
  updateReceiverAccount: (id: string, body: JsonObject) =>
    apiRequest<unknown>(`${dashboard}/receiver-accounts/${encodeURIComponent(id)}`, json("PATCH", body)),
  deleteReceiverAccount: (id: string) =>
    apiRequest<unknown>(`${dashboard}/receiver-accounts/${encodeURIComponent(id)}`, { method: "DELETE" }),
  receiverAccount: (id: string) =>
    apiRequest<unknown>(`${dashboard}/receiver-accounts/${encodeURIComponent(id)}`),
  webhook: () => apiRequest<unknown>(`${dashboard}/webhook`),
  webhookDeliveries: () => apiRequest<unknown>(`${dashboard}/webhook-deliveries`),
  saveWebhook: (body: unknown) => apiRequest<unknown>(`${dashboard}/webhook`, json("PUT", body)),
  account: () => apiRequest<unknown>(`${dashboard}/account`),
  updateAccount: (body: JsonObject) => apiRequest<unknown>(`${dashboard}/account`, json("PATCH", body)),
  checkout: (id: string) =>
    apiRequest<unknown>(`/api/v1/checkout/${encodeURIComponent(id)}`, { authenticated: false }),
  submitCheckout: (id: string, provider: string, trxId: string) =>
    apiRequest<unknown>(`/api/v1/checkout/${encodeURIComponent(id)}/submit`, {
      method: "POST",
      body: { provider, trxId },
      authenticated: false,
    }),
  checkoutStatus: (id: string) =>
    apiRequest<unknown>(`/api/v1/checkout/${encodeURIComponent(id)}/status`, { authenticated: false }),
};

export function asObject(value: unknown): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const object = value as JsonObject;
  return typeof object.data === "object" && object.data !== null && !Array.isArray(object.data)
    ? (object.data as JsonObject)
    : object;
}

export function asRows(value: unknown, ...keys: string[]): JsonObject[] {
  const root = asObject(value);
  const candidate = Array.isArray(value)
    ? value
    : keys.map((key) => root[key]).find(Array.isArray) ??
      (Array.isArray(root.data) ? root.data : []);
  return (candidate as unknown[]).map(asObject);
}

export function asItems(value: unknown, ...keys: string[]): unknown[] {
  const root = asObject(value);
  const candidate = Array.isArray(value)
    ? value
    : keys.map((key) => root[key]).find(Array.isArray) ??
      (Array.isArray(root.data) ? root.data : []);
  return candidate as unknown[];
}

export function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}
