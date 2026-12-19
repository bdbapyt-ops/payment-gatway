import { createHash, randomBytes, randomUUID } from "node:crypto";
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import type { Auth } from "firebase-admin/auth";
import {
  FieldValue,
  Timestamp,
  type Firestore,
  type DocumentSnapshot,
} from "firebase-admin/firestore";
import { z } from "zod";
import {
  CreatePaymentSchema,
  ProviderSchema,
  ReceiverAccountSchema,
  SubmitCheckoutSchema,
  WebhookSettingsSchema,
  isSafePublicRedirectUrl,
  normalizeAccountNumber,
  type PlatformProvider,
} from "../domain/platform.js";
import {
  formatCandidateAcknowledgement,
  PaymentMatchingService,
} from "../services/payment-matching.service.js";
import {
  type ApprovedSmsTemplateRegistry,
  normalizeTrxId,
  type ReceiverAccountRegistry,
  SmsCandidateSchema,
} from "../services/payment-matching.types.js";
import { FirestorePaymentRepository } from "../repositories/firestore-payment.repository.js";
import {
  createApiCredentials,
  createOpaqueToken,
  hashApiSecret,
  hashOpaqueToken,
  verifyApiSecret,
  verifyDeviceRequestSignature,
} from "../security/credentials.js";
import { encryptSecret } from "../security/secret-vault.js";

const MERCHANTS = "merchants";
const API_KEYS = "merchant_api_keys";
const DEVICES = "merchant_devices";
const RECEIVER_ACCOUNTS = "merchant_receiver_accounts";
const TEMPLATES = "merchant_sms_templates";
const APPROVED_SMS_TEMPLATES = [
  {
    id: "bkash-money-received-v1",
    provider: "BKASH",
    senderId: "bKash",
    parserVersion: "bkash-money-received-v1",
  },
  {
    id: "nagad-money-received-v1",
    provider: "NAGAD",
    senderId: "NAGAD",
    parserVersion: "nagad-money-received-v1",
  },
] as const;
const PAYMENTS = "payment_requests";
const SMS_TRANSACTIONS = "sms_transactions";
const WEBHOOK_DELIVERIES = "webhook_deliveries";
const API_REQUEST_LOGS = "api_request_logs";
const AUDIT_LOGS = "audit_logs";
const DASHBOARD_SMS_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

const BootstrapSchema = z
  .object({ businessName: z.string().trim().min(1).max(120).optional() })
  .strict();
const ApiKeyCreateSchema = z
  .object({ name: z.string().trim().min(1).max(80).optional() })
  .strict();
const SmsTemplateUpdateSchema = z.object({ active: z.boolean() }).strict();
const PairingSchema = z
  .object({
    pairingCode: z.string().trim().min(16).max(128),
    deviceName: z.string().trim().min(1).max(80),
  })
  .strict();
const AccountSettingsSchema = z
  .object({
    businessName: z.string().trim().min(1).max(120),
    supportEmail: z.string().trim().email().max(254).optional(),
  })
  .strict();
const WebhookUpdateSchema = WebhookSettingsSchema.extend({
  rotateSecret: z.boolean().optional(),
}).strict();

export interface PlatformRouteDependencies {
  readonly firestore?: Firestore | undefined;
  readonly firebaseAuth?: Auth | undefined;
  readonly publicBaseUrl?: string | undefined;
  readonly pairingCodeSecret?: string | undefined;
  readonly webhookMasterSecret?: string | undefined;
  readonly allowDevelopmentHttp?: boolean | undefined;
}

type RawBodyRequest = Request & { rawBody?: Buffer };

