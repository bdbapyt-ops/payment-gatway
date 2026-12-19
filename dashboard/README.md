# Merchant dashboard

Independent Vite + React + TypeScript merchant dashboard and hosted checkout. All application files, dependencies, and configuration are scoped to this `dashboard/` folder.

## Run locally

1. Copy `.env.example` to `.env.local`.
2. Set `VITE_API_BASE_URL` to the backend origin and fill in the Firebase web-app values. Keep the Firebase values blank until using an authorized project. These are client configuration values, not merchant/provider secrets.
3. Run `npm install`, `npm run dev`, `npm test`, or `npm run build` in this folder.

The backend must enable the appropriate CORS origin and validate Firebase ID tokens. Every `/api/v1/dashboard/*` call uses `Authorization: Bearer <idToken>`. Merchant-server payment creation uses `X-API-Key` and `X-API-Secret`. Hosted-checkout requests are payment-scoped and public; they do not send either credential.

## API contract implemented

The dashboard uses:

- `POST /api/v1/dashboard/bootstrap`
- `GET /api/v1/dashboard/overview`, `/transactions`, `/api-keys`, `/devices`, `/devices/pairing-codes`, `/receiver-accounts`, `/webhook`, and `/account`
- `GET /api/v1/dashboard/sms-templates`; `PUT /api/v1/dashboard/sms-templates/:templateId`
- `POST /api/v1/dashboard/api-keys`, `/api-keys/:id/revoke`, `/devices/pairing-codes`, and `/devices/:id/revoke`
- `DELETE /api/v1/dashboard/devices/:id` for permanently removing a revoked device
- `GET` and `POST /api/v1/dashboard/receiver-accounts`; `GET`, `PATCH`, and `DELETE /api/v1/dashboard/receiver-accounts/:id`
- `POST /api/v1/dashboard/api-keys/:id/regenerate`
- `PUT /api/v1/dashboard/webhook`; `PATCH /api/v1/dashboard/account`
- `GET /api/v1/checkout/:paymentId`, `POST /api/v1/checkout/:paymentId/submit`, and `GET /api/v1/checkout/:paymentId/status`
- `POST /api/v1/payment/create` for server-to-server payment creation

Receiver-account forms send `{ provider, number, label, active, isDefault }`, with `provider` set to `BKASH` or `NAGAD`. API-key creation sends `{ name }`; the list includes `label`, `id`, `status`, `createdAt`, and `lastUsedAt`. Create/regenerate responses return the API key and a one-time secret. Pairing-code GET returns `pairingCodes`; POST returns `pairingCode` and `expiresAt`. Payment methods are read from `overview.activePaymentMethods` when provided.

The Mobile Devices page creates a one-time pairing JSON that can be copied into the Android app. It also lets a merchant enable or disable only the fixed, reviewed Android parser versions for that merchant:

```json
{
  "version": 1,
  "apiBaseUrl": "https://your-backend.example",
  "pairingCode": "one-time-code"
}
```

The code expires after 10 minutes and can be used once. Keep it private and share it only with the intended device. The dashboard delete action is available only for revoked device records; active devices must be revoked first.
The backend template controls do not accept arbitrary sender IDs or parser versions. An active receiver account is still required for each provider.

Webhook PUT sends `{ url, enabled }` and includes `rotateSecret: true` only when requested. It never echoes `hasSigningSecret`; a returned `signingSecret` is shown once. Account PATCH sends only `{ businessName, supportEmail? }`, never merchant ID or status.

Checkout GET returns `{ paymentId, orderId, amountPoisha, currency, status, methods, merchantName, successUrl?, trxId?, provider? }`. The customer selects a provider and the page displays the corresponding receiver number; amount is displayed as `amountPoisha / 100` BDT. Submission sends `{ provider, trxId }`. Status is polled; `NOT_MATCHED` allows retry. On `SMS_MATCHED`, a success summary is shown and the customer must explicitly choose Continue. The only destination is the backend-provided `successUrl`.

## Credentials and integrations

The in-dashboard API Docs page includes Fetch, Node.js, PHP, Laravel, and React integration examples for `POST /api/v1/payment/create`. Never place merchant secrets, provider credentials, or privileged API keys in browser code or `VITE_*` variables. Keep payment creation and secret-bearing provider integrations on your server. Device pairing/heartbeat APIs are not for browser integrations.
