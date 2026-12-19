import { describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";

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
});
