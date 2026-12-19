import { describe, expect, it } from "vitest";
import { ConfiguredReceiverAccountRegistry } from "../src/config/receiver-accounts.js";
import { getTransactionDocumentId } from "../src/repositories/firestore-payment.repository.js";
import {
  formatCandidateAcknowledgement,
  PaymentMatchingService,
} from "../src/services/payment-matching.service.js";
import {
  normalizeTrxId,
  type ApprovedSmsTemplateRegistry,
  type PaymentMatchingRepository,
  type PaymentProvider,
  type ResolvedSmsCandidate,
  type SmsCandidate,
} from "../src/services/payment-matching.types.js";

const candidate: SmsCandidate = {
  eventId: "00000000-0000-4000-8000-000000000001",
  provider: "BKASH",
  eventType: "MONEY_RECEIVED",
  senderId: "TEST_ONLY_APPROVED_SENDER",
  amountPoisha: 150_000,
  currency: "BDT",
  trxId: "TESTTRX001",
  receiverAccount: "TEST_RECEIVER",
  senderAccount: "TEST_SENDER",
  smsReceivedAt: "2026-12-18T10:30:00+06:00",
  parserVersion: "bkash-test-only-v1",
};

describe("Firestore transaction key", () => {
  it("normalizes the TRX ID while keeping provider namespaces separate", () => {
    expect(getTransactionDocumentId("merchant-a", "BKASH", " trx001 ")).toBe(
      getTransactionDocumentId("merchant-a", "BKASH", "TRX001"),
    );
    expect(getTransactionDocumentId("merchant-a", "BKASH", "TRX001")).not.toBe(
      getTransactionDocumentId("merchant-a", "NAGAD", "TRX001"),
    );
    expect(getTransactionDocumentId("merchant-a", "BKASH", "TRX001")).not.toBe(
      getTransactionDocumentId("merchant-b", "BKASH", "TRX001"),
    );
  });
});

