# bKash & Nagad SMS-Based Payment Gateway

Multi-tenant merchant payment platform with a Node.js/TypeScript backend,
Firebase Admin/Firestore, React merchant dashboard and hosted checkout, and a
Kotlin/Jetpack Compose Android device app.

**This project does not use official bKash/Nagad Merchant APIs.** It is an
SMS-based candidate matching system. `SMS_MATCHED` means that a structured
candidate from an authorized paired device matched a payment request; it is
not provider-side verification.

## Project structure

```text
android-app/     Android Kotlin + Jetpack Compose device app
backend/         Express + strict TypeScript + Firebase Admin APIs
dashboard/       React + TypeScript merchant dashboard and hosted checkout
docs/            Configuration, matching flow, and integration examples
firestore.rules  Backend-only access policy
firestore.indexes.json
```

See the [architecture workflow](./bkash_nagad_payment_system_architecture_workflow.md),
[platform configuration guide](./docs/PLATFORM_CONFIGURATION.md),
[payment matching flow](./docs/PAYMENT_MATCHING_FLOW.md),
[Firestore schema](./docs/FIRESTORE_SCHEMA.md), and
[merchant integration examples](./docs/INTEGRATION_EXAMPLES.md).

## Current implementation

- Firebase Authentication-backed merchant accounts and tenant-scoped dashboard
  APIs.
- Hashed website API credentials with create, revoke, regenerate and usage
  history.
- Merchant receiver-account management, device pairing/revocation, and
  webhook settings/history.
- Public merchant payment API, hosted checkout, and server-side atomic SMS
  transaction/payment matching.
- Firestore Admin SDK is the only database access path; Firestore client rules
  deny all access.
- Android device pairing, secure token storage, signed requests, consent-gated
  SMS_RECEIVED ingestion, locally filtered structured Room queue, periodic
  WorkManager heartbeat, and exponential upload retries. Production templates
  remain disabled pending owner-verified sender IDs and masked samples.
- Backend, dashboard, and Android parser tests. No raw SMS body is accepted by
  backend candidate routes or stored in Firestore.

## Production blockers and limitations

- The local backend is configured to use the supplied Firebase Admin
  service-account file through ignored `backend/.env`. Production must use its
  own secret manager or workload identity; never ship this local key.
- Firebase Authentication settings, Firestore indexes, and deployment
  configuration still need to be verified in the target environment.
- No production SMS sender IDs or templates are configured. Obtain masked
  real Money Received samples and independently confirm sender IDs before
  enabling any parser. Template approval is currently an operator-controlled
  Firestore configuration, not a dashboard feature. Android monitoring stays
  disabled until its verified local parser registry is configured.
- The Android manifest declares SMS_RECEIVED access; runtime permission is
  requested only after verified templates are configured and the user opts in.
  Complete Android/Google Play policy and disclosure review before distribution.
- `WEBHOOK_SIGNING_SECRET`, device secrets, public URL, and dashboard origin
  must be configured for production features; use a secret manager.
- The backend rate limiter is process-local. Use a distributed limiter when
  deploying multiple instances.
- No Firestore Emulator or live Firebase integration test has been run.
- Android Gradle builds/tests require JDK 17+ and Android SDK Platform 35.
- No bKash/Nagad API verification is implemented or claimed.

## Backend

Prerequisite: Node.js 22.12+ and npm.

```powershell
cd backend
Copy-Item .env.example .env
npm ci
npm run dev
```

For checks:

```powershell
npm run build
npm test
npm run lint
npm run typecheck
```

Backend API setup, Firebase configuration, secrets, and deployment steps are
in [docs/PLATFORM_CONFIGURATION.md](./docs/PLATFORM_CONFIGURATION.md).

## Merchant dashboard

Prerequisites: Node.js 22.12+ and npm. `dashboard/.env.local` is configured
with the supplied Firebase web-app settings and local backend URL. It is
ignored by Git. For another environment, copy `dashboard/.env.example` to
`dashboard/.env.local` and set the public Firebase client values and backend
API base URL, then run:

```powershell
cd dashboard
npm ci
npm run dev
```

The Firebase web API key is client configuration, not a service-account
secret. Never expose a merchant `X-API-Secret` in browser code.

To prepare the dashboard for Render, see the
[Render dashboard deployment guide](./docs/RENDER_DASHBOARD_DEPLOYMENT.md) and
the root [Render Blueprint](./render.yaml). The dashboard must be configured
with a deployed HTTPS backend URL and the backend must allow the dashboard's
Render origin.

## Android

Prerequisites: JDK 17+, Android SDK Platform 35, and Android Build Tools.

```powershell
cd android-app
.\gradlew.bat testDebugUnitTest
.\gradlew.bat assembleDebug
.\gradlew.bat assembleRelease
```

Release signing is intentionally not configured; use a secure local or CI
secret store after distribution review.

## Payment statuses

- `PENDING`: payment created and awaiting customer reference submission.
- `SMS_MATCHED`: transaction candidate matched provider, TRX ID, amount,
  receiver, merchant and payment; not provider-side verification.
- `PENDING_REVIEW`: uncertain or inconsistent records need review.
- `REJECTED` / `DUPLICATE`: candidate or payment reference is invalid or
  already used.
- `CANCELLED`: merchant cancelled a pending payment.

Payment and candidate records use integer poisha, tenant-scoped transaction
keys, and Firestore transactions for duplicate prevention and single-use
matching.
