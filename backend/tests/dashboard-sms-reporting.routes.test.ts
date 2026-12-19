import express from "express";
import type { Auth } from "firebase-admin/auth";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createPlatformRouter } from "../src/routes/platform.js";

type TestDocument = { id: string; data: Record<string, unknown> };
type QueryFilter = { field: string; value: unknown };

function createDashboardSmsTestApp() {
  const now = Date.now();
  const smsTransactions: TestDocument[] = [
    {
      id: "sms-bkash-recent",
      data: {
        merchantId: "merchant-1",
        provider: "BKASH",
        amountPoisha: 12_500,
        trxId: "BKASH-RECENT-1",
        senderAccount: "01700000001",
        receiverAccount: "01800000001",
        status: "AVAILABLE",
        receivedAt: Timestamp.fromMillis(now - 60 * 60 * 1000),
        idempotencyHash: "internal-hash",
      },
    },
    {
      id: "sms-nagad-recent",
      data: {
        merchantId: "merchant-1",
        provider: "NAGAD",
        amountPoisha: 7_500,
        trxId: "NAGAD-RECENT-1",
        status: "SMS_MATCHED",
        receivedAt: Timestamp.fromMillis(now - 2 * 24 * 60 * 60 * 1000),
      },
    },
    {
      id: "sms-old",
      data: {
        merchantId: "merchant-1",
        provider: "BKASH",
        amountPoisha: 20_000,
        trxId: "BKASH-OLD-1",
        receivedAt: Timestamp.fromMillis(now - 4 * 24 * 60 * 60 * 1000),
      },
    },
    {
      id: "sms-other-merchant",
      data: {
        merchantId: "merchant-2",
        provider: "BKASH",
        amountPoisha: 99_000,
        trxId: "BKASH-OTHER-1",
        receivedAt: Timestamp.fromMillis(now - 60 * 60 * 1000),
      },
    },
  ];
  const payments: TestDocument[] = [
    {
      id: "payment-1",
      data: {
        merchantId: "merchant-1",
        status: "SMS_MATCHED",
        amountPoisha: 12_500,
        createdAt: Timestamp.fromMillis(now - 30 * 60 * 1000),
      },
    },
  ];

  const documentsByCollection: Record<string, TestDocument[]> = {
    sms_transactions: smsTransactions,
    payment_requests: payments,
    receiver_accounts: [],
  };
  const firestoreStub = {
    collection(name: string) {
      if (name === "merchants") {
        return {
          doc: () => ({
            get: async () => ({
              exists: true,
              get: (field: string) =>
                field === "status" ? "ACTIVE" : undefined,
            }),
          }),
        };
      }

      const makeQuery = (filters: QueryFilter[] = []) => ({
        where(field: string, operator: string, value: unknown) {
          if (operator !== "==") {
            throw new Error(
              "Dashboard SMS query must not require a composite index",
            );
          }
          return makeQuery([...filters, { field, value }]);
        },
        async get() {
          const matching = (documentsByCollection[name] ?? []).filter(
            (document) =>
              filters.every(
                ({ field, value }) => document.data[field] === value,
              ),
          );
          const docs = matching.map((document) => ({
            id: document.id,
            data: () => document.data,
            get: (field: string) => document.data[field],
          }));
          return { docs, size: docs.length };
        },
      });

      return {
        where: (field: string, operator: string, value: unknown) =>
          makeQuery().where(field, operator, value),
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
  return app;
}

describe("dashboard SMS transaction reporting", () => {
  it("reports only this merchant's SMS transactions from the last 3 days", async () => {
    const app = createDashboardSmsTestApp();
    const headers = { Authorization: "Bearer test-firebase-token" };

    const overview = await request(app)
      .get("/api/v1/dashboard/overview")
      .set(headers);

    expect(overview.status).toBe(200);
    expect(overview.body.smsTransactionsLast3DaysCount).toBe(2);
    expect(overview.body.smsTransactionsLast3DaysAmountPoisha).toBe(20_000);
    expect(
      overview.body.recentSmsTransactions.map(
        (transaction: { id: string }) => transaction.id,
      ),
    ).toEqual(["sms-bkash-recent", "sms-nagad-recent"]);
    expect(overview.body.recentSmsTransactions[0]).not.toHaveProperty(
      "idempotencyHash",
    );
    expect(overview.body.recentSmsTransactions[0]).not.toHaveProperty(
      "merchantId",
    );

    const transactions = await request(app)
      .get("/api/v1/dashboard/transactions")
      .set(headers);

    expect(transactions.status).toBe(200);
    expect(transactions.body.smsTransactionsLast3DaysCount).toBe(2);
    expect(transactions.body.smsTransactionsLast3DaysAmountPoisha).toBe(20_000);
    expect(
      transactions.body.smsTransactionsLast3Days.map(
        (transaction: { id: string }) => transaction.id,
      ),
    ).toEqual(["sms-bkash-recent", "sms-nagad-recent"]);
    expect(
      transactions.body.transactions
        .filter(
          (transaction: { kind: string }) =>
            transaction.kind === "SMS_CANDIDATE",
        )
        .map((transaction: { id: string }) => transaction.id),
    ).toEqual(["sms-bkash-recent", "sms-nagad-recent"]);
  });
});
