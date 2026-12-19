import { describe, expect, it } from "vitest";
import request from "supertest";
import { vi } from "vitest";
import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import { app, createApp } from "../src/app.js";

describe("backend HTTP handling", () => {
  it("returns process health without requiring external services", async () => {
    const response = await request(app).get("/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });

  it("returns a bad request response for malformed JSON", async () => {
    const response = await request(app)
      .post("/api/v1/mobile/pair")
      .set("Content-Type", "application/json")
      .send('{"pairingCode":');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_json" });
  });

  it("returns a payload-too-large response for oversized JSON", async () => {
    const response = await request(app)
      .post("/api/v1/mobile/pair")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ value: "x".repeat(64 * 1024) }));

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: "request_body_too_large" });
  });

  it("logs the route and safe Firestore error detail for code 9", async () => {
    const firestoreError = Object.assign(
      new Error(
        "FAILED_PRECONDITION: synthetic missing index, Bearer test-secret",
      ),
      { code: 9 },
    );
    const smsQuery = {
      where: () => smsQuery,
      orderBy: () => smsQuery,
      get: async () => {
        throw firestoreError;
      },
    };
    const firestore = {
      collection(name: string) {
        if (name === "merchants") {
          return {
            doc: () => ({
              get: async () => ({
                exists: true,
                get: () => "ACTIVE",
              }),
            }),
          };
        }
        if (name === "payment_requests") {
          return { where: () => ({ get: async () => ({ docs: [] }) }) };
        }
        if (name === "sms_transactions") {
          return { where: () => smsQuery };
        }
        throw new Error(`Unexpected collection: ${name}`);
      },
    };
    const auth = { verifyIdToken: async () => ({ uid: "merchant-1" }) };
    const diagnosticApp = createApp(
      {
        firestore: firestore as unknown as Firestore,
        auth: auth as unknown as Auth,
      },
      { NODE_ENV: "test" },
    );
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const response = await request(diagnosticApp)
        .get("/api/v1/dashboard/overview")
        .set("Authorization", "Bearer test-token");

      expect(response.status).toBe(500);
      expect(errorLog).toHaveBeenCalledWith(
        "Unhandled backend request error",
        "GET /api/v1/dashboard/overview",
        "Error code=FAILED_PRECONDITION(9)",
        "FAILED_PRECONDITION: synthetic missing index, Bearer [REDACTED]",
      );
    } finally {
      errorLog.mockRestore();
    }
  });
});
