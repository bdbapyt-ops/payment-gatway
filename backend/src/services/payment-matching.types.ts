import { z } from "zod";

export const PAYMENT_STATUSES = [
  "RECORDED",
  "SMS_MATCHED",
  "PENDING_REVIEW",
  "REJECTED",
  "DUPLICATE",
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type PaymentProvider = "BKASH" | "NAGAD";

export const SmsCandidateSchema = z
  .object({
    eventId: z.string().uuid(),
    provider: z.enum(["BKASH", "NAGAD"]),
    eventType: z.literal("MONEY_RECEIVED"),
    senderId: z.string().trim().min(1).max(64),
    amountPoisha: z.number().int().positive().safe(),
    currency: z.literal("BDT"),
    trxId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/),
    receiverAccount: z.string().trim().min(1).max(64).optional(),
    senderAccount: z.string().trim().min(1).max(64).optional(),
    smsReceivedAt: z
      .string()
      .min(1)
      .refine((value) => Number.isFinite(Date.parse(value))),
    parserVersion: z.string().trim().min(1).max(64),
  })
  .strict();

export type SmsCandidate = z.infer<typeof SmsCandidateSchema>;

export type ResolvedSmsCandidate = SmsCandidate & {
  readonly receiverAccount: string;
};

export interface AuthenticatedDeviceContext {
  readonly deviceId: string;
  readonly merchantId: string;
}

export interface ApprovedSmsTemplateRegistry {
  isApprovedCandidate(
    merchantId: string,
    candidate: SmsCandidate,
  ): Promise<boolean>;
}

export type ReceiverAccountResolution =
  | { readonly kind: "resolved"; readonly receiverAccount: string }
  | { readonly kind: "unconfigured" | "ambiguous" | "unrecognized" };

export interface ReceiverAccountRegistry {
  resolve(
    merchantId: string,
    provider: PaymentProvider,
    receiverAccount: string | undefined,
  ): Promise<ReceiverAccountResolution>;
}

export interface PaymentMatchingRepository {
  recordSmsCandidate(
    candidate: ResolvedSmsCandidate,
    device: AuthenticatedDeviceContext,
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
  >;
  matchOrder(
    merchantId: string,
    paymentId: string,
    provider: PaymentProvider,
    trxId: string,
  ): Promise<{
    readonly status: "SMS_MATCHED" | "PENDING_REVIEW" | "REJECTED";
    readonly transactionId?: string;
    readonly reason?: string;
  }>;
}

export interface PaymentMatchingResult {
  readonly status: PaymentStatus;
  readonly transactionId?: string;
  readonly paymentId?: string;
  readonly reason?: string;
}

export function normalizeTrxId(trxId: string): string {
  return trxId.trim().toUpperCase();
}