export function createPlatformRouter(
  dependencies: PlatformRouteDependencies,
): express.Router {
  const router = express.Router();
  const firestore = dependencies.firestore;

  router.use(createRateLimiter());

  router.post("/api/v1/dashboard/bootstrap", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await authenticateDashboard(
      request,
      response,
      dependencies.firebaseAuth,
    );
    if (!merchantId) return;

    const input = BootstrapSchema.safeParse(request.body);
    if (!input.success) {
      return response.status(400).json({ error: "invalid_request" });
    }

    const merchantRef = firestore.collection(MERCHANTS).doc(merchantId);
    const merchant = {
      merchantId,
      businessName: input.data.businessName ?? "My business",
      status: "ACTIVE",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    const result = await firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(merchantRef);
      if (existing.exists) {
        return {
          created: false,
          data: existing.data() ?? {},
        };
      }
      transaction.create(merchantRef, merchant);
      return { created: true, data: merchant };
    });
    if (result.created) {
      await writeAudit(
        firestore,
        merchantId,
        "MERCHANT_REGISTERED",
        merchantId,
      );
    }
    return response
      .status(result.created ? 201 : 200)
      .json(publicMerchant(merchantId, result.data));
  });

  router.get("/api/v1/dashboard/overview", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;

    const snapshot = await firestore
      .collection(PAYMENTS)
      .where("merchantId", "==", merchantId)
      .get();
    const smsSnapshot = await getRecentSmsTransactions(firestore, merchantId);
    const payments = snapshot.docs.map((document) => document.data());
    const matched = payments.filter(
      (payment) => payment.status === "SMS_MATCHED",
    );
    const pending = payments.filter(
      (payment) =>
        payment.status === "PENDING" || payment.status === "PENDING_REVIEW",
    );
    const failed = payments.filter(
      (payment) =>
        payment.status === "FAILED" || payment.status === "CANCELLED",
    );
    const activeReceivers = await getDefaultReceivers(firestore, merchantId);

    return response.status(200).json({
      totalTransactions: payments.length,
      successfulPayments: matched.length,
      pendingPayments: pending.length,
      failedPayments: failed.length,
      totalMatchedAmountPoisha: matched.reduce(
        (total, payment) =>
          total +
          (typeof payment.amountPoisha === "number" ? payment.amountPoisha : 0),
        0,
      ),
      smsTransactionsLast3DaysCount: smsSnapshot.size,
      smsTransactionsLast3DaysAmountPoisha: sumSmsTransactionAmounts(
        smsSnapshot.docs,
      ),
      recentSmsTransactions: smsSnapshot.docs
        .slice(0, 10)
        .map(publicSmsTransaction),
      activePaymentMethods: Object.entries(activeReceivers).map(
        ([provider, number]) => ({ provider, number }),
      ),
      recentTransactions: snapshot.docs
        .sort(
          (left, right) =>
            timestampMillis(right.get("createdAt")) -
            timestampMillis(left.get("createdAt")),
        )
        .slice(0, 10)
        .map(publicSnapshot),
    });
  });

  router.get("/api/v1/dashboard/transactions", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;

    const snapshot = await firestore
      .collection(PAYMENTS)
      .where("merchantId", "==", merchantId)
      .get();
    const smsSnapshot = await getRecentSmsTransactions(firestore, merchantId);
    const records: Record<string, unknown>[] = snapshot.docs
      .sort(
        (left, right) =>
          timestampMillis(right.get("createdAt")) -
          timestampMillis(left.get("createdAt")),
      )
      .slice(0, 100)
      .map((document) => ({ kind: "PAYMENT", ...publicSnapshot(document) }));
    const smsRecords = smsSnapshot.docs.slice(0, 100).map(publicSmsTransaction);
    return response.status(200).json({
      transactions: [...records, ...smsRecords]
        .sort(
          (left, right) =>
            timestampMillis(right["createdAt"] ?? right["receivedAt"]) -
            timestampMillis(left["createdAt"] ?? left["receivedAt"]),
        )
        .slice(0, 100),
      smsTransactionsLast3Days: smsSnapshot.docs
        .slice(0, 100)
        .map(publicSmsTransaction),
      smsTransactionsLast3DaysCount: smsSnapshot.size,
      smsTransactionsLast3DaysAmountPoisha: sumSmsTransactionAmounts(
        smsSnapshot.docs,
      ),
    });
  });

  router.get("/api/v1/dashboard/api-keys", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const snapshot = await firestore
      .collection(API_KEYS)
      .where("merchantId", "==", merchantId)
      .get();
    return response.status(200).json({
      apiKeys: snapshot.docs.map((document) => {
        const safeData = document.data();
        delete safeData.secretHash;
        return { id: document.id, ...serializeData(safeData) };
      }),
    });
  });

  router.post("/api/v1/dashboard/api-keys", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const input = ApiKeyCreateSchema.safeParse(request.body);
    if (!input.success) {
      return response.status(400).json({ error: "invalid_api_key_request" });
    }
    const credentials = createApiCredentials();
    const apiKeyRef = firestore.collection(API_KEYS).doc(credentials.publicKey);
    await apiKeyRef.create({
      merchantId,
      secretHash: hashApiSecret(credentials.secret),
      status: "ACTIVE",
      label: input.data.name ?? "Website API key",
      createdAt: FieldValue.serverTimestamp(),
      lastUsedAt: null,
    });
    await writeAudit(firestore, merchantId, "API_KEY_CREATED", apiKeyRef.id);
    return response.status(201).json({
      apiKey: credentials.publicKey,
      secret: credentials.secret,
      warning: "The secret is shown once. Store it on your server only.",
    });
  });

  router.post(
    "/api/v1/dashboard/api-keys/:id/revoke",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const keyRef = firestore.collection(API_KEYS).doc(request.params.id);
      const key = await keyRef.get();
      if (!key.exists || key.get("merchantId") !== merchantId) {
        return response.status(404).json({ error: "api_key_not_found" });
      }
      await keyRef.update({
        status: "REVOKED",
        revokedAt: FieldValue.serverTimestamp(),
      });
      await writeAudit(firestore, merchantId, "API_KEY_REVOKED", keyRef.id);
      return response.status(204).end();
    },
  );

  router.post(
    "/api/v1/dashboard/api-keys/:id/regenerate",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const keyRef = firestore.collection(API_KEYS).doc(request.params.id);
      const key = await keyRef.get();
      if (
        !key.exists ||
        key.get("merchantId") !== merchantId ||
        key.get("status") !== "ACTIVE"
      ) {
        return response.status(404).json({ error: "api_key_not_found" });
      }
      const credentials = createApiCredentials();
      const secretHash = hashApiSecret(credentials.secret);
      await keyRef.update({
        secretHash,
        lastUsedAt: null,
        secretRegeneratedAt: FieldValue.serverTimestamp(),
      });
      await writeAudit(
        firestore,
        merchantId,
        "API_SECRET_REGENERATED",
        keyRef.id,
      );
      return response.status(200).json({
        apiKey: key.id,
        secret: credentials.secret,
        warning:
          "The new secret is shown once. Previous secret is now invalid.",
      });
    },
  );

  router.get("/api/v1/dashboard/sms-templates", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const snapshot = await firestore
      .collection(TEMPLATES)
      .where("merchantId", "==", merchantId)
      .get();
    return response.status(200).json({
      templates: APPROVED_SMS_TEMPLATES.map((template) => ({
        ...template,
        active: snapshot.docs.some(
          (document) =>
            document.get("provider") === template.provider &&
            document.get("senderId") === template.senderId &&
            document.get("parserVersion") === template.parserVersion &&
            document.get("active") === true,
        ),
      })),
    });
  });

  router.put(
    "/api/v1/dashboard/sms-templates/:templateId",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const template = APPROVED_SMS_TEMPLATES.find(
        (item) => item.id === request.params.templateId,
      );
      if (!template) {
        return response
          .status(404)
          .json({ error: "sms_template_not_supported" });
      }
      const input = SmsTemplateUpdateSchema.safeParse(request.body);
      if (!input.success) {
        return response
          .status(400)
          .json({ error: "invalid_sms_template_request" });
      }
      const matches = await firestore
        .collection(TEMPLATES)
        .where("merchantId", "==", merchantId)
        .where("provider", "==", template.provider)
        .where("senderId", "==", template.senderId)
        .where("parserVersion", "==", template.parserVersion)
        .get();
      const batch = firestore.batch();
      const now = FieldValue.serverTimestamp();
      if (matches.empty) {
        const documentId = createHash("sha256")
          .update(`${merchantId}:${template.id}`)
          .digest("hex");
        batch.set(firestore.collection(TEMPLATES).doc(documentId), {
          merchantId,
          provider: template.provider,
          senderId: template.senderId,
          parserVersion: template.parserVersion,
          active: input.data.active,
          createdAt: now,
          updatedAt: now,
        });
      } else {
        for (const document of matches.docs) {
          batch.set(
            document.ref,
            { active: input.data.active, updatedAt: now },
            { merge: true },
          );
        }
      }
      await batch.commit();
      await writeAudit(
        firestore,
        merchantId,
        input.data.active
          ? "SMS_TEMPLATE_ACTIVATED"
          : "SMS_TEMPLATE_DEACTIVATED",
        template.id,
      );
      return response.status(200).json({
        templateId: template.id,
        active: input.data.active,
      });
    },
  );

  router.get("/api/v1/dashboard/api-requests", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const logs = await firestore
      .collection(API_REQUEST_LOGS)
      .where("merchantId", "==", merchantId)
      .get();
    const recentLogs = logs.docs
      .sort(
        (left, right) =>
          timestampMillis(right.get("createdAt")) -
          timestampMillis(left.get("createdAt")),
      )
      .slice(0, 100);
    return response
      .status(200)
      .json({ requests: recentLogs.map(publicSnapshot) });
  });

  router.get("/api/v1/dashboard/payment-methods", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const receivers = await firestore
      .collection(RECEIVER_ACCOUNTS)
      .where("merchantId", "==", merchantId)
      .get();
    return response.status(200).json({
      paymentMethods: ProviderSchema.options.map((provider) => ({
        provider,
        active: receivers.docs.some(
          (document) =>
            document.get("provider") === provider &&
            document.get("active") === true,
        ),
      })),
    });
  });

  router.get("/api/v1/dashboard/devices", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const snapshot = await firestore
      .collection(DEVICES)
      .where("merchantId", "==", merchantId)
      .get();
    return response.status(200).json({
      devices: snapshot.docs.map((document) => {
        const safeData = document.data();
        delete safeData.tokenHash;
        delete safeData.pairingCodeHash;
        return { id: document.id, ...serializeData(safeData) };
      }),
    });
  });

  router.get(
    "/api/v1/dashboard/devices/pairing-codes",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const snapshot = await firestore
        .collection(DEVICES)
        .where("merchantId", "==", merchantId)
        .get();
      const pairingCodes = snapshot.docs
        .filter((document) => document.get("status") === "PAIRING")
        .map((document) => ({
          id: document.id,
          status: document.get("status"),
          pairingCodeExpiresAt: serializeData({
            pairingCodeExpiresAt: document.get("pairingCodeExpiresAt"),
          }).pairingCodeExpiresAt,
          createdAt: serializeData({
            createdAt: document.get("createdAt"),
          }).createdAt,
        }));
      return response.status(200).json({ pairingCodes });
    },
  );

  router.post(
    "/api/v1/dashboard/devices/pairing-codes",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const secret = dependencies.pairingCodeSecret;
      if (!secret || secret.length < 32) {
        return response.status(503).json({ error: "pairing_not_configured" });
      }
      const pairingCode = randomBytes(24).toString("base64url");
      const deviceRef = firestore.collection(DEVICES).doc(randomUUID());
      const expiresAt = Timestamp.fromMillis(Date.now() + 10 * 60 * 1000);
      await deviceRef.create({
        merchantId,
        deviceName: null,
        status: "PAIRING",
        pairingCodeHash: hashWithSecret(pairingCode, secret),
        pairingCodeExpiresAt: expiresAt,
        tokenHash: null,
        createdAt: FieldValue.serverTimestamp(),
      });
      await writeAudit(
        firestore,
        merchantId,
        "DEVICE_PAIRING_CODE_CREATED",
        deviceRef.id,
      );
      return response.status(201).json({
        pairingCode,
        expiresAt: expiresAt.toDate().toISOString(),
        warning: "The one-time pairing code is shown once.",
      });
    },
  );

  router.post(
    "/api/v1/dashboard/devices/:id/revoke",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const deviceRef = firestore.collection(DEVICES).doc(request.params.id);
      const device = await deviceRef.get();
      if (!device.exists || device.get("merchantId") !== merchantId) {
        return response.status(404).json({ error: "device_not_found" });
      }
      await deviceRef.update({
        status: "REVOKED",
        tokenHash: null,
        revokedAt: FieldValue.serverTimestamp(),
      });
      await writeAudit(firestore, merchantId, "DEVICE_REVOKED", deviceRef.id);
      return response.status(204).end();
    },
  );

  router.delete("/api/v1/dashboard/devices/:id", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const deviceRef = firestore.collection(DEVICES).doc(request.params.id);
    const device = await deviceRef.get();
    if (!device.exists || device.get("merchantId") !== merchantId) {
      return response.status(404).json({ error: "device_not_found" });
    }
    if (device.get("status") !== "REVOKED") {
      return response.status(409).json({ error: "device_must_be_revoked" });
    }
    await deviceRef.delete();
    await writeAudit(firestore, merchantId, "DEVICE_DELETED", deviceRef.id);
    return response.status(204).end();
  });

  router.get(
    "/api/v1/dashboard/receiver-accounts",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const snapshot = await firestore
        .collection(RECEIVER_ACCOUNTS)
        .where("merchantId", "==", merchantId)
        .get();
      return response
        .status(200)
        .json({ receiverAccounts: snapshot.docs.map(publicSnapshot) });
    },
  );

  router.get(
    "/api/v1/dashboard/receiver-accounts/:id",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const account = await firestore
        .collection(RECEIVER_ACCOUNTS)
        .doc(String(request.params.id))
        .get();
      if (!account.exists || account.get("merchantId") !== merchantId) {
        return response
          .status(404)
          .json({ error: "receiver_account_not_found" });
      }
      return response
        .status(200)
        .json({ receiverAccount: publicSnapshot(account) });
    },
  );

  router.post(
    "/api/v1/dashboard/receiver-accounts",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const input = ReceiverAccountSchema.safeParse(request.body);
      if (!input.success)
        return response.status(400).json({ error: "invalid_receiver_account" });
      const receiverId = randomUUID();
      const normalizedNumber = normalizeAccountNumber(input.data.number);
      const accounts = firestore.collection(RECEIVER_ACCOUNTS);
      const accountRef = accounts.doc(receiverId);
      const created = await firestore.runTransaction(async (transaction) => {
        const duplicates = await transaction.get(
          accounts
            .where("merchantId", "==", merchantId)
            .where("provider", "==", input.data.provider)
            .where("normalizedNumber", "==", normalizedNumber)
            .limit(1),
        );
        if (!duplicates.empty) return false;
        if (input.data.isDefault) {
          const currentDefaults = await transaction.get(
            accounts
              .where("merchantId", "==", merchantId)
              .where("provider", "==", input.data.provider)
              .where("isDefault", "==", true),
          );
          currentDefaults.docs.forEach((document) =>
            transaction.update(document.ref, { isDefault: false }),
          );
        }
        transaction.create(accountRef, {
          merchantId,
          ...input.data,
          normalizedNumber,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return true;
      });
      if (!created) {
        return response
          .status(409)
          .json({ error: "receiver_account_already_exists" });
      }
      await writeAudit(
        firestore,
        merchantId,
        "RECEIVER_ACCOUNT_CREATED",
        receiverId,
      );
      return response
        .status(201)
        .json({ receiverAccount: { id: receiverId, ...input.data } });
    },
  );

  router.patch(
    "/api/v1/dashboard/receiver-accounts/:id",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const input = ReceiverAccountSchema.partial()
        .strict()
        .safeParse(request.body);
      if (!input.success)
        return response.status(400).json({ error: "invalid_receiver_account" });
      const accountRef = firestore
        .collection(RECEIVER_ACCOUNTS)
        .doc(request.params.id);
      const account = await accountRef.get();
      if (!account.exists || account.get("merchantId") !== merchantId) {
        return response
          .status(404)
          .json({ error: "receiver_account_not_found" });
      }
      const updates = {
        ...input.data,
        ...(input.data.number === undefined
          ? {}
          : { normalizedNumber: normalizeAccountNumber(input.data.number) }),
        updatedAt: FieldValue.serverTimestamp(),
      };
      const updated = await firestore.runTransaction(async (transaction) => {
        const current = await transaction.get(accountRef);
        if (!current.exists || current.get("merchantId") !== merchantId) {
          return false;
        }
        const provider = input.data.provider ?? current.get("provider");
        if (typeof provider !== "string") return false;
        const nextActive = input.data.active ?? current.get("active") === true;
        const nextIsDefault =
          input.data.isDefault ?? current.get("isDefault") === true;
        if (nextIsDefault && !nextActive) return false;
        if (input.data.number !== undefined) {
          const duplicates = await transaction.get(
            firestore
              .collection(RECEIVER_ACCOUNTS)
              .where("merchantId", "==", merchantId)
              .where("provider", "==", provider)
              .where(
                "normalizedNumber",
                "==",
                normalizeAccountNumber(input.data.number),
              )
              .limit(1),
          );
          if (
            duplicates.docs.some((document) => document.id !== accountRef.id)
          ) {
            return false;
          }
        }
        if (nextIsDefault) {
          const currentDefaults = await transaction.get(
            firestore
              .collection(RECEIVER_ACCOUNTS)
              .where("merchantId", "==", merchantId)
              .where("provider", "==", provider)
              .where("isDefault", "==", true),
          );
          currentDefaults.docs
            .filter((document) => document.id !== accountRef.id)
            .forEach((document) =>
              transaction.update(document.ref, { isDefault: false }),
            );
        }
        transaction.update(accountRef, updates);
        return true;
      });
      if (!updated) {
        return response
          .status(409)
          .json({ error: "receiver_account_update_conflict" });
      }
      return response
        .status(200)
        .json({ receiverAccount: publicSnapshot(await accountRef.get()) });
    },
  );

  router.delete(
    "/api/v1/dashboard/receiver-accounts/:id",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const accountRef = firestore
        .collection(RECEIVER_ACCOUNTS)
        .doc(request.params.id);
      const account = await accountRef.get();
      if (!account.exists || account.get("merchantId") !== merchantId) {
        return response
          .status(404)
          .json({ error: "receiver_account_not_found" });
      }
      await accountRef.delete();
      await writeAudit(
        firestore,
        merchantId,
        "RECEIVER_ACCOUNT_DELETED",
        accountRef.id,
      );
      return response.status(204).end();
    },
  );

  router.get("/api/v1/dashboard/webhook", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const merchant = await firestore
      .collection(MERCHANTS)
      .doc(merchantId)
      .get();
    const webhook = merchant.get("webhook") as
      Record<string, unknown> | undefined;
    return response.status(200).json({
      url: typeof webhook?.url === "string" ? webhook.url : null,
      enabled: webhook?.enabled === true,
      hasSigningSecret: typeof webhook?.encryptedSecret === "string",
    });
  });

  router.get(
    "/api/v1/dashboard/webhook-deliveries",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = await getActiveDashboardMerchant(
        request,
        response,
        dependencies.firebaseAuth,
        firestore,
      );
      if (!merchantId) return;
      const deliveries = await firestore
        .collection(WEBHOOK_DELIVERIES)
        .where("merchantId", "==", merchantId)
        .get();
      const recentDeliveries = deliveries.docs
        .sort(
          (left, right) =>
            timestampMillis(right.get("createdAt")) -
            timestampMillis(left.get("createdAt")),
        )
        .slice(0, 100);
      return response
        .status(200)
        .json({ deliveries: recentDeliveries.map(publicSnapshot) });
    },
  );

  router.put("/api/v1/dashboard/webhook", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const input = WebhookUpdateSchema.safeParse(request.body);
    if (!input.success || !isSafePublicRedirectUrl(input.data.url)) {
      return response.status(400).json({ error: "invalid_webhook_url" });
    }
    const masterKey = dependencies.webhookMasterSecret;
    if (!masterKey || masterKey.length < 32) {
      return response
        .status(503)
        .json({ error: "webhook_signing_not_configured" });
    }
    const merchantRef = firestore.collection(MERCHANTS).doc(merchantId);
    const merchant = await merchantRef.get();
    const currentWebhook = merchant.get("webhook") as
      Record<string, unknown> | undefined;
    const shouldRotate =
      input.data.rotateSecret === true ||
      typeof currentWebhook?.encryptedSecret !== "string";
    const signingSecret = shouldRotate
      ? randomBytes(32).toString("base64url")
      : undefined;
    await merchantRef.set(
      {
        webhook: {
          url: input.data.url,
          enabled: input.data.enabled,
          ...(signingSecret === undefined
            ? {}
            : { encryptedSecret: encryptSecret(signingSecret, masterKey) }),
          updatedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    await writeAudit(
      firestore,
      merchantId,
      "WEBHOOK_SETTINGS_UPDATED",
      merchantId,
    );
    return response.status(200).json({
      url: input.data.url,
      enabled: input.data.enabled,
      ...(signingSecret === undefined ? {} : { signingSecret }),
    });
  });

  router.get("/api/v1/dashboard/account", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const merchant = await firestore
      .collection(MERCHANTS)
      .doc(merchantId)
      .get();
    return response
      .status(200)
      .json(publicMerchant(merchantId, merchant.data() ?? {}));
  });

  router.patch("/api/v1/dashboard/account", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const merchantId = await getActiveDashboardMerchant(
      request,
      response,
      dependencies.firebaseAuth,
      firestore,
    );
    if (!merchantId) return;
    const input = AccountSettingsSchema.safeParse(request.body);
    if (!input.success)
      return response.status(400).json({ error: "invalid_account_settings" });
    const merchantRef = firestore.collection(MERCHANTS).doc(merchantId);
    await merchantRef.set(
      { ...input.data, updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
    await writeAudit(
      firestore,
      merchantId,
      "MERCHANT_ACCOUNT_UPDATED",
      merchantId,
    );
    return response.status(200).json({ merchantId, ...input.data });
  });

  router.get("/api/v1/checkout/:paymentId", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const payment = await firestore
      .collection(PAYMENTS)
      .doc(String(request.params.paymentId))
      .get();
    if (!payment.exists)
      return response.status(404).json({ error: "payment_not_found" });
    const paymentData = payment.data() ?? {};
    const merchantId = paymentData.merchantId;
    if (typeof merchantId !== "string")
      return response.status(404).json({ error: "payment_not_found" });
    const merchant = await firestore
      .collection(MERCHANTS)
      .doc(merchantId)
      .get();
    const receivers = paymentData.receiverAccounts;
    return response.status(200).json({
      paymentId: payment.id,
      orderId: paymentData.orderId,
      amountPoisha: paymentData.amountPoisha,
      currency: paymentData.currency,
      status: paymentData.status,
      methods: ProviderSchema.options
        .filter((provider) => paymentData.allowedProviders?.includes(provider))
        .map((provider) => ({
          provider,
          receiverAccount:
            typeof receivers?.[provider] === "string"
              ? receivers[provider]
              : null,
        })),
      merchantName: merchant.get("businessName") ?? "Merchant",
      ...(paymentData.status === "SMS_MATCHED"
        ? {
            trxId: paymentData.matchedTrxId,
            provider: paymentData.matchedProvider,
          }
        : {}),
      ...(paymentData.status === "SMS_MATCHED" &&
      typeof paymentData.successUrl === "string"
        ? { successUrl: paymentData.successUrl }
        : {}),
    });
  });

  router.get(
    "/api/v1/checkout/:paymentId/status",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const payment = await firestore
        .collection(PAYMENTS)
        .doc(String(request.params.paymentId))
        .get();
      if (!payment.exists)
        return response.status(404).json({ error: "payment_not_found" });
      const data = payment.data() ?? {};
      return response.status(200).json({
        paymentId: payment.id,
        status: data.status,
        amountPoisha: data.amountPoisha,
        orderId: data.orderId,
        ...(data.status === "SMS_MATCHED"
          ? {
              trxId: data.matchedTrxId,
              provider: data.matchedProvider,
            }
          : {}),
        ...(data.status === "SMS_MATCHED" && typeof data.successUrl === "string"
          ? { successUrl: data.successUrl }
          : {}),
      });
    },
  );

  router.post(
    "/api/v1/checkout/:paymentId/submit",
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const input = SubmitCheckoutSchema.safeParse(request.body);
      if (!input.success)
        return response
          .status(400)
          .json({ error: "invalid_payment_reference" });
      const payment = await firestore
        .collection(PAYMENTS)
        .doc(String(request.params.paymentId))
        .get();
      if (!payment.exists)
        return response.status(404).json({ error: "payment_not_found" });
      const paymentData = payment.data() ?? {};
      if (paymentData.status !== "PENDING") {
        return response
          .status(409)
          .json({ error: "payment_not_pending", status: paymentData.status });
      }
      if (
        !Array.isArray(paymentData.allowedProviders) ||
        !paymentData.allowedProviders.includes(input.data.provider)
      ) {
        return response
          .status(400)
          .json({ error: "payment_method_not_available" });
      }
      const submitted = await firestore.runTransaction(async (transaction) => {
        const current = await transaction.get(payment.ref);
        if (
          !current.exists ||
          current.get("status") !== "PENDING" ||
          current.get("merchantId") !== paymentData.merchantId
        ) {
          return false;
        }
        transaction.update(payment.ref, {
          submittedProvider: input.data.provider,
          submittedTrxId: input.data.trxId,
          normalizedSubmittedTrxId: normalizeTrxId(input.data.trxId),
          submittedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return true;
      });
      if (!submitted) {
        return response.status(409).json({ error: "payment_not_pending" });
      }
      const matcher = new PaymentMatchingService(
        {
          isApprovedCandidate: async () => false,
        } satisfies ApprovedSmsTemplateRegistry,
        {
          resolve: async () => ({ kind: "unconfigured" }),
        } satisfies ReceiverAccountRegistry,
        new FirestorePaymentRepository(firestore),
      );
      const result = await matcher.matchPaymentReference(
        String(paymentData.merchantId),
        payment.id,
        input.data.provider,
        input.data.trxId,
      );
      if (
        result.status === "REJECTED" &&
        result.reason === "reference_not_found"
      ) {
        return response.status(202).json({
          status: "PENDING",
          message: "No matching SMS has arrived yet.",
        });
      }
      if (
        result.status === "SMS_MATCHED" ||
        result.status === "PENDING_REVIEW"
      ) {
        const latestPayment = await payment.ref.get();
        const latestData = latestPayment.data() ?? {};
        await enqueueWebhook(
          firestore,
          String(paymentData.merchantId),
          payment.id,
          result.status === "SMS_MATCHED"
            ? "payment.sms_matched"
            : "payment.pending_review",
          latestData,
        );
        return response
          .status(200)
          .json({ status: result.status, paymentId: payment.id });
      }
      return response.status(200).json({
        status: "NOT_MATCHED",
        message: "Transaction did not match. You may retry.",
      });
    },
  );

  router.post("/api/v1/mobile/pair", async (request, response) => {
    if (!firestore) return serviceUnavailable(response);
    const input = PairingSchema.safeParse(request.body);
    if (!input.success)
      return response.status(400).json({ error: "invalid_pairing_request" });
    const pairingSecret = dependencies.pairingCodeSecret;
    if (!pairingSecret || pairingSecret.length < 32) {
      return response.status(503).json({ error: "pairing_not_configured" });
    }
    const pairingCodeHash = hashWithSecret(
      input.data.pairingCode,
      pairingSecret,
    );
    const matches = await firestore
      .collection(DEVICES)
      .where("pairingCodeHash", "==", pairingCodeHash)
      .limit(1)
      .get();
    const pairingDoc = matches.docs[0];
    if (!pairingDoc)
      return response
        .status(401)
        .json({ error: "pairing_code_invalid_or_used" });
    const token = createOpaqueToken("device");
    const tokenHash = hashOpaqueToken(token);
    const deviceRef = pairingDoc.ref;
    const paired = await firestore.runTransaction(async (transaction) => {
      const current = await transaction.get(deviceRef);
      const expiresAt = current.get("pairingCodeExpiresAt");
      if (
        !current.exists ||
        current.get("status") !== "PAIRING" ||
        !(expiresAt instanceof Timestamp) ||
        expiresAt.toMillis() < Date.now()
      ) {
        return false;
      }
      transaction.update(deviceRef, {
        deviceName: input.data.deviceName,
        status: "ACTIVE",
        tokenHash,
        pairingCodeHash: FieldValue.delete(),
        pairingCodeExpiresAt: FieldValue.delete(),
        pairedAt: FieldValue.serverTimestamp(),
        lastSeenAt: FieldValue.serverTimestamp(),
      });
      return true;
    });
    if (!paired)
      return response
        .status(401)
        .json({ error: "pairing_code_expired_or_used" });
    return response
      .status(201)
      .json({ deviceId: deviceRef.id, deviceToken: token });
  });

  router.post(
    "/api/v1/mobile/heartbeat",
    requireDeviceAuth(dependencies),
    async (_request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const deviceId = String(response.locals.deviceId);
      await firestore.collection(DEVICES).doc(deviceId).update({
        lastSeenAt: FieldValue.serverTimestamp(),
        lastHeartbeatAt: FieldValue.serverTimestamp(),
      });
      return response.status(200).json({ status: "connected" });
    },
  );

  router.post(
    "/api/v1/mobile/transactions",
    requireDeviceAuth(dependencies),
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const input = SmsCandidateSchema.safeParse(request.body);
      if (!input.success)
        return response
          .status(400)
          .json({ status: "REJECTED", reason: "invalid_candidate" });
      const device = {
        deviceId: String(response.locals.deviceId),
        merchantId: String(response.locals.merchantId),
      };
      const templates: ApprovedSmsTemplateRegistry = {
        isApprovedCandidate: async (merchantId, candidate) => {
          const allowed = await firestore
            .collection(TEMPLATES)
            .where("merchantId", "==", merchantId)
            .where("provider", "==", candidate.provider)
            .where("senderId", "==", candidate.senderId)
            .where("parserVersion", "==", candidate.parserVersion)
            .where("active", "==", true)
            .limit(1)
            .get();
          return !allowed.empty;
        },
      };
      const receiverAccounts: ReceiverAccountRegistry = {
        resolve: async (merchantId, provider, receiverAccount) => {
          const accountsSnapshot = await firestore
            .collection(RECEIVER_ACCOUNTS)
            .where("merchantId", "==", merchantId)
            .where("provider", "==", provider)
            .where("active", "==", true)
            .get();
          const accounts = accountsSnapshot.docs
            .map((document) => ({
              number: document.get("number"),
              normalizedNumber: document.get("normalizedNumber"),
            }))
            .filter((account) => typeof account.number === "string");
          if (accounts.length === 0) return { kind: "unconfigured" as const };
          if (receiverAccount !== undefined) {
            const found = accounts.find(
              (account) =>
                account.normalizedNumber ===
                normalizeAccountNumber(receiverAccount),
            );
            return found
              ? {
                  kind: "resolved" as const,
                  receiverAccount: found.number as string,
                }
              : { kind: "unrecognized" as const };
          }
          if (accounts.length === 1) {
            return {
              kind: "resolved" as const,
              receiverAccount: accounts[0]!.number as string,
            };
          }
          return { kind: "ambiguous" as const };
        },
      };
      const matcher = new PaymentMatchingService(
        templates,
        receiverAccounts,
        new FirestorePaymentRepository(firestore),
      );
      const result = await matcher.recordCandidate(input.data, device);
      if (
        result.status === "RECORDED" ||
        result.status === "SMS_MATCHED" ||
        result.status === "DUPLICATE"
      ) {
        await firestore.collection(DEVICES).doc(device.deviceId).update({
          lastSeenAt: FieldValue.serverTimestamp(),
          lastSmsEventReceivedAt: FieldValue.serverTimestamp(),
          lastSuccessfulApiSyncAt: FieldValue.serverTimestamp(),
        });
      }
      if (
        (result.status === "SMS_MATCHED" || result.status === "DUPLICATE") &&
        result.paymentId
      ) {
        const payment = await firestore
          .collection(PAYMENTS)
          .doc(result.paymentId)
          .get();
        if (payment.exists) {
          await enqueueWebhook(
            firestore,
            device.merchantId,
            payment.id,
            "payment.sms_matched",
            payment.data() ?? {},
          );
        }
      }
      const acknowledgement = formatCandidateAcknowledgement(
        input.data.eventId,
        result,
      );
      return response
        .status(acknowledgement.httpStatus)
        .json(acknowledgement.body);
    },
  );

  router.post(
    "/api/v1/payment/create",
    requireMerchantApiAuth(dependencies),
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const merchantId = String(response.locals.merchantId);
      const input = CreatePaymentSchema.safeParse(request.body);
      if (!input.success)
        return response
          .status(400)
          .json({ success: false, error: "invalid_payment_request" });
      const publicBaseUrl = dependencies.publicBaseUrl?.trim();
      if (
        !publicBaseUrl ||
        !isSafePublicRedirectUrl(
          publicBaseUrl,
          dependencies.allowDevelopmentHttp === true,
        )
      ) {
        return response
          .status(503)
          .json({ success: false, error: "checkout_url_not_configured" });
      }
      if (
        !isSafePublicRedirectUrl(input.data.success_url) ||
        !isSafePublicRedirectUrl(input.data.cancel_url)
      ) {
        return response
          .status(400)
          .json({ success: false, error: "callback_url_not_allowed" });
      }
      if (
        input.data.webhook_url &&
        !isSafePublicRedirectUrl(input.data.webhook_url)
      ) {
        return response
          .status(400)
          .json({ success: false, error: "webhook_url_not_allowed" });
      }
      const merchant = await firestore
        .collection(MERCHANTS)
        .doc(merchantId)
        .get();
      const webhook = merchant.get("webhook") as
        Record<string, unknown> | undefined;
      if (
        (input.data.webhook_url || webhook?.enabled === true) &&
        (typeof webhook?.encryptedSecret !== "string" ||
          !dependencies.webhookMasterSecret ||
          dependencies.webhookMasterSecret.length < 32)
      ) {
        return response.status(409).json({
          success: false,
          error: "webhook_signing_secret_not_configured",
        });
      }
      const receiverAccounts = await getDefaultReceivers(firestore, merchantId);
      const allowedProviders = Object.keys(
        receiverAccounts,
      ) as PlatformProvider[];
      if (allowedProviders.length === 0) {
        return response
          .status(409)
          .json({ success: false, error: "no_active_payment_methods" });
      }

      const paymentId = randomUUID();
      const paymentRef = firestore.collection(PAYMENTS).doc(paymentId);
      const paymentData = {
        merchantId,
        paymentId,
        orderId: input.data.order_id,
        amountPoisha: input.data.amount,
        currency: input.data.currency,
        status: "PENDING",
        allowedProviders,
        receiverAccounts,
        successUrl: input.data.success_url,
        cancelUrl: input.data.cancel_url,
        ...(input.data.webhook_url === undefined
          ? {}
          : { webhookUrl: input.data.webhook_url }),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      const paymentCollection = firestore.collection(PAYMENTS);
      const created = await firestore.runTransaction(async (transaction) => {
        const duplicateOrder = await transaction.get(
          paymentCollection
            .where("merchantId", "==", merchantId)
            .where("orderId", "==", input.data.order_id)
            .limit(1),
        );
        if (!duplicateOrder.empty) return false;
        transaction.create(paymentRef, paymentData);
        return true;
      });
      if (!created) {
        return response
          .status(409)
          .json({ success: false, error: "duplicate_order_id" });
      }
      await enqueueWebhook(
        firestore,
        merchantId,
        paymentId,
        "payment.created",
        paymentData,
      );
      await writeAudit(firestore, merchantId, "PAYMENT_CREATED", paymentId);
      return response.status(201).json({
        success: true,
        payment_id: paymentId,
        checkout_url: `${publicBaseUrl.replace(/\/+$/, "")}/checkout/${paymentId}`,
      });
    },
  );

  router.get(
    "/api/v1/payment/status/:paymentId",
    requireMerchantApiAuth(dependencies),
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const payment = await firestore
        .collection(PAYMENTS)
        .doc(String(request.params.paymentId))
        .get();
      if (
        !payment.exists ||
        payment.get("merchantId") !== response.locals.merchantId
      ) {
        return response
          .status(404)
          .json({ success: false, error: "payment_not_found" });
      }
      const data = payment.data() ?? {};
      return response.status(200).json({
        success: true,
        payment_id: payment.id,
        status: data.status,
        amount: data.amountPoisha,
        currency: data.currency,
        order_id: data.orderId,
      });
    },
  );

  router.post(
    "/api/v1/payment/cancel",
    requireMerchantApiAuth(dependencies),
    async (request, response) => {
      if (!firestore) return serviceUnavailable(response);
      const body = z
        .object({ payment_id: z.string().uuid() })
        .strict()
        .safeParse(request.body);
      if (!body.success)
        return response
          .status(400)
          .json({ success: false, error: "invalid_payment_id" });
      const paymentRef = firestore
        .collection(PAYMENTS)
        .doc(body.data.payment_id);
      const merchantId = String(response.locals.merchantId);
      const cancelled = await firestore.runTransaction(async (transaction) => {
        const payment = await transaction.get(paymentRef);
        if (!payment.exists || payment.get("merchantId") !== merchantId) {
          return "not_found";
        }
        if (payment.get("status") !== "PENDING") return "not_cancellable";
        transaction.update(paymentRef, {
          status: "CANCELLED",
          updatedAt: FieldValue.serverTimestamp(),
        });
        return "cancelled";
      });
      if (cancelled === "not_found") {
        return response
          .status(404)
          .json({ success: false, error: "payment_not_found" });
      }
      if (cancelled !== "cancelled") {
        return response
          .status(409)
          .json({ success: false, error: "payment_not_cancellable" });
      }
      const payment = await paymentRef.get();
      await enqueueWebhook(
        firestore,
        merchantId,
        paymentRef.id,
        "payment.failed",
        { ...(payment.data() ?? {}), status: "CANCELLED" },
      );
      await writeAudit(
        firestore,
        merchantId,
        "PAYMENT_CANCELLED",
        paymentRef.id,
      );
      return response.status(200).json({
        success: true,
        payment_id: paymentRef.id,
        status: "CANCELLED",
      });
    },
  );

  return router;
}

