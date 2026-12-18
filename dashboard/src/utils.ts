export function getStatus(value: unknown): string {
  if (typeof value === "string") return value.toUpperCase();
  if (typeof value === "object" && value !== null) {
    const status = (value as Record<string, unknown>).status;
    return typeof status === "string" ? status.toUpperCase() : "";
  }
  return "";
}

export function poishaToBdt(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  const amount = Number(value);
  return Number.isFinite(amount) ? (amount / 100).toFixed(2) : "—";
}

export function safeSuccessUrl(value: unknown, origin: string): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value, origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.href;
  } catch {
    return null;
  }
}