describe("PaymentMatchingService", () => {
  it("records an approved Money Received candidate for matching", async () => {
    const harness = createHarness();

    const result = await harness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });

    expect(result.status).toBe("RECORDED");
    expect(harness.repository.records).toHaveLength(1);
    expect(harness.repository.records[0]).toMatchObject({
      provider: "BKASH",
      eventType: "MONEY_RECEIVED",
      amountPoisha: 150_000,
      trxId: "TESTTRX001",
      receiverAccount: "TEST_RECEIVER",
      senderAccount: "TEST_SENDER",
    });
  });

  it("rejects malformed, non-Send-Money, or unrecognized candidates", async () => {
    const harness = createHarness();
    const invalidCandidates: unknown[] = [
      { ...candidate, eventType: "SEND_MONEY" },
      { ...candidate, eventType: "OTP" },
      { ...candidate, amountPoisha: 0 },
      { ...candidate, amountPoisha: 1500.5 },
      { ...candidate, trxId: "trx/id" },
      { ...candidate, senderId: "UNRECOGNIZED_TEST_ONLY_SENDER" },
      { ...candidate, parserVersion: "unknown-test-version" },
      { ...candidate, rawSmsBody: "private SMS content" },
    ];

    for (const invalidCandidate of invalidCandidates) {
      const result = await harness.service.recordCandidate(invalidCandidate, {
        deviceId: "test-device",
        merchantId: "merchant-test",
      });
      expect(result.status).toBe("REJECTED");
    }
    expect(harness.repository.records).toHaveLength(0);
  });

  it("rejects a receiver outside the configured merchant accounts", async () => {
    const harness = createHarness();

    const result = await harness.service.recordCandidate(
      { ...candidate, receiverAccount: "UNCONFIGURED_TEST_ACCOUNT" },
      { deviceId: "test-device", merchantId: "merchant-test" },
    );

    expect(result.status).toBe("REJECTED");
    expect(harness.repository.records).toHaveLength(0);
  });

  it("resolves a missing SMS receiver only when one merchant account is configured", async () => {
    const harness = createHarness();

    const result = await harness.service.recordCandidate(
      { ...candidate, receiverAccount: undefined },
      { deviceId: "test-device", merchantId: "merchant-test" },
    );

    expect(result.status).toBe("RECORDED");
    expect(harness.repository.records[0]?.receiverAccount).toBe(
      "TEST_RECEIVER",
    );
  });

  it("does not accept an ambiguous or unconfigured receiver", async () => {
    const ambiguous = createHarness(["TEST_RECEIVER", "TEST_OTHER_RECEIVER"]);
    const ambiguousResult = await ambiguous.service.recordCandidate(
      { ...candidate, receiverAccount: undefined },
      { deviceId: "test-device", merchantId: "merchant-test" },
    );
    expect(ambiguousResult.status).toBe("PENDING_REVIEW");

    const unconfigured = createHarness([]);
    const unconfiguredResult = await unconfigured.service.recordCandidate(
      candidate,
      { deviceId: "test-device", merchantId: "merchant-test" },
    );
    expect(unconfiguredResult.status).toBe("PENDING_REVIEW");
  });

  it("rejects an unauthenticated device before storing a candidate", async () => {
    const harness = createHarness();

    const result = await harness.service.recordCandidate(candidate, undefined);

    expect(result.status).toBe("REJECTED");
    expect(harness.repository.records).toHaveLength(0);
  });

  it("rejects a revoked device before storing a candidate", async () => {
    const harness = createHarness();
    harness.repository.deviceActive = false;

    const result = await harness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });

    expect(result.status).toBe("REJECTED");
    expect(result.reason).toBe("device_not_authorized");
    expect(harness.repository.records).toHaveLength(0);
  });

  it("deduplicates provider plus normalized TRX ID", async () => {
    const harness = createHarness();

    const first = await harness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });
    const duplicate = await harness.service.recordCandidate(
      { ...candidate, trxId: " testtrx001 " },
      { deviceId: "test-device", merchantId: "merchant-test" },
    );

    expect(first.status).toBe("RECORDED");
    expect(duplicate.status).toBe("DUPLICATE");
    expect(harness.repository.records).toHaveLength(1);
  });

  it("returns an explicit idempotent accepted acknowledgement for retries", async () => {
    const harness = createHarness();
    const device = { deviceId: "test-device", merchantId: "merchant-test" };
    const first = await harness.service.recordCandidate(candidate, device);
    const retry = await harness.service.recordCandidate(candidate, device);

    expect(formatCandidateAcknowledgement(candidate.eventId, first)).toEqual({
      httpStatus: 200,
      body: expect.objectContaining({
        success: true,
        eventId: candidate.eventId,
        status: "accepted",
        duplicate: false,
      }),
    });
    expect(formatCandidateAcknowledgement(candidate.eventId, retry)).toEqual({
      httpStatus: 200,
      body: expect.objectContaining({
        success: true,
        eventId: candidate.eventId,
        status: "accepted",
        duplicate: true,
      }),
    });
  });

  it("rejects reuse of an event ID for a different transaction", async () => {
    const harness = createHarness();
    const device = { deviceId: "test-device", merchantId: "merchant-test" };
    await harness.service.recordCandidate(candidate, device);

    const conflicting = await harness.service.recordCandidate(
      { ...candidate, trxId: "DIFFERENT_TEST_TRX" },
      device,
    );

    expect(conflicting).toMatchObject({
      status: "REJECTED",
      reason: "event_id_conflict",
    });
    expect(
      formatCandidateAcknowledgement(candidate.eventId, conflicting),
    ).toMatchObject({
      httpStatus: 409,
      body: { success: false, status: "rejected" },
    });
    expect(harness.repository.records).toHaveLength(1);
  });

  it("matches an order when amount and receiver match", async () => {
    const harness = createHarness();
    await harness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });
    harness.repository.addOrder("order-match", {
      expectedAmountPoisha: candidate.amountPoisha,
      receiverAccount: "TEST_RECEIVER",
      allowedProviders: ["BKASH"],
    });
    const matched = await harness.service.matchPaymentReference(
      "merchant-test",
      "order-match",
      "BKASH",
      candidate.trxId,
    );

    expect(matched.status).toBe("SMS_MATCHED");
  });

  it("auto-matches an exact pending checkout submission when the SMS arrives", async () => {
    const harness = createHarness();
    harness.repository.addSubmittedPayment("payment-submitted", {
      provider: candidate.provider,
      trxId: candidate.trxId,
      amountPoisha: candidate.amountPoisha,
      receiverAccount: "TEST_RECEIVER",
    });

    const result = await harness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });

    expect(result).toMatchObject({
      status: "SMS_MATCHED",
      paymentId: "payment-submitted",
    });
  });

  it("keeps an event available when multiple submitted payments match", async () => {
    const harness = createHarness();
    const submittedPayment = {
      provider: candidate.provider,
      trxId: candidate.trxId,
      amountPoisha: candidate.amountPoisha,
      receiverAccount: "TEST_RECEIVER",
    };
    harness.repository.addSubmittedPayment("payment-one", submittedPayment);
    harness.repository.addSubmittedPayment("payment-two", submittedPayment);

    const result = await harness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });

    expect(result.status).toBe("RECORDED");
    expect(result.paymentId).toBeUndefined();
  });

  it("puts amount and receiver mismatches into PENDING_REVIEW", async () => {
    const wrongAmountHarness = createHarness();
    await wrongAmountHarness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });
    wrongAmountHarness.repository.addOrder("order-wrong-amount", {
      expectedAmountPoisha: 200_000,
      receiverAccount: "TEST_RECEIVER",
      allowedProviders: ["BKASH"],
    });

    const wrongAmount = await wrongAmountHarness.service.matchPaymentReference(
      "merchant-test",
      "order-wrong-amount",
      "BKASH",
      candidate.trxId,
    );
    expect(wrongAmount.status).toBe("PENDING_REVIEW");

    const wrongReceiverHarness = createHarness();
    await wrongReceiverHarness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });
    wrongReceiverHarness.repository.addOrder("order-wrong-receiver", {
      expectedAmountPoisha: candidate.amountPoisha,
      receiverAccount: "OTHER_TEST_RECEIVER",
      allowedProviders: ["BKASH"],
    });

    const wrongReceiver =
      await wrongReceiverHarness.service.matchPaymentReference(
        "merchant-test",
        "order-wrong-receiver",
        "BKASH",
        candidate.trxId,
      );
    expect(wrongReceiver.status).toBe("PENDING_REVIEW");
  });

  it("prevents one SMS transaction from paying multiple orders", async () => {
    const harness = createHarness();
    await harness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });
    for (const orderId of ["order-one", "order-two"]) {
      harness.repository.addOrder(orderId, {
        expectedAmountPoisha: candidate.amountPoisha,
        receiverAccount: "TEST_RECEIVER",
        allowedProviders: ["BKASH"],
      });
    }

    const first = await harness.service.matchPaymentReference(
      "merchant-test",
      "order-one",
      "BKASH",
      candidate.trxId,
    );
    const second = await harness.service.matchPaymentReference(
      "merchant-test",
      "order-two",
      "BKASH",
      candidate.trxId,
    );

    expect(first.status).toBe("SMS_MATCHED");
    expect(second.status).toBe("REJECTED");
  });

  it("surfaces a write failure and safely retries idempotently", async () => {
    const harness = createHarness();
    harness.repository.failNextWrite = true;

    await expect(
      harness.service.recordCandidate(candidate, {
        deviceId: "test-device",
        merchantId: "merchant-test",
      }),
    ).rejects.toThrow("simulated persistence failure");

    const retry = await harness.service.recordCandidate(candidate, {
      deviceId: "test-device",
      merchantId: "merchant-test",
    });

    expect(retry.status).toBe("RECORDED");
    expect(harness.repository.records).toHaveLength(1);
  });
});

