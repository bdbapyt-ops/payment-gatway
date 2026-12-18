import { describe, expect, it } from "vitest";
import {
  CreatePaymentSchema,
  isSafePublicRedirectUrl,
} from "../src/domain/platform.js";
import {
  createWebhookSignature,
  hashApiSecret,
  signDeviceRequest,
  verifyApiSecret,
  verifyDeviceRequestSignature,
} from "../src/security/credentials.js";
import { decryptSecret, encryptSecret } from "../src/security/secret-vault.js";

describe("platform security primitives", () => {
  it("hashes merchant API secrets and rejects incorrect secrets", () => {
    const secret = "sk_live_test-only-high-entropy-secret";
    const hash = hashApiSecret(secret);

    expect(verifyApiSecret(secret, hash)).toBe(true);
    expect(verifyApiSecret(`${secret}-wrong`, hash)).toBe(false);
  });

  it("authenticates exact device request bytes", () => {
    const token = "device_test-only-token";
    const timestamp = "1797612000";
    const body = Buffer.from('{"eventType":"SEND_MONEY","trxId":"test"}');
    const signature = signDeviceRequest(token, timestamp, body);

    expect(
      verifyDeviceRequestSignature(token, timestamp, body, signature),
    ).toBe(true);
    expect(
      verifyDeviceRequestSignature(
        token,
        timestamp,
        Buffer.from(`${body.toString()} `),
        signature,
      ),
    ).toBe(false);
  });

  it("encrypts webhook secrets at rest and rejects a wrong master key", () => {
    const secret = "whsec_test-only-secret";
    const masterKey = "test-only-master-key-with-at-least-32-characters";
    const encrypted = encryptSecret(secret, masterKey);

    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted, masterKey)).toBe(secret);
    expect(() => decryptSecret(encrypted, `${masterKey}-wrong`)).toThrow();
  });

  it("creates timestamped webhook signatures", () => {
    expect(
      createWebhookSignature("secret", 100, '{"status":"SMS_MATCHED"}'),
    ).not.toBe(
      createWebhookSignature("secret", 101, '{"status":"SMS_MATCHED"}'),
    );
  });

  it("rejects unsafe callback destinations", () => {
    expect(isSafePublicRedirectUrl("https://merchant.example/success")).toBe(
      false,
    );
    expect(isSafePublicRedirectUrl("https://127.0.0.1/success")).toBe(false);
    expect(isSafePublicRedirectUrl("http://merchant.test/success")).toBe(false);
    expect(
      isSafePublicRedirectUrl("http://localhost:5173/checkout", true),
    ).toBe(true);
  });

  it("requires BDT minor-unit integers and HTTPS callback URLs", () => {
    const valid = CreatePaymentSchema.safeParse({
      amount: 50_000,
      currency: "BDT",
      order_id: "ORDER-TEST-1",
      success_url: "https://merchant.example/success",
      cancel_url: "https://merchant.example/cancel",
    });
    const fractional = CreatePaymentSchema.safeParse({
      amount: 500.5,
      currency: "BDT",
      order_id: "ORDER-TEST-2",
      success_url: "https://merchant.example/success",
      cancel_url: "https://merchant.example/cancel",
    });
    const nonHttps = CreatePaymentSchema.safeParse({
      amount: 50_000,
      currency: "BDT",
      order_id: "ORDER-TEST-3",
      success_url: "http://merchant.example/success",
      cancel_url: "https://merchant.example/cancel",
    });

    expect(valid.success).toBe(true);
    expect(fractional.success).toBe(false);
    expect(nonHttps.success).toBe(false);
  });
});
