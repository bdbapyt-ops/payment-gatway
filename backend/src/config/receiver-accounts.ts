import type {
  PaymentProvider,
  ReceiverAccountRegistry,
  ReceiverAccountResolution,
} from "../services/payment-matching.types.js";

export class ConfiguredReceiverAccountRegistry implements ReceiverAccountRegistry {
  constructor(
    private readonly accounts: Readonly<
      Record<PaymentProvider, readonly string[]>
    >,
  ) {}

  async resolve(
    merchantId: string,
    provider: PaymentProvider,
    receiverAccount: string | undefined,
  ): Promise<ReceiverAccountResolution> {
    if (merchantId.trim().length === 0) {
      return { kind: "unconfigured" };
    }
    const configured = this.accounts[provider];
    if (configured.length === 0) {
      return { kind: "unconfigured" };
    }

    if (receiverAccount !== undefined) {
      return configured.includes(receiverAccount)
        ? { kind: "resolved", receiverAccount }
        : { kind: "unrecognized" };
    }

    return configured.length === 1
      ? { kind: "resolved", receiverAccount: configured[0]! }
      : { kind: "ambiguous" };
  }
}

export function readReceiverAccounts(
  environment: NodeJS.ProcessEnv,
): ConfiguredReceiverAccountRegistry {
  return new ConfiguredReceiverAccountRegistry({
    BKASH: parseAccounts(environment.BKASH_RECEIVER_ACCOUNTS),
    NAGAD: parseAccounts(environment.NAGAD_RECEIVER_ACCOUNTS),
  });
}

function parseAccounts(value: string | undefined): readonly string[] {
  return [
    ...new Set(
      (value ?? "")
        .split(",")
        .map((account) => account.trim())
        .filter((account) => account.length > 0),
    ),
  ];
}