function createHarness(configuredAccounts = ["TEST_RECEIVER"]): {
  readonly service: PaymentMatchingService;
  readonly repository: InMemoryPaymentMatchingRepository;
} {
  const templates: ApprovedSmsTemplateRegistry = {
    isApprovedCandidate: async (merchantId, value) =>
      merchantId === "merchant-test" &&
      value.senderId === candidate.senderId &&
      value.parserVersion === candidate.parserVersion,
  };
  const receiverAccounts = new ConfiguredReceiverAccountRegistry({
    BKASH: configuredAccounts,
    NAGAD: ["TEST_NAGAD_RECEIVER"],
  });
  const repository = new InMemoryPaymentMatchingRepository();

  return {
    service: new PaymentMatchingService(
      templates,
      receiverAccounts,
      repository,
    ),
    repository,
  };
}

class InMemoryPaymentMatchingRepository implements PaymentMatchingRepository {
  readonly records: ResolvedSmsCandidate[] = [];
  readonly candidatesByKey = new Map<string, ResolvedSmsCandidate>();
  readonly assignedOrders = new Map<string, string>();
  readonly submittedPayments = new Map<
    string,
    {
      provider: PaymentProvider;
      trxId: string;
      amountPoisha: number;
      receiverAccount: string;
    }
  >();
  readonly orders = new Map<
    string,
    {
      expectedAmountPoisha: number;
      receiverAccount: string;
      allowedProviders: readonly PaymentProvider[];
      transactionId?: string;
    }
  >();
  failNextWrite = false;
  deviceActive = true;

