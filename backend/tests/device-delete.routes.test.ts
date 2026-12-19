import express from "express";
import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { createPlatformRouter } from "../src/routes/platform.js";

function createDeviceDeleteTest(status: string, owner = "merchant-1") {
  const state = {
    deleted: false,
    auditEntries: [] as Array<Record<string, unknown>>,
  };
  const firestoreStub = {
    collection(name: string) {
      if (name === "merchants") {
        return {
          doc: () => ({
            get: async () => ({ exists: true, get: () => "ACTIVE" }),
          }),
        };
      }
      if (name === "merchant_devices") {
        return {
          doc: (id: string) => ({
            id,
            get: async () => ({
              exists: true,
              get: (field: string) => {
                if (field === "merchantId") return owner;
                if (field === "status") return status;
                return undefined;
              },
            }),
            delete: async () => {
              state.deleted = true;
            },
          }),
        };
      }
      if (name === "audit_logs") {
        return {
          add: async (entry: Record<string, unknown>) => {
            state.auditEntries.push(entry);
          },
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };
  const authStub = {
    verifyIdToken: async () => ({ uid: "merchant-1" }),
  };
  const app = express().use(
    createPlatformRouter({
      firestore: firestoreStub as unknown as Firestore,
      firebaseAuth: authStub as unknown as Auth,
    }),
  );
  return { app, state };
}

describe("DELETE /api/v1/dashboard/devices/:id", () => {
  it("deletes only a revoked device owned by the authenticated merchant", async () => {
    const { app, state } = createDeviceDeleteTest("REVOKED");
    const response = await request(app)
      .delete("/api/v1/dashboard/devices/device-1")
      .set("Authorization", "Bearer test-firebase-token");

    expect(response.status).toBe(204);
    expect(state.deleted).toBe(true);
    expect(state.auditEntries).toHaveLength(1);
    expect(state.auditEntries[0]).toMatchObject({
      merchantId: "merchant-1",
      action: "DEVICE_DELETED",
      targetId: "device-1",
    });
  });

  it("refuses to delete an active device", async () => {
    const { app, state } = createDeviceDeleteTest("ACTIVE");
    const response = await request(app)
      .delete("/api/v1/dashboard/devices/device-1")
      .set("Authorization", "Bearer test-firebase-token");

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "device_must_be_revoked" });
    expect(state.deleted).toBe(false);
  });

  it("does not allow deleting another merchant's device", async () => {
    const { app, state } = createDeviceDeleteTest(
      "REVOKED",
      "another-merchant",
    );
    const response = await request(app)
      .delete("/api/v1/dashboard/devices/device-1")
      .set("Authorization", "Bearer test-firebase-token");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "device_not_found" });
    expect(state.deleted).toBe(false);
  });
});