function requireMerchantApiAuth(
  dependencies: PlatformRouteDependencies,
): RequestHandler {
  return async (request, response, next: NextFunction) => {
    const firestore = dependencies.firestore;
    if (!firestore) return serviceUnavailable(response);
    const publicKey = request.header("X-API-Key");
    const secret = request.header("X-API-Secret");
    if (!publicKey || !secret)
      return response.status(401).json({ error: "api_credentials_required" });
    const key = await firestore.collection(API_KEYS).doc(publicKey).get();
    if (
      !key.exists ||
      key.get("status") !== "ACTIVE" ||
      typeof key.get("secretHash") !== "string" ||
      !verifyApiSecret(secret, String(key.get("secretHash")))
    ) {
      return response.status(401).json({ error: "api_credentials_invalid" });
    }
    const merchantId = key.get("merchantId");
    if (typeof merchantId !== "string")
      return response.status(401).json({ error: "api_credentials_invalid" });
    const merchant = await firestore
      .collection(MERCHANTS)
      .doc(merchantId)
      .get();
    if (!merchant.exists || merchant.get("status") !== "ACTIVE") {
      return response.status(403).json({ error: "merchant_inactive" });
    }
    response.locals.merchantId = merchantId;
    response.locals.apiKeyId = key.id;
    await key.ref.update({ lastUsedAt: FieldValue.serverTimestamp() });
    await firestore.collection(API_REQUEST_LOGS).add({
      merchantId,
      apiKeyId: key.id,
      method: request.method,
      path: request.path,
      createdAt: FieldValue.serverTimestamp(),
    });
    return next();
  };
}

