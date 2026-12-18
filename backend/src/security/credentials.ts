import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export function createApiCredentials(): {
  readonly publicKey: string;
  readonly secret: string;
} {
  return {
    publicKey: `pk_live_${randomBytes(16).toString("hex")}`,
    secret: `sk_live_${randomBytes(32).toString("hex")}`,
  };
}

export function hashApiSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

export function verifyApiSecret(secret: string, storedHash: string): boolean {
  const supplied = Buffer.from(hashApiSecret(secret), "hex");
  const expected = Buffer.from(storedHash, "hex");
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

export function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function createOpaqueToken(prefix: string): string {
  return `${prefix}_${randomBytes(32).toString("base64url")}`;
}

export function signDeviceRequest(
  token: string,
  timestamp: string,
  rawBody: Buffer,
): string {
  return createHmac("sha256", token)
    .update(timestamp, "utf8")
    .update(".", "utf8")
    .update(rawBody)
    .digest("hex");
}

export function verifyDeviceRequestSignature(
  token: string,
  timestamp: string,
  rawBody: Buffer,
  signature: string,
): boolean {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const supplied = Buffer.from(signature, "hex");
  const expected = Buffer.from(
    signDeviceRequest(token, timestamp, rawBody),
    "hex",
  );
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

export function createWebhookSignature(
  secret: string,
  timestamp: number,
  body: string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${body}`, "utf8")
    .digest("hex");
}
