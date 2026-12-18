import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import {
  normalizeTrxId,
  type PaymentMatchingRepository,
  type PaymentProvider,
  type ResolvedSmsCandidate,
} from "../services/payment-matching.types.js";

const TRANSACTIONS = "sms_transactions";
const PAYMENTS = "payment_requests";
const AUDIT_LOGS = "audit_logs";

export class FirestorePaymentRepository implements PaymentMatchingRepository {
  constructor(private readonly firestore: Firestore) {}

  async recordSmsCandidate(
    candidate: ResolvedSmsCandidate,
    device: { readonly deviceId: string; readonly merchantId: string },
  ): Promise<
    | { readonly kind: "created"; readonly transactionId: string }
    | { readonly kind: "duplicate" }
    | { readonly kind: "unauthorized" }
  > {
    const transactionId = getTransactionDocumentId(
      device.merchantId,
      candidate.provider,
      candidate.trxId,
    );
    const transactionRef = this.firestore
      .collection(TRANSACTIONS)
      .doc(transactionId);
    const deviceRef = this.firestore
      .collection("merchant_devices")
      .doc(device.deviceId);
    const auditRef = this.firestore.collection(AUDIT_LOGS).doc();

    return this.firestore.runTransaction(async (transaction) => {
      const [existing, registeredDevice] = await Promise.all([
        transaction.get(transactionRef),
        transaction.get(deviceRef),
      ]);
      if (
        !registeredDevice.exists ||
        registeredDevice.get("merchantId") !== device.merchantId ||
        registeredDevice.get("status") !== "ACTIVE"
      ) {
        return { kind: "unauthorized" };
      }
      if (existing.exists) {
        transaction.create(
          auditRef,
          createAuditRecord(
            device.merchantId,
            "device",
            device.deviceId,
            "SMS_CANDIDATE_DUPLICATE",
            transactionId,
            "DUPLICATE",
          ),
        );
        return { kind: "duplicate" };
      }

      transaction.create(transactionRef, {
        merchantId: device.merchantId,
        provider: candidate.provider,
        eventType: candidate.eventType,
        trxId: candidate.trxId,
        normalizedTrxId: normalizeTrxId(candidate.trxId),
        amountPoisha: candidate.amountPoisha,
        currency: candidate.currency,
        receiverAccount: candidate.receiverAccount,
        ...(candidate.senderAccount === undefined
          ? {}
          : { senderAccount: candidate.senderAccount }),
        senderId: candidate.senderId,
        smsReceivedAt: candidate.smsReceivedAt,
        deviceId: device.deviceId,
        parserVersion: candidate.parserVersion,
        status: "SMS_MATCHED",
        verificationMethod: "SMS_TEMPLATE_VALIDATION",
        paymentId: null,
        receivedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.create(
        auditRef,
        createAuditRecord(
          device.merchantId,
          "device",
          device.deviceId,
          "SMS_CANDIDATE_ACCEPTED",
          transactionId,
          "SMS_MATCHED",
        ),
      );
      return { kind: "created", transactionId };
    });
  }

  async matchOrder(
    merchantId: string,
    paymentId: string,
    provider: PaymentProvider,
    trxId: string,
  ): Promise<{
    readonly status: "SMS_MATCHED" | "PENDING_REVIEW" | "REJECTED";
    readonly transactionId?: string;
    readonly reason?: string;
  }> {
    const transactionId = getTransactionDocumentId(merchantId, provider, trxId);
    const transactionRef = this.firestore
      .collection(TRANSACTIONS)
      .doc(transactionId);
    const paymentRef = this.firestore.collection(PAYMENTS).doc(paymentId);
    const auditRef = this.firestore.collection(AUDIT_LOGS).doc();

    return this.firestore.runTransaction(async (transaction) => {
      const [smsRecord, payment] = await Promise.all([
        transaction.get(transactionRef),
        transaction.get(paymentRef),
      ]);
      if (!smsRecord.exists || !payment.exists) {
        transaction.create(
          auditRef,
          createAuditRecord(
            merchantId,
            "system",
            "payment-matcher",
            "PAYMENT_REFERENCE_NOT_FOUND",
            transactionId,
            "REJECTED",
          ),
        );
        return { status: "REJECTED", reason: "reference_not_found" };
      }

      const smsData = smsRecord.data();
      const paymentData = payment.data();
      if (
        !smsData ||
        !paymentData ||
        smsData.merchantId !== merchantId ||
        paymentData.merchantId !== merchantId ||
        typeof paymentData.orderId !== "string" ||
        paymentData.orderId.length === 0 ||
        smsData.provider !== provider ||
        typeof smsData.trxId !== "string" ||
        normalizeTrxId(smsData.trxId) !== normalizeTrxId(trxId)
      ) {
        transaction.update(paymentRef, { status: "PENDING_REVIEW" });
        transaction.create(
          auditRef,
          createAuditRecord(
            merchantId,
            "system",
            "payment-matcher",
            "PAYMENT_RECORD_DATA_MISSING",
            transactionId,
            "PENDING_REVIEW",
          ),
        );
        return { status: "PENDING_REVIEW", reason: "record_data_missing" };
      }

      if (
        smsData.paymentId === paymentId &&
        paymentData.status === "SMS_MATCHED"
      ) {
        return { status: "SMS_MATCHED", transactionId };
      }
      if (smsData.paymentId !== null && smsData.paymentId !== undefined) {
        return {
          status: "REJECTED",
          reason: "transaction_already_assigned",
        };
      }
      if (
        smsData.status !== "SMS_MATCHED" ||
        paymentData.status !== "PENDING"
      ) {
        return { status: "REJECTED", reason: "record_not_matchable" };
      }

      const allowedProviders: unknown = paymentData.allowedProviders;
      if (
        !Array.isArray(allowedProviders) ||
        !allowedProviders.includes(provider)
      ) {
        transaction.update(paymentRef, { status: "PENDING_REVIEW" });
        transaction.create(
          auditRef,
          createAuditRecord(
            merchantId,
            "system",
            "payment-matcher",
            "PAYMENT_PROVIDER_MISMATCH",
            transactionId,
            "PENDING_REVIEW",
          ),
        );
        return { status: "PENDING_REVIEW", reason: "provider_not_allowed" };
      }

      const expectedAmountPoisha: unknown = paymentData.amountPoisha;
      if (
        typeof expectedAmountPoisha !== "number" ||
        !Number.isSafeInteger(expectedAmountPoisha) ||
        expectedAmountPoisha !== smsData.amountPoisha
      ) {
        transaction.update(transactionRef, { status: "PENDING_REVIEW" });
        transaction.update(paymentRef, { status: "PENDING_REVIEW" });
        transaction.create(
          auditRef,
          createAuditRecord(
            merchantId,
            "system",
            "payment-matcher",
            "PAYMENT_AMOUNT_MISMATCH",
            transactionId,
            "PENDING_REVIEW",
          ),
        );
        return { status: "PENDING_REVIEW", reason: "amount_mismatch" };
      }

      const receiverAccounts: unknown = paymentData.receiverAccounts;
      const expectedReceiver =
        typeof receiverAccounts === "object" && receiverAccounts !== null
          ? (receiverAccounts as Record<string, unknown>)[provider]
          : undefined;
      if (
        typeof expectedReceiver !== "string" ||
        expectedReceiver !== smsData.receiverAccount
      ) {
        transaction.update(transactionRef, { status: "PENDING_REVIEW" });
        transaction.update(paymentRef, { status: "PENDING_REVIEW" });
        transaction.create(
          auditRef,
          createAuditRecord(
            merchantId,
            "system",
            "payment-matcher",
            "PAYMENT_RECEIVER_MISMATCH",
            transactionId,
            "PENDING_REVIEW",
          ),
        );
        return { status: "PENDING_REVIEW", reason: "receiver_mismatch" };
      }

      transaction.update(transactionRef, {
        paymentId,
        orderId: paymentData.orderId,
        consumed: true,
        consumedAt: FieldValue.serverTimestamp(),
      });
      transaction.update(paymentRef, {
        status: "SMS_MATCHED",
        paymentTransactionId: transactionId,
        matchedTrxId: smsData.trxId,
        matchedProvider: provider,
        paidAt: FieldValue.serverTimestamp(),
      });
      transaction.create(
        auditRef,
        createAuditRecord(
          merchantId,
          "system",
          "payment-matcher",
          "PAYMENT_ORDER_MATCHED",
          transactionId,
          "SMS_MATCHED",
        ),
      );
      return { status: "SMS_MATCHED", transactionId };
    });
  }
}

export function getTransactionDocumentId(
  merchantId: string,
  provider: PaymentProvider,
  trxId: string,
): string {
  const uniqueKey = `${merchantId}:${provider}:${normalizeTrxId(trxId)}`;
  return createHash("sha256").update(uniqueKey).digest("hex");
}

function createAuditRecord(
  merchantId: string,
  actorType: "device" | "system",
  actorId: string,
  action: string,
  targetId: string,
  result: string,
): Record<string, string | FirebaseFirestore.FieldValue> {
  return {
    merchantId,
    actorType,
    actorId,
    action,
    targetId,
    result,
    createdAt: FieldValue.serverTimestamp(),
  };
}