function requireDeviceAuth(
  dependencies: PlatformRouteDependencies,
): RequestHandler {
  return async (request, response, next: NextFunction) => {
    const firestore = dependencies.firestore;
    if (!firestore) return serviceUnavailable(response);
    const authorization = request.header("Authorization") ?? "";
    const token = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    const timestamp = request.header("X-Request-Timestamp");
    const signature = request.header("X-Request-Signature");
    if (!token || !timestamp || !signature || !/^\d{10,13}$/.test(timestamp)) {
      return response
        .status(401)
        .json({ error: "device_authentication_required" });
    }
    const timestampNumber = Number(timestamp);
    const timestampMillis =
      timestamp.length === 10 ? timestampNumber * 1000 : timestampNumber;
    if (Math.abs(Date.now() - timestampMillis) > 5 * 60 * 1000) {
      return response.status(401).json({ error: "device_request_expired" });
    }
    const rawBody = (request as RawBodyRequest).rawBody;
    if (
      !rawBody ||
      !verifyDeviceRequestSignature(token, timestamp, rawBody, signature)
    ) {
      return response.status(401).json({ error: "device_signature_invalid" });
    }
    const tokenHash = hashOpaqueToken(token);
    const matches = await firestore
      .collection(DEVICES)
      .where("tokenHash", "==", tokenHash)
      .limit(1)
      .get();
    const device = matches.docs[0];
    if (!device || device.get("status") !== "ACTIVE")
      return response
        .status(401)
        .json({ error: "device_token_revoked_or_invalid" });
    const merchantId = device.get("merchantId");
    if (typeof merchantId !== "string")
      return response.status(401).json({ error: "device_not_registered" });
    const merchant = await firestore
      .collection(MERCHANTS)
      .doc(merchantId)
      .get();
    if (!merchant.exists || merchant.get("status") !== "ACTIVE") {
      return response.status(403).json({ error: "merchant_inactive" });
    }
    response.locals.deviceId = device.id;
    response.locals.merchantId = merchantId;
    return next();
  };
}