  async recordSmsCandidate(
    smsCandidate: ResolvedSmsCandidate,
    device: { readonly deviceId: string; readonly merchantId: string },
  ): Promise<
    | {
        readonly kind: "created";
        readonly transactionId: string;
        readonly paymentId?: string;
      }
    | { readonly kind: "duplicate"; readonly transactionId?: string }
    | { readonly kind: "conflict" }
    | { readonly kind: "unauthorized" }
  > {
    if (!this.deviceActive) return { kind: "unauthorized" };
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error("simulated persistence failure");
    }

    const key = `${device.merchantId}:${smsCandidate.provider}:${normalizeTrxId(smsCandidate.trxId)}`;
    const priorEvent = this.records.find(
      (record) => record.eventId === smsCandidate.eventId,
    );
    if (
      priorEvent &&
      (priorEvent.provider !== smsCandidate.provider ||
        normalizeTrxId(priorEvent.trxId) !==
          normalizeTrxId(smsCandidate.trxId) ||
        priorEvent.amountPoisha !== smsCandidate.amountPoisha)
    ) {
      return { kind: "conflict" };
    }
    if (this.candidatesByKey.has(key)) {
      return { kind: "duplicate" };
    }

    this.records.push(smsCandidate);
    this.candidatesByKey.set(key, smsCandidate);
    const matchingPayments = [...this.submittedPayments.entries()].filter(
      ([, payment]) =>
        payment.provider === smsCandidate.provider &&
        normalizeTrxId(payment.trxId) === normalizeTrxId(smsCandidate.trxId) &&
        payment.amountPoisha === smsCandidate.amountPoisha &&
        payment.receiverAccount === smsCandidate.receiverAccount,
    );
    const paymentId =
      matchingPayments.length === 1 ? matchingPayments[0]?.[0] : undefined;
    if (paymentId) this.assignedOrders.set(key, paymentId);
    return {
      kind: "created",
      transactionId: `test-${this.records.length}`,
      ...(paymentId === undefined ? {} : { paymentId }),
    };
  }

  async matchOrder(
    merchantId: string,
    orderId: string,
    provider: PaymentProvider,
    trxId: string,
  ): Promise<{
    readonly status: "SMS_MATCHED" | "PENDING_REVIEW" | "REJECTED";
    readonly transactionId?: string;
    readonly reason?: string;
  }> {
    const transactionKey = `${merchantId}:${provider}:${normalizeTrxId(trxId)}`;
    const record = this.candidatesByKey.get(transactionKey);
    const order = this.orders.get(orderId);
    if (!record || !order) {
      return { status: "REJECTED", reason: "reference_not_found" };
    }
    const assignedOrderId = this.assignedOrders.get(transactionKey);
    if (assignedOrderId !== undefined) {
      return assignedOrderId === orderId
        ? { status: "SMS_MATCHED", transactionId: trxId }
        : { status: "REJECTED", reason: "transaction_already_assigned" };
    }
    if (order.transactionId !== undefined) {
      return { status: "REJECTED", reason: "order_already_paid" };
    }
    if (
      record.amountPoisha !== order.expectedAmountPoisha ||
      record.receiverAccount !== order.receiverAccount
    ) {
      return { status: "PENDING_REVIEW", reason: "order_mismatch" };
    }
    if (!order.allowedProviders.includes(provider)) {
      return { status: "REJECTED", reason: "provider_not_allowed" };
    }

    order.transactionId = trxId;
    this.assignedOrders.set(transactionKey, orderId);
    return { status: "SMS_MATCHED", transactionId: trxId };
  }

  addOrder(
    orderId: string,
    order: {
      expectedAmountPoisha: number;
      receiverAccount: string;
      allowedProviders: readonly PaymentProvider[];
    },
  ): void {
    this.orders.set(orderId, order);
  }

  addSubmittedPayment(
    paymentId: string,
    payment: {
      provider: PaymentProvider;
      trxId: string;
      amountPoisha: number;
      receiverAccount: string;
    },
  ): void {
    this.submittedPayments.set(paymentId, payment);
  }
}
