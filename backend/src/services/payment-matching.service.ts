import {
  SmsCandidateSchema,
  type ApprovedSmsTemplateRegistry,
  type AuthenticatedDeviceContext,
  type PaymentMatchingRepository,
  type PaymentMatchingResult,
  type PaymentProvider,
  type ReceiverAccountRegistry,
} from "./payment-matching.types.js";

export class PaymentMatchingService {
  constructor(
    private readonly templates: ApprovedSmsTemplateRegistry,
    private readonly receiverAccounts: ReceiverAccountRegistry,
    private readonly repository: PaymentMatchingRepository,
  ) {}

  async recordCandidate(
    input: unknown,
    device: AuthenticatedDeviceContext | undefined,
  ): Promise<PaymentMatchingResult> {
    const deviceId = device?.deviceId.trim();
    const merchantId = device?.merchantId.trim();
    if (!deviceId || !merchantId) {
      return { status: "REJECTED", reason: "device_not_authenticated" };
    }

    const parsed = SmsCandidateSchema.safeParse(input);
    if (!parsed.success) {
      return { status: "REJECTED", reason: "invalid_candidate" };
    }

    const candidate = parsed.data;
    if (!(await this.templates.isApprovedCandidate(merchantId, candidate))) {
      return { status: "REJECTED", reason: "unapproved_sender_or_template" };
    }

    const receiver = await this.receiverAccounts.resolve(
      merchantId,
      candidate.provider,
      candidate.receiverAccount,
    );
    if (receiver.kind !== "resolved") {
      return {
        status:
          receiver.kind === "unrecognized" ? "REJECTED" : "PENDING_REVIEW",
        reason: `receiver_${receiver.kind}`,
      };
    }

    const result = await this.repository.recordSmsCandidate(
      { ...candidate, receiverAccount: receiver.receiverAccount },
      { deviceId, merchantId },
    );
    if (result.kind === "unauthorized") {
      return { status: "REJECTED", reason: "device_not_authorized" };
    }
    if (result.kind === "conflict") {
      return { status: "REJECTED", reason: "event_id_conflict" };
    }
    if (result.kind === "duplicate") {
      return {
        status: "DUPLICATE",
        ...(result.transactionId === undefined
          ? {}
          : { transactionId: result.transactionId }),
        ...(result.paymentId === undefined
          ? {}
          : { paymentId: result.paymentId }),
      };
    }

    return {
      status: result.paymentId ? "SMS_MATCHED" : "RECORDED",
      transactionId: result.transactionId,
      ...(result.paymentId === undefined
        ? {}
        : { paymentId: result.paymentId }),
    };
  }

  async matchPaymentReference(
    merchantId: string,
    paymentId: string,
    provider: PaymentProvider,
    trxId: string,
  ): Promise<PaymentMatchingResult> {
    if (
      merchantId.trim().length === 0 ||
      paymentId.trim().length === 0 ||
      trxId.trim().length === 0 ||
      !/^[A-Za-z0-9_-]+$/.test(trxId.trim())
    ) {
      return { status: "REJECTED", reason: "invalid_payment_reference" };
    }

    return this.repository.matchOrder(
      merchantId.trim(),
      paymentId.trim(),
      provider,
      trxId.trim(),
    );
  }
}

export function formatCandidateAcknowledgement(
  eventId: string,
  result: PaymentMatchingResult,
): {
  readonly httpStatus: number;
  readonly body: Record<string, unknown>;
} {
  if (
    result.status === "RECORDED" ||
    result.status === "SMS_MATCHED" ||
    result.status === "DUPLICATE"
  ) {
    return {
      httpStatus: 200,
      body: {
        success: true,
        eventId,
        status: "accepted",
        duplicate: result.status === "DUPLICATE",
        ...(result.status === "SMS_MATCHED"
          ? { matchingStatus: "SMS_MATCHED" }
          : {}),
        ...(result.transactionId === undefined
          ? {}
          : { transactionId: result.transactionId }),
        ...(result.paymentId === undefined
          ? {}
          : { paymentId: result.paymentId }),
      },
    };
  }
  return {
    httpStatus:
      result.status === "PENDING_REVIEW"
        ? 422
        : result.reason === "event_id_conflict"
          ? 409
          : 400,
    body: {
      success: false,
      eventId,
      status: "rejected",
      reason: result.reason ?? "candidate_rejected",
    },
  };
}