async function authenticateDashboard(
  request: Request,
  response: Response,
  auth: Auth | undefined,
): Promise<string | undefined> {
  if (!auth) {
    serviceUnavailable(response);
    return undefined;
  }
  const authorization = request.header("Authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  if (!token) {
    response.status(401).json({ error: "firebase_auth_required" });
    return undefined;
  }
  try {
    const decoded = await auth.verifyIdToken(token);
    return decoded.uid;
  } catch {
    response.status(401).json({ error: "firebase_auth_invalid" });
    return undefined;
  }
}

async function getActiveDashboardMerchant(
  request: Request,
  response: Response,
  auth: Auth | undefined,
  firestore: Firestore,
): Promise<string | undefined> {
  const merchantId = await authenticateDashboard(request, response, auth);
  if (!merchantId) return undefined;
  const merchant = await firestore.collection(MERCHANTS).doc(merchantId).get();
  if (!merchant.exists || merchant.get("status") !== "ACTIVE") {
    response.status(403).json({ error: "merchant_account_not_active" });
    return undefined;
  }
  return merchantId;
}

async function getDefaultReceivers(
  firestore: Firestore,
  merchantId: string,
): Promise<Partial<Record<PlatformProvider, string>>> {
  const snapshot = await firestore
    .collection(RECEIVER_ACCOUNTS)
    .where("merchantId", "==", merchantId)
    .where("active", "==", true)
    .get();
  const selected: Partial<Record<PlatformProvider, string>> = {};
  for (const provider of ProviderSchema.options) {
    const active = snapshot.docs.filter(
      (document) => document.get("provider") === provider,
    );
    const defaults = active.filter(
      (document) => document.get("isDefault") === true,
    );
    const account =
      defaults.length === 1
        ? defaults[0]
        : active.length === 1
          ? active[0]
          : undefined;
    if (account && typeof account.get("number") === "string") {
      selected[provider] = account.get("number") as string;
    }
  }
  return selected;
}

