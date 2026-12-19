import { createHash } from "node:crypto";
import {
  FieldValue,
  Timestamp,
  type Firestore,
} from "firebase-admin/firestore";
import {
  normalizeTrxId,
  type PaymentMatchingRepository,
  type PaymentProvider,
  type ResolvedSmsCandidate,
} from "../services/payment-matching.types.js";

const TRANSACTIONS = "sms_transactions";
const PAYMENTS = "payment_requests";
const SMS_EVENT_IDS = "sms_event_ids";
const AUDIT_LOGS = "audit_logs";

export class FirestorePaymentRepository implements PaymentMatchingRepository {
  constructor(private readonly firestore: Firestore) {}

  async recordSmsCandidate(
    candidate: ResolvedSmsCandidate,
    device: { readonly deviceId: string; readonly merchantId: string },
  ): Promise<
    | {
        readonly kind: "created";
        readonly transactionId: string;
        readonly paymentId?: string;
      }
    | {
        readonly kind: "duplicate";
        readonly transactionId?: string;
        readonly paymentId?: string;
      }
    | { readonly kind: "conflict" }
    | { readonly kind: "unauthorized" }
  > {
    const fingerprint = getCandidateFingerprint(candidate);
    const transactionId = getTransactionDocumentId(
      device.merchantId,
      candidate.provider,
      candidate.trxId,
    );
    const transactionRef = this.firestore
      .collection(TRANSACTIONS)
      .doc(transactionId);
    const eventRef = this.firestore
      .collection(SMS_EVENT_IDS)
      .doc(
        createHash("sha256")
          .update(`${device.merchantId}:${candidate.eventId}`)
          .digest("hex"),
      );
    const deviceRef = this.firestore
      .collection("merchant_devices")
      .doc(device.deviceId);
    const auditRef = this.firestore.collection(AUDIT_LOGS).doc();
    const pendingPaymentsQuery = this.firestore
      .collection(PAYMENTS)
      .where("merchantId", "==", device.merchantId)
      .where("status", "==", "PENDING")
      .where("submittedProvider", "==", candidate.provider)
      .where("normalizedSubmittedTrxId", "==", normalizeTrxId(candidate.trxId))
      .where("allowedProviders", "array-contains", candidate.provider);
    const receiverField = `receiverAccounts.${candidate.provider}`;
    const exactPaymentQuery = pendingPaymentsQuery
      .where("amountPoisha", "==", candidate.amountPoisha)
      .where(receiverField, "==", candidate.receiverAccount)
      .limit(2);

    return this.firestore.runTransaction(async (transaction) => {
      const [existing, existingEvent, registeredDevice, pendingPayments] =
        await Promise.all([
          transaction.get(transactionRef),
          transaction.get(eventRef),
          transaction.get(deviceRef),
          transaction.get(exactPaymentQuery),
        ]);
      if (
        !registeredDevice.exists ||
        registeredDevice.get("merchantId") !== device.merchantId ||
        registeredDevice.get("status") !== "ACTIVE"
      ) {
        return { kind: "unauthorized" };
      }
      if (existing.exists) {
        const existingEventTransactionId = existingEvent.get("transactionId");
        const existingEventFingerprint = existingEvent.get("fingerprint");
        const existingFingerprint = existing.get("idempotencyHash");
        if (
          existing.get("amountPoisha") !== candidate.amountPoisha ||
          existing.get("receiverAccount") !== candidate.receiverAccount ||
          (existing.get("eventId") === candidate.eventId &&
            typeof existingFingerprint === "string" &&
            existingFingerprint !== fingerprint) ||
          (existingEvent.exists &&
            (existingEventTransactionId !== transactionId ||
              (typeof existingEventFingerprint === "string" &&
                existingEventFingerprint !== fingerprint)))
        ) {
          return { kind: "conflict" };
        }
        if (!existingEvent.exists) {
          transaction.create(eventRef, {
            merchantId: device.merchantId,
            transactionId,
            fingerprint,
            createdAt: FieldValue.serverTimestamp(),
          });
        }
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
        return {
          kind: "duplicate",
          transactionId,
          ...(typeof existing.get("paymentId") === "string" &&
          existing.get("paymentId") !== ""
            ? { paymentId: existing.get("paymentId") as string }
            : {}),
        };
      }
      if (existingEvent.exists) {
        return { kind: "conflict" };
      }

      const [possiblePayment] = pendingPayments.docs;
      const paymentData = possiblePayment?.data();
      const allowedProviders: unknown = paymentData?.allowedProviders;
      const expiresAt = paymentData?.expiresAt;
      const paymentExpired =
        expiresAt instanceof Timestamp && expiresAt.toMillis() <= Date.now();
      const matchingPayment =
        pendingPayments.docs.length === 1 &&
        possiblePayment &&
        paymentData?.merchantId === device.merchantId &&
        Array.isArray(allowedProviders) &&
        allowedProviders.includes(candidate.provider) &&
        typeof paymentData.orderId === "string" &&
        paymentData.orderId.length > 0 &&
        !paymentExpired
          ? possiblePayment
          : undefined;
      transaction.create(transactionRef, {
        merchantId: device.merchantId,
        eventId: candidate.eventId,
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
        idempotencyHash: fingerprint,
        status: matchingPayment ? "SMS_MATCHED" : "AVAILABLE",
        verificationMethod: "SMS_TEMPLATE_VALIDATION",
        paymentId: matchingPayment?.id ?? null,
        consumed: matchingPayment !== undefined,
        ...(matchingPayment === undefined
          ? {}
          : { consumedAt: FieldValue.serverTimestamp() }),
        ...(matchingPayment === undefined
          ? {}
          : { orderId: matchingPayment.get("orderId") }),
        receivedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
      });
      transaction.create(eventRef, {
        merchantId: device.merchantId,
        transactionId,
        fingerprint,
        createdAt: FieldValue.serverTimestamp(),
      });
      if (matchingPayment) {
        transaction.update(matchingPayment.ref, {
          status: "SMS_MATCHED",
          paymentTransactionId: transactionId,
          matchedTrxId: candidate.trxId,
          matchedProvider: candidate.provider,
          matchedAmountPoisha: candidate.amountPoisha,
          matchedAt: FieldValue.serverTimestamp(),
          paidAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      transaction.create(
        auditRef,
        createAuditRecord(
          device.merchantId,
          "device",
          device.deviceId,
          matchingPayment
            ? "SMS_CANDIDATE_AUTO_MATCHED"
            : "SMS_CANDIDATE_ACCEPTED",
          transactionId,
          matchingPayment ? "SMS_MATCHED" : "RECORDED",
        ),
      );
      return {
        kind: "created",
        transactionId,
        ...(matchingPayment === undefined
          ? {}
          : { paymentId: matchingPayment.id }),
      };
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
      if (smsData.status !== "AVAILABLE" || paymentData.status !== "PENDING") {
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
        status: "SMS_MATCHED",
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
        matchedAmountPoisha: smsData.amountPoisha,
        matchedAt: FieldValue.serverTimestamp(),
        paidAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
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

function getCandidateFingerprint(candidate: ResolvedSmsCandidate): string {
  const stableCandidate = {
    provider: candidate.provider,
    eventType: candidate.eventType,
    senderId: candidate.senderId,
    amountPoisha: candidate.amountPoisha,
    currency: candidate.currency,
    normalizedTrxId: normalizeTrxId(candidate.trxId),
    receiverAccount: candidate.receiverAccount,
    senderAccount: candidate.senderAccount ?? null,
    smsReceivedAt: candidate.smsReceivedAt,
    parserVersion: candidate.parserVersion,
  };
  return createHash("sha256")
    .update(JSON.stringify(stableCandidate))
    .digest("hex");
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
