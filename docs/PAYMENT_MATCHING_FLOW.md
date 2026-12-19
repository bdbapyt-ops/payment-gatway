# SMS Candidate and Order Matching Flow

## Trust boundary

An SMS is untrusted evidence. It may be spoofed, forwarded, edited, delayed,
or duplicated. `SMS_MATCHED` means only that a structured candidate from an
authorized device matched a checkout submission and payment request. It is not
confirmation from bKash or Nagad and must never be presented as provider-side
verification.

Android has strict parsers for the owner-provided bKash and Nagad
Money Received formats, using the exact sender labels `bKash` and `NAGAD`.
Both templates are enabled in the app after the owner confirmed policy review.
Runtime permission and app consent are still required. Corresponding
merchant-specific backend approvals must be active for the server to accept
events.

## Candidate intake

1. Android receives the protected `SMS_RECEIVED` broadcast. It verifies
   explicit user consent, runtime permission, and the sender against an
   enabled provider-specific template before parsing the message in memory.
2. The filter accepts only `MONEY_RECEIVED` and returns structured fields:
   event ID, provider, sender ID, amount in integer poisha, TRX ID, optional
   account numbers, SMS timestamp, and parser version.
3. Send Money, Cash Out, Mobile Recharge, Payment Sent, OTP, unknown
   templates, and personal messages produce no candidate. Message bodies are
   never stored, logged, or uploaded.
4. Room stores each structured candidate before any network request, including
   while offline. Unique event and provider/TRX indexes prevent duplicate
   inserts. WorkManager drains due records in batches, uses network constraints
   and exponential retry delays, and preserves events through process/device
   restarts. Permanent failures remain in a recoverable local dead-letter state.
5. The backend validates the strict candidate schema, active authenticated
   device, approved sender/template version, and merchant receiver account.
   Firestore stores structured data only.
6. A successful backend response explicitly acknowledges the same `eventId`
   with `success: true`, `status: "accepted"`, and a `duplicate` flag. Android
   marks an event synced only after validating this acknowledgement. A lost
   response safely retries the stable event ID; permanent rejection and
   authentication failures never delete the local record.

## Order matching and atomicity

The unique transaction document key is SHA-256 of
`{merchantId}:{provider}:{uppercased-trimmed-TRX-ID}`. A second hashed event
key makes request retries idempotent. Checkout submission stores the selected
provider and normalized TRX ID on the pending payment request.

When an SMS candidate arrives, a Firestore transaction reads the active
device, duplicate keys, and pending payment requests matching the same
merchant, provider, normalized TRX ID, exact integer-poisha amount, and
configured receiver account. It assigns the event only when exactly one
eligible payment remains and atomically marks both the payment and SMS event
matched/consumed. If no payment is pending yet, the event remains `AVAILABLE`;
a later checkout submission can match it through the same atomic payment
transaction. The hosted checkout already polls payment status and is notified
of a match by its normal status refresh.

Webhook delivery is placed in the existing idempotent delivery queue after the
match commits. A retry of an already matched event can safely enqueue the same
webhook delivery again.

## Statuses

| Status | Meaning |
| --- | --- |
| `RECORDED` | Eligible candidate stored and available; no order matched yet. |
| `SMS_MATCHED` | Candidate atomically assigned to one pending checkout payment; not provider verified. |
| `PENDING_REVIEW` | Receiver configuration or payment data needs review; the payment is not marked paid. |
| `REJECTED` | Invalid, unauthenticated, unapproved, or mismatching input. |
| `DUPLICATE` | Provider/TRX ID or event ID already exists. |

Payment requests also use `PENDING`, `CANCELLED`, and `FAILED` as appropriate.
`SMS_MATCHED` is not a provider-side verification.

## Current implementation boundary

- The Android receiver, local filter abstractions, consent gate, Room queue,
  signed API delivery, and periodic WorkManager heartbeat are implemented.
- No production SMS formats or sender IDs were supplied. The empty parser
  registry intentionally rejects all messages until the owner provides
  verified sender IDs and masked real samples.
- The backend validates device tokens, template records, provider, amount,
  TRX ID, and receiver accounts; matching and single-use assignment are
  transactional.
- Dashboard device rows include registration, heartbeat, last SMS event, and
  successful sync status. Device revocation remains available.
- Backend/dashboard unit tests do not replace Firestore Emulator or live
  Firebase integration tests.
- Android build/test commands require JDK 17+ and Android SDK Platform 35.
- The rate limiter is process-local; use shared storage in multi-instance
  production deployments.