async function getRecentSmsTransactions(
  firestore: Firestore,
  merchantId: string,
) {
  const cutoff = Date.now() - DASHBOARD_SMS_WINDOW_MS;
  const snapshot = await firestore
    .collection(SMS_TRANSACTIONS)
    .where("merchantId", "==", merchantId)
    .get();
  const docs = snapshot.docs
    .filter((document) => timestampMillis(document.get("receivedAt")) >= cutoff)
    .sort(
      (left, right) =>
        timestampMillis(right.get("receivedAt")) -
        timestampMillis(left.get("receivedAt")),
    );
  return { docs, size: docs.length };
}

function sumSmsTransactionAmounts(documents: DocumentSnapshot[]): number {
  return documents.reduce((total, document) => {
    const amount = document.get("amountPoisha");
    return typeof amount === "number" &&
      Number.isSafeInteger(amount) &&
      amount >= 0
      ? total + amount
      : total;
  }, 0);
}

async function enqueueWebhook(
  firestore: Firestore,
  merchantId: string,
  paymentId: string,
  event: string,
  paymentData: FirebaseFirestore.DocumentData,
): Promise<void> {
  const merchant = await firestore.collection(MERCHANTS).doc(merchantId).get();
  const webhook = merchant.get("webhook") as
    Record<string, unknown> | undefined;
  if (typeof webhook?.encryptedSecret !== "string") return;
  const url =
    typeof paymentData.webhookUrl === "string"
      ? paymentData.webhookUrl
      : webhook?.enabled === true && typeof webhook.url === "string"
        ? webhook.url
        : undefined;
  if (!url || !isSafePublicRedirectUrl(url)) return;
  const deliveryId = createHash("sha256")
    .update(`${paymentId}:${event}`)
    .digest("hex");
  const deliveryRef = firestore.collection(WEBHOOK_DELIVERIES).doc(deliveryId);
  await firestore.runTransaction(async (transaction) => {
    const existing = await transaction.get(deliveryRef);
    if (existing.exists) return;
    transaction.create(deliveryRef, {
      merchantId,
      paymentId,
      event,
      url,
      payload: {
        id: deliveryId,
        event,
        createdAt: new Date().toISOString(),
        data: {
          payment_id: paymentId,
          order_id: paymentData.orderId,
          amount: paymentData.amountPoisha,
          currency: paymentData.currency,
          status: paymentData.status,
        },
      },
      status: "PENDING",
      attempts: 0,
      nextAttemptAt: FieldValue.serverTimestamp(),
      createdAt: FieldValue.serverTimestamp(),
    });
  });
}

