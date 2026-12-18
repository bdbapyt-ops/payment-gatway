import { z } from "zod";
import { isIP } from "node:net";

export const ProviderSchema = z.enum(["BKASH", "NAGAD"]);
export type PlatformProvider = z.infer<typeof ProviderSchema>;

const HttpsUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username.length === 0 &&
        url.password.length === 0 &&
        !["localhost", "localhost.localdomain"].includes(
          url.hostname.toLowerCase(),
        )
      );
    } catch {
      return false;
    }
  }, "URL must be an absolute HTTPS URL without embedded credentials");

export const CreatePaymentSchema = z
  .object({
    amount: z.number().int().positive().safe(),
    currency: z.literal("BDT"),
    order_id: z.string().trim().min(1).max(128),
    success_url: HttpsUrlSchema,
    cancel_url: HttpsUrlSchema,
    webhook_url: HttpsUrlSchema.optional(),
  })
  .strict();

export const SubmitCheckoutSchema = z
  .object({
    provider: ProviderSchema,
    trxId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/),
  })
  .strict();

export const ReceiverAccountSchema = z
  .object({
    provider: ProviderSchema,
    number: z.string().trim().min(5).max(32),
    label: z.string().trim().min(1).max(80),
    active: z.boolean().default(true),
    isDefault: z.boolean().default(false),
  })
  .refine((value) => !value.isDefault || value.active, {
    message: "An inactive receiver cannot be the default",
  })
  .strict();

export const WebhookSettingsSchema = z
  .object({
    url: HttpsUrlSchema,
    enabled: z.boolean(),
  })
  .strict();

export function normalizeAccountNumber(value: string): string {
  return value.replace(/[\s-]/g, "");
}

export function isSafePublicRedirectUrl(
  value: string,
  allowDevelopmentHttp = false,
): boolean {
  try {
    const url = new URL(value);
    const rawHostname = url.hostname.toLowerCase();
    const hostname = rawHostname.replace(/^\[|\]$/g, "");
    if (
      allowDevelopmentHttp &&
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(hostname)
    ) {
      return url.username.length === 0 && url.password.length === 0;
    }
    if (
      url.protocol !== "https:" ||
      url.username.length > 0 ||
      url.password.length > 0
    ) {
      return false;
    }

    if (
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".internal") ||
      hostname.endsWith(".test") ||
      hostname.endsWith(".example") ||
      isIP(hostname) !== 0 ||
      hostname === "127.0.0.1" ||
      hostname.startsWith("10.") ||
      hostname.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}
