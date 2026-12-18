# bKash & Nagad Money Received SMS Matching System

## 1. Product scope

The project processes configured incoming bKash/Nagad **Money Received** SMS
notifications and matches their minimum structured fields to pending checkout
payments. It does not integrate with merchant APIs, perform provider-side
transaction lookups, or claim that an SMS proves a payment.

An SMS can be spoofed, forwarded, edited, delayed, or duplicated.
`SMS_MATCHED` means an authorized device's structured candidate matched the
checkout's submitted provider/TRX ID, amount, and configured receiver. It must
never be described as `VERIFIED` or provider-confirmed.

## 2. Components

### Android

- Kotlin + Jetpack Compose pairing and device status UI.
- `SMS_RECEIVED` broadcast receiver with explicit consent and runtime
  `RECEIVE_SMS` permission checks. No permanent foreground service is used.
- Provider-specific parser, template validator, and local filter accept only
  enabled `MONEY_RECEIVED` templates.
- Room stores only structured eligible events, a stable event ID, and delivery
  status. It deduplicates provider/TRX pairs; no SMS body or unrelated message
  is stored or uploaded.
- WorkManager performs network-constrained uploads with exponential retry and
  a periodic queue drain/heartbeat, including after process recreation.
- Device tokens are encrypted with Android Keystore and signed requests use
  HTTPS.
- Production sender/template configuration is empty. Monitoring cannot be
  enabled until the owner supplies independently verified sender IDs and
  masked real samples, and the required policy review is complete.

### Backend

- Node.js + strict TypeScript + Express.
- Authenticate active paired devices with a revocable token and signed
  timestamped request.
- Validate the candidate schema, provider, approved sender/template version,
  amount, TRX ID, and merchant receiver account.
- Deduplicate by merchant/provider/normalized TRX ID and by stable event ID.
- Use Firestore transactions for candidate creation and single-use payment
  matching.
- Apply API rate limiting and deliver signed webhooks through the existing
  retry queue.

### Firebase

- Firestore stores structured accepted SMS transactions, payment requests,
  device records, receiver accounts, credentials, webhook deliveries, and
  audit events.
- Raw SMS bodies are not accepted or stored.
- Android and web clients do not write payment or audit records directly.
  Firestore rules deny client access; the backend Admin SDK is the access path.

### Merchant dashboard and hosted checkout

- React + TypeScript dashboard uses Firebase Authentication for merchant
  identity and the backend for protected data.
- The device view shows registration state, heartbeat, last accepted SMS
  event, last successful sync, and revocation action.
- Checkout stores a submitted provider and normalized TRX ID and polls the
  payment status. A successful atomic match is reflected by the existing
  checkout status endpoint.

## 3. Candidate data contract

The API accepts only structured fields: stable `eventId`, provider,
`eventType: "MONEY_RECEIVED"`, verified sender ID, amount in integer poisha,
currency, TRX ID, optional sender/receiver account numbers, SMS timestamp, and
approved parser/template version. The request schema is strict and does not
accept a raw message body or client-supplied device/merchant identity.

This contract describes field names only; it is not an SMS sample, payment
event, or provider-specific parsing pattern. Do not invent sender IDs or SMS
formats.

## 4. SMS filtering rules

Accept an event only when all conditions hold:

1. The user opted in and the Android SMS permission is granted.
2. The exact sender ID and provider-specific template version are enabled.
3. The parser identifies `MONEY_RECEIVED`.
4. Amount, TRX ID, timestamp, and optional account fields pass validation.

Ignore Send Money, Cash Out, Mobile Recharge, Payment Sent, OTP, personal SMS,
unknown senders, and unknown formats. Their message bodies must not be
uploaded, persisted, logged, or included in crash reports.

The production Android parser registry and backend approved-template
collection are not populated. Production parsing remains disabled until
masked real samples and independently confirmed sender IDs are reviewed.

## 5. Payment matching and duplicate protection

1. A registered Android device submits only structured candidate data.
2. Backend authentication establishes device/merchant identity; a client
   supplied `deviceId` alone is never authentication.
3. The backend validates the active approved sender/template and registered
   merchant receiver account.
4. The Firestore transaction key is SHA-256 of
   `{merchantId}:{provider}:{uppercased-trimmed-TRX-ID}`. A second hashed event
   key makes retries using the same event ID idempotent.
5. Checkout submission stores the selected provider and normalized TRX ID.
6. Candidate arrival matches only a pending payment with the same merchant,
   provider, submitted normalized TRX ID, exact amount, and configured
   receiver. Firestore atomically updates the payment and consumes the SMS
   transaction. If no submitted payment matches, the event remains available
   for a later checkout submission.
7. One SMS transaction cannot be assigned to multiple payments. A committed
   match queues the existing idempotent merchant webhook and is visible to the
   hosted checkout's status polling.

| Status | Meaning |
| --- | --- |
| `RECORDED` | Candidate stored and available; no order matched yet. |
| `SMS_MATCHED` | Candidate assigned to one pending checkout payment; not provider verification. |
| `PENDING_REVIEW` | Receiver or payment data needs review; payment is not marked paid. |
| `REJECTED` | Invalid, unauthenticated, unapproved, or mismatching input. |
| `DUPLICATE` | Provider/TRX ID or event ID already exists. |

This architecture has no `VERIFIED` or `PENDING_VERIFICATION` statuses.

## 6. Firestore collections

The implementation uses `sms_transactions`, `sms_event_ids`,
`payment_requests`, `merchant_devices`, `merchant_receiver_accounts`,
`merchant_sms_templates`, `webhook_deliveries`, and `audit_logs`.

All payment/order mutations run in Firestore transactions. Audit writes for
candidate acceptance and matching are recorded with their state changes.
`firestore.indexes.json` contains the composite candidate-to-checkout matching
indexes.

## 7. Security and reliability

- Provider API credentials are not used; provider verification is not claimed.
- Firebase Admin, device-token, pairing-code, and webhook secrets are
  server-only; never bundle them in Android or dashboard code.
- Device tokens are stored as hashes on the backend, encrypted with Android
  Keystore on-device, and revocable from the dashboard.
- Use HTTPS for deployed API traffic and signed device requests.
- Enforce least privilege on service accounts and Firestore access.
- Do not log SMS contents, account secrets, tokens, private keys, or full
  payment payloads.
- WorkManager retries network failures; Firestore keys make retry delivery
  idempotent.
- The rate limiter is process-local; use shared storage before multi-instance
  production deployment.

## 8. Production limits

Production parsing is blocked on owner-provided masked real Money Received
samples, independently verified sender IDs, template review, and Android/Google
Play permission/disclosure policy review. Firestore indexes must be deployed
and verified in the target Firebase project. No Firestore Emulator integration
or live-provider verification is claimed.