function createRateLimiter(): RequestHandler {
  const requests = new Map<string, { count: number; resetAt: number }>();
  const windowMs = 60_000;
  const limit = 120;
  return (request, response, next: NextFunction) => {
    const now = Date.now();
    const key = request.ip || "unknown";
    let bucket = requests.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (!bucket && requests.size >= 10_000) {
        for (const [ip, item] of requests) {
          if (item.resetAt <= now) requests.delete(ip);
        }
        if (requests.size >= 10_000) {
          return response.status(429).json({ error: "rate_limit_capacity" });
        }
      }
      bucket = { count: 0, resetAt: now + windowMs };
      requests.set(key, bucket);
    }
    bucket.count += 1;
    if (requests.size > 10_000) {
      for (const [ip, item] of requests) {
        if (item.resetAt <= now) requests.delete(ip);
      }
    }
    response.setHeader("RateLimit-Limit", String(limit));
    response.setHeader(
      "RateLimit-Remaining",
      String(Math.max(0, limit - bucket.count)),
    );
    if (bucket.count > limit) {
      return response.status(429).json({ error: "rate_limit_exceeded" });
    }
    return next();
  };
}

async function writeAudit(
  firestore: Firestore,
  merchantId: string,
  action: string,
  targetId: string,
): Promise<void> {
  await firestore.collection(AUDIT_LOGS).add({
    merchantId,
    action,
    targetId,
    createdAt: FieldValue.serverTimestamp(),
  });
}

