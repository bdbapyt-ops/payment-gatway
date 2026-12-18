import express from "express";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { createPlatformRouter } from "../src/routes/platform.js";

const app = express().use(express.json(), createPlatformRouter({}));

describe("platform routes without configured services", () => {
  it("does not accept website payment requests without Firebase", async () => {
    const response = await request(app).post("/api/v1/payment/create").send({
      amount: 50_000,
      currency: "BDT",
      order_id: "ORDER-TEST-1",
      success_url: "https://merchant.example/success",
      cancel_url: "https://merchant.example/cancel",
    });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "service_not_configured" });
  });

  it("does not expose pairing without configured services", async () => {
    const response = await request(app).post("/api/v1/mobile/pair").send({
      pairingCode: "synthetic-pairing-code",
      deviceName: "test-device",
    });

    expect(response.status).toBe(503);
    expect(response.body.error).toBe("service_not_configured");
  });
});
