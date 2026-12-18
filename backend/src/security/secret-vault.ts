import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

export function encryptSecret(secret: string, masterKey: string): string {
  if (masterKey.trim().length < 32) {
    throw new Error(
      "WEBHOOK_SIGNING_SECRET must contain at least 32 characters",
    );
  }
  const key = createHash("sha256").update(masterKey, "utf8").digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  return [
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptSecret(encrypted: string, masterKey: string): string {
  if (masterKey.trim().length < 32) {
    throw new Error(
      "WEBHOOK_SIGNING_SECRET must contain at least 32 characters",
    );
  }
  const [encodedIv, encodedTag, encodedCiphertext] = encrypted.split(".");
  if (!encodedIv || !encodedTag || !encodedCiphertext) {
    throw new Error("Encrypted secret has an invalid format");
  }
  const key = createHash("sha256").update(masterKey, "utf8").digest();
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(encodedIv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encodedCiphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}