function publicMerchant(merchantId: string, value: Record<string, unknown>) {
  return {
    merchantId,
    businessName: value.businessName,
    status: value.status,
    supportEmail: value.supportEmail,
  };
}

function publicSnapshot(
  document: DocumentSnapshot,
): Record<string, unknown> & { readonly id: string } {
  return { id: document.id, ...serializeData(document.data() ?? {}) };
}

function publicSmsTransaction(
  document: DocumentSnapshot,
): Record<string, unknown> & { readonly id: string } {
  const timestamps = serializeData({
    receivedAt: document.get("receivedAt"),
    smsReceivedAt: document.get("smsReceivedAt"),
  });
  return {
    id: document.id,
    kind: "SMS_CANDIDATE",
    provider: document.get("provider"),
    amountPoisha: document.get("amountPoisha"),
    currency: document.get("currency"),
    trxId: document.get("trxId"),
    senderAccount: document.get("senderAccount") ?? null,
    receiverAccount: document.get("receiverAccount") ?? null,
    status: document.get("status"),
    receivedAt: timestamps.receivedAt,
    smsReceivedAt: timestamps.smsReceivedAt,
  };
}

function serializeData(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      value instanceof Timestamp ? value.toDate().toISOString() : value,
    ]),
  );
}

function timestampMillis(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof value !== "string") return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function hashWithSecret(value: string, secret: string): string {
  return createHash("sha256")
    .update(secret, "utf8")
    .update(".", "utf8")
    .update(value, "utf8")
    .digest("hex");
}

function serviceUnavailable(response: Response): void {
  response.status(503).json({ error: "service_not_configured" });
}
