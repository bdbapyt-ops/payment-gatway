import express from "express";
import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { createPlatformRouter } from "../src/routes/platform.js";

type StoredTemplate = {
  id: string;
  data: Record<string, unknown>;
};

function createSmsTemplateTestApp() {
  const state = {
    templates: [] as StoredTemplate[],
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
      if (name === "merchant_sms_templates") {
        const makeQuery = (filters: Array<[string, unknown]> = []) => ({
          where(field: string, _operator: string, value: unknown) {
            return makeQuery([...filters, [field, value]]);
          },
          get: async () => {
            const matching = state.templates.filter((template) =>
              filters.every(([field, value]) => template.data[field] === value),
            );
            return {
              empty: matching.length === 0,
              docs: matching.map((template) => ({
                id: template.id,
                ref: { id: template.id },
                get: (field: string) => template.data[field],
              })),
            };
          },
        });
        return {
          where: (field: string, operator: string, value: unknown) =>
            makeQuery().where(field, operator, value),
          doc: (id: string) => ({ id }),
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
    batch() {
      const writes: Array<{
        ref: { id: string };
        data: Record<string, unknown>;
        merge: boolean;
      }> = [];
      return {
        set(
          ref: { id: string },
          data: Record<string, unknown>,
          options?: { merge: boolean },
        ) {
          writes.push({ ref, data, merge: options?.merge === true });
          return this;
        },
        async commit() {
          for (const write of writes) {
            const existing = state.templates.find(
              (template) => template.id === write.ref.id,
            );
            if (existing && write.merge)
              Object.assign(existing.data, write.data);
            else if (existing) existing.data = { ...write.data };
            else
              state.templates.push({
                id: write.ref.id,
                data: { ...write.data },
              });
          }
        },
      };
    },
  };
  const authStub = {
    verifyIdToken: async () => ({ uid: "merchant-1" }),
  };
  const app = express().use(
    express.json(),
    createPlatformRouter({
      firestore: firestoreStub as unknown as Firestore,
      firebaseAuth: authStub as unknown as Auth,
    }),
  );
  return { app, state };
}

describe("dashboard SMS template approval routes", () => {
  it("lists only the fixed reviewed templates with merchant-specific status", async () => {
    const { app, state } = createSmsTemplateTestApp();
    state.templates.push({
      id: "approved-bkash",
      data: {
        merchantId: "merchant-1",
        provider: "BKASH",
        senderId: "bKash",
        parserVersion: "bkash-money-received-v1",
        active: true,
      },
    });

    const response = await request(app)
      .get("/api/v1/dashboard/sms-templates")
      .set("Authorization", "Bearer test-firebase-token");

    expect(response.status).toBe(200);
    expect(response.body.templates).toEqual([
      expect.objectContaining({
        id: "bkash-money-received-v1",
        provider: "BKASH",
        senderId: "bKash",
        active: true,
      }),
      expect.objectContaining({
        id: "nagad-money-received-v1",
        provider: "NAGAD",
        senderId: "NAGAD",
        active: false,
      }),
    ]);
  });

  it("enables a reviewed template and records the merchant-scoped approval", async () => {
    const { app, state } = createSmsTemplateTestApp();
    const response = await request(app)
      .put("/api/v1/dashboard/sms-templates/bkash-money-received-v1")
      .set("Authorization", "Bearer test-firebase-token")
      .send({ active: true });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      templateId: "bkash-money-received-v1",
      active: true,
    });
    expect(state.templates).toHaveLength(1);
    expect(state.templates[0]?.data).toMatchObject({
      merchantId: "merchant-1",
      provider: "BKASH",
      senderId: "bKash",
      parserVersion: "bkash-money-received-v1",
      active: true,
    });
    expect(state.auditEntries[0]).toMatchObject({
      merchantId: "merchant-1",
      action: "SMS_TEMPLATE_ACTIVATED",
      targetId: "bkash-money-received-v1",
    });
  });

  it("rejects arbitrary template IDs and malformed update payloads", async () => {
    const { app } = createSmsTemplateTestApp();
    const unsupported = await request(app)
      .put("/api/v1/dashboard/sms-templates/unknown-template")
      .set("Authorization", "Bearer test-firebase-token")
      .send({ active: true });
    const invalidBody = await request(app)
      .put("/api/v1/dashboard/sms-templates/bkash-money-received-v1")
      .set("Authorization", "Bearer test-firebase-token")
      .send({ active: "true" });

    expect(unsupported.status).toBe(404);
    expect(invalidBody.status).toBe(400);
  });
});
