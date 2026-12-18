import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest, Agent } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { createWebhookSignature } from "../security/credentials.js";
import { decryptSecret } from "../security/secret-vault.js";
import { isSafePublicRedirectUrl } from "../domain/platform.js";

const WEBHOOK_DELIVERIES = "webhook_deliveries";
const MERCHANTS = "merchants";
const MAX_ATTEMPTS = 8;
const REQUEST_TIMEOUT_MS = 10_000;

export class WebhookDeliveryService {
  private running = false;

  constructor(
    private readonly firestore: Firestore,
    private readonly masterSecret: string,
  ) {}

  async dispatchDue(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const due = await this.firestore
        .collection(WEBHOOK_DELIVERIES)
        .where("status", "in", ["PENDING", "SENDING"])
        .limit(25)
        .get();
      let delivered = 0;
      for (const delivery of due.docs) {
        if (await this.dispatchOne(delivery.id)) delivered += 1;
      }
      return delivered;
    } finally {
      this.running = false;
    }
  }

  private async dispatchOne(deliveryId: string): Promise<boolean> {
    const ref = this.firestore.collection(WEBHOOK_DELIVERIES).doc(deliveryId);
    const claimed = await this.firestore.runTransaction(async (transaction) => {
      const delivery = await transaction.get(ref);
      if (!delivery.exists) return undefined;
      const status = delivery.get("status");
      if (status !== "PENDING" && status !== "SENDING") return undefined;
      const sendingStartedAt = delivery.get("sendingStartedAt");
      if (
        status === "SENDING" &&
        sendingStartedAt instanceof Timestamp &&
        sendingStartedAt.toMillis() > Date.now() - 60_000
      ) {
        return undefined;
      }
      const nextAttemptAt = delivery.get("nextAttemptAt");
      if (
        status === "PENDING" &&
        nextAttemptAt instanceof Timestamp &&
        nextAttemptAt.toMillis() > Date.now()
      ) {
        return undefined;
      }
      const attempts = Number(delivery.get("attempts") ?? 0);
      if (attempts >= MAX_ATTEMPTS) {
        transaction.update(ref, {
          status: "FAILED",
          lastError: "retry_limit_reached",
        });
        return undefined;
      }
      transaction.update(ref, {
        status: "SENDING",
        sendingStartedAt: Timestamp.now(),
      });
      return {
        merchantId: String(delivery.get("merchantId")),
        url: String(delivery.get("url")),
        event: String(delivery.get("event")),
        payload: delivery.get("payload") as Record<string, unknown>,
        attempts,
      };
    });
    if (!claimed) return false;

    const merchant = await this.firestore
      .collection(MERCHANTS)
      .doc(claimed.merchantId)
      .get();
    const webhook = merchant.get("webhook") as
      Record<string, unknown> | undefined;
    if (
      typeof webhook?.encryptedSecret !== "string" ||
      this.masterSecret.length < 32
    ) {
      await this.finishAttempt(
        ref,
        claimed.attempts + 1,
        false,
        undefined,
        "signing_secret_unavailable",
      );
      return false;
    }

    let secret: string;
    try {
      secret = decryptSecret(webhook.encryptedSecret, this.masterSecret);
    } catch {
      await this.finishAttempt(
        ref,
        claimed.attempts + 1,
        false,
        undefined,
        "signing_secret_unavailable",
      );
      return false;
    }

    try {
      const result = await sendWebhook(
        claimed.url,
        claimed.payload,
        deliveryId,
        claimed.event,
        secret,
      );
      await this.finishAttempt(
        ref,
        claimed.attempts + 1,
        result.ok,
        result.statusCode,
      );
      return result.ok;
    } catch {
      await this.finishAttempt(
        ref,
        claimed.attempts + 1,
        false,
        undefined,
        "delivery_failed",
      );
      return false;
    }
  }

  private async finishAttempt(
    ref: FirebaseFirestore.DocumentReference,
    attempts: number,
    success: boolean,
    statusCode?: number,
    errorCode?: string,
  ): Promise<void> {
    const failedPermanently = !success && attempts >= MAX_ATTEMPTS;
    const backoffMs = Math.min(
      60 * 60 * 1000,
      1000 * 2 ** Math.min(attempts, 12),
    );
    await ref.update({
      status: success ? "DELIVERED" : failedPermanently ? "FAILED" : "PENDING",
      attempts,
      ...(statusCode === undefined ? {} : { responseStatus: statusCode }),
      ...(errorCode === undefined ? {} : { lastError: errorCode }),
      ...(success ? { deliveredAt: Timestamp.now() } : {}),
      ...(!success && !failedPermanently
        ? { nextAttemptAt: Timestamp.fromMillis(Date.now() + backoffMs) }
        : {}),
      lastAttemptAt: Timestamp.now(),
    });
  }
}

async function sendWebhook(
  destination: string,
  payload: Record<string, unknown>,
  deliveryId: string,
  event: string,
  secret: string,
): Promise<{ readonly ok: boolean; readonly statusCode: number }> {
  if (!isSafePublicRedirectUrl(destination)) {
    throw new Error("Webhook destination is not allowed");
  }
  const url = new URL(destination);
  const addresses = await dnsLookup(url.hostname, {
    all: true,
    verbatim: true,
  });
  if (
    addresses.length === 0 ||
    addresses.some((item) => item.family !== 4 || !isPublicIpv4(item.address))
  ) {
    throw new Error("Webhook destination did not resolve only to public IPv4");
  }
  const publicAddresses = addresses;
  const address = publicAddresses[0];
  if (!address) throw new Error("Webhook destination did not resolve publicly");

  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createWebhookSignature(secret, timestamp, body);
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    if (typeof options === "object" && options.all) {
      callback(null, [{ address: address.address, family: 4 }]);
      return;
    }
    callback(null, address.address, 4);
  };
  const agent = new Agent({ keepAlive: false, lookup: pinnedLookup });

  return new Promise((resolve, reject) => {
    const request = httpsRequest(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        agent,
        servername: url.hostname,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "X-Payment-Event": event,
          "X-Payment-Signature": `t=${timestamp},v1=${signature}`,
          "Idempotency-Key": deliveryId,
        },
      },
      (response) => {
        response.resume();
        const statusCode = response.statusCode ?? 0;
        resolve({ ok: statusCode >= 200 && statusCode < 300, statusCode });
      },
    );
    request.setTimeout(REQUEST_TIMEOUT_MS, () => {
      request.destroy(new Error("Webhook request timed out"));
    });
    request.once("error", reject);
    request.end(body);
    request.once("close", () => agent.destroy());
  });
}

function isPublicIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const octets = address.split(".").map(Number);
  const [first, second] = octets;
  if (first === undefined || second === undefined) return false;
  return !(
    first === 0 ||
    first === 10 ||
    first === 127 ||
    first >= 224 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 192 && second === 0) ||
    (first === 198 && (second === 18 || second === 19)) ||
    (first === 198 && second === 51) ||
    (first === 203 && second === 0)
  );
}
