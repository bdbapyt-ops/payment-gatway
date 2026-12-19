# Firestore Data Model

Firestore client rules in `firestore.rules` deny all reads and writes. The
backend uses Firebase Admin SDK and enforces merchant ownership in each
authenticated route. Document IDs and fields below describe the current
implementation; provider API verification is not part of this model.

## Collections

### `merchants/{merchantId}`

`merchantId` is the authenticated Firebase UID. Contains business and account
settings plus optional webhook configuration:

- `businessName`, `supportEmail`, `status`, `createdAt`, `updatedAt`
- `webhook.url`, `webhook.enabled`, `webhook.encryptedSecret`,
  `webhook.updatedAt`

Webhook signing secrets are encrypted with `WEBHOOK_SIGNING_SECRET`; plaintext
values are returned only once on creation or rotation.

### `merchant_api_keys/{keyId}`

- `merchantId`, `label`, `publicKey`, `secretHash`, `status`
- `createdAt`, `lastUsedAt`, and revocation metadata

Only the secret hash is stored. The secret is returned only during creation or
rotation.

### `merchant_devices/{deviceId}`

- `merchantId`, `deviceName`, `status`, `tokenHash`
- `pairingCodeHash`, pairing expiry/consumption metadata
- `createdAt`, `lastSeenAt`, and revocation metadata

Device and pairing tokens are stored as hashes. Candidate records derive
`merchantId` and `deviceId` from the authenticated token, never from a client
field.

### `merchant_receiver_accounts/{accountId}`

- `merchantId`, `provider` (`BKASH` or `NAGAD`), `number`, `normalizedNumber`
- `label`, `active`, `isDefault`, `createdAt`, `updatedAt`

Routes list and mutate only accounts owned by the authenticated merchant.
Numbers are shown only to that merchant and customers checking out against
that merchant's payment.

### `merchant_sms_templates/{templateId}`

Operator-controlled template approvals:

- `merchantId`, `provider`, `senderId`, `parserVersion`, `active`
- Approval/configuration metadata

Android parser versions are defined in the app and enabled after the owner
confirmed policy review. The dashboard can activate only the fixed reviewed
provider, sender ID, and parser-version combinations for each merchant.
Without an active record, the backend rejects candidate events.

### `payment_requests/{paymentId}`

- `merchantId`, `paymentId`, `orderId`
- `amountPoisha` (positive integer), `currency: "BDT"`
- `status`: `PENDING`, `SMS_MATCHED`, `PENDING_REVIEW`, `FAILED`, or
  `CANCELLED`
- `allowedProviders`, `receiverAccounts`
- on checkout submission: `submittedProvider`, `submittedTrxId`,
  `normalizedSubmittedTrxId`, `submittedAt`
- validated `successUrl`, `cancelUrl`, optional `webhookUrl`
- on match: `paymentTransactionId`, `matchedTrxId`, `matchedProvider`,
  `matchedAmountPoisha`, `matchedAt`, `paidAt`
- `createdAt`, `updatedAt`

The merchant API checks duplicate `{merchantId, orderId}` pairs. The amount
is immutable from the customer checkout.

### `sms_transactions/{transactionKey}`

`transactionKey` is SHA-256 of
`{merchantId}:{provider}:{uppercased-trimmed-TRX-ID}`.

- `merchantId`, `eventId`, `provider`, `eventType: "MONEY_RECEIVED"`
- `trxId`, `normalizedTrxId`, `amountPoisha`, `currency: "BDT"`
- `receiverAccount`, optional `senderAccount`, `senderId`
- `smsReceivedAt`, authenticated `deviceId`, `parserVersion`
- `status` (`AVAILABLE`, `SMS_MATCHED`, or `PENDING_REVIEW`),
  `verificationMethod: "SMS_TEMPLATE_VALIDATION"`
- `receivedAt` and `createdAt` server timestamps
- after match: `paymentId`, `orderId`, `consumed`, `consumedAt`

Raw SMS bodies and unrelated messages are not accepted or stored.
`SMS_MATCHED` does not mean provider-verified.

The merchant dashboard reports SMS transaction counts and amounts, and lists
only that merchant's SMS transactions received within the previous rolling
72 hours. Each document is scoped by `merchantId` in the shared collection;
Firestore does not need a separate database per merchant. The dashboard hides
expired records immediately. A Firestore TTL policy on `receivedAt` with a
72-hour offset deletes `sms_transactions` documents asynchronously, typically
within 24 hours after expiry. This does not delete `payment_requests` or the
minimal `sms_event_ids` idempotency records.

### `sms_event_ids/{eventKey}`

`eventKey` is SHA-256 of `{merchantId}:{eventId}` and makes retries using the
same client-generated event ID idempotent. Only the merchant ID, transaction
document ID, and server timestamp are stored.

### `webhook_deliveries/{deliveryId}`

Deterministic delivery ID derived from payment ID and event:

- `merchantId`, `paymentId`, `event`, `url`, `payload`
- `status`, `attempts`, `nextAttemptAt`, `sendingStartedAt`
- `lastAttemptAt`, `deliveredAt`, optional response status/error code

The worker claims deliveries transactionally, signs requests, uses the
delivery ID as the idempotency key, and applies bounded exponential retries.

### `api_request_logs/{requestId}` and `audit_logs/{auditId}`

Merchant-scoped operational records contain endpoint/method/status/timing or
actor/action/result metadata, plus server timestamps. They must not contain
API secrets, device tokens, private keys, or raw SMS content.

## Atomicity and indexes

- Candidate insertion checks active device ownership, duplicate transaction
  and event IDs, and any exactly submitted pending payment in one Firestore
  transaction. Matching also checks merchant, provider, submitted normalized
  TRX ID, exact amount, receiver account, and pending status.
- Payment matching writes the payment link and consumed state atomically.
- `firestore.indexes.json` includes the candidate-to-submitted-payment
  matching indexes as well as receiver/template lookups and dashboard logs.

Deploy current rules and indexes with the Firebase CLI from the repository
root. Validate index deployment and transaction behavior in a Firebase test
project/Firestore Emulator before production.
