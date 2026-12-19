# Platform Configuration and Deployment

## What this platform does

The platform detects payment candidates from configured incoming bKash/Nagad
**Money Received** SMS templates and matches structured candidate data to merchant
payments. It does not integrate with bKash or Nagad merchant APIs and does not
perform provider-side payment verification. `SMS_MATCHED` is not proof from a
payment provider.

The Android SMS_RECEIVED receiver and local processing pipeline are present.
Strict parsers for the owner-provided bKash and Nagad formats are configured
with the exact sender labels `bKash` and `NAGAD`, and are enabled in the app
after the owner confirmed policy review. Runtime permission still requires
device pairing and explicit user opt-in. Configure matching merchant-specific
backend approvals before expecting the server to accept events. Never
configure a template based on guessed sender IDs or fabricated formats.

## Backend environment

Copy `backend/.env.example` to `backend/.env` for local development. Keep
`.env` out of source control. Configure values through a secret manager in
production.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | Yes | Use `production` for deployed environments. |
| `PORT` | No | HTTP listener port; defaults to `3000`. |
| `PUBLIC_BASE_URL` | Yes for payment creation | Public HTTPS base URL used to construct hosted checkout links. |
| `DASHBOARD_ORIGIN` | Yes in production | Exact HTTPS origin allowed by backend CORS. |
| `FIREBASE_PROJECT_ID` | Yes | Firebase project ID for the Admin SDK. |
| `FIREBASE_CLIENT_EMAIL` | Optional | Set together with `FIREBASE_PRIVATE_KEY` to use a service-account key. |
| `FIREBASE_PRIVATE_KEY` | Optional | Service-account private key; preserve newlines or use `\n` escapes. Both service-account values are required together. |
| `DEVICE_TOKEN_SECRET` | Yes for device pairing | Random server-only secret, at least 32 characters. |
| `PAIRING_CODE_SECRET` | Yes for device pairing | Random server-only secret, at least 32 characters. |
| `WEBHOOK_SIGNING_SECRET` | Yes for webhook settings/delivery | Random server-only key, at least 32 characters; encrypts merchant webhook secrets at rest. |
| `BKASH_RECEIVER_ACCOUNTS` | Optional placeholder | Reserved for system defaults only. Currently not automatically loaded or assigned to merchants. |
| `NAGAD_RECEIVER_ACCOUNTS` | Optional placeholder | Reserved for system defaults only. Currently not automatically loaded or assigned to merchants. |

For local development, Firebase Admin can use Google Application Default
Credentials (ADC). Set `FIREBASE_PROJECT_ID`, then run
`gcloud auth application-default login` with an account authorized for this
Firebase project. In deployed Google Cloud environments, prefer a workload
identity/service account attached to the backend. Alternatively, set both
service-account values from the Firebase project's service-account
configuration. Grant the identity only the required Firestore and Firebase
Authentication permissions. Never put service-account values in `dashboard/`,
Android resources, or browser code.

This workspace's ignored local `backend/.env` currently uses the service
account file supplied for development. Keep that file private and excluded
from source control. For improved local secret hygiene, store the key outside
the workspace and update `GOOGLE_APPLICATION_CREDENTIALS`; never use a
developer key as a production deployment credential.

The Dashboard's `VITE_FIREBASE_*` values are public Firebase client
configuration for Firebase Authentication, not service-account credentials.
Restrict the Firebase API key to the intended web app and enable
Email/Password authentication in Firebase Console.

## Provisioning

1. Create a Firebase project and enable Firestore and Email/Password
   Authentication.
2. Provide Firebase Admin ADC/workload identity or both service-account
   values, plus the three backend secrets. Use unique cryptographically random
   values; do not reuse Firebase credentials as application secrets.
3. Configure `PUBLIC_BASE_URL` and `DASHBOARD_ORIGIN` to the deployed HTTPS
   origins.
4. Deploy Firestore indexes separately from Render, using the Firebase project
   that the backend service account targets:

   ```sh
   firebase deploy --only firestore:indexes --project <firebase-project-id>
   ```

   The root `firebase.json` maps the index and rules files. Rules intentionally
   deny all client access; the backend Admin SDK is the only data access path.
   To automatically delete SMS transaction documents 72 hours after their
   server `receivedAt` timestamp, enable the Firestore TTL policy in Cloud Shell:

   ```sh
   gcloud firestore fields ttls update receivedAt \
     --collection-group=sms_transactions \
     --enable-ttl \
     --expiration-offset=72h \
     --project <firebase-project-id>
   ```

   TTL applies to SMS transaction documents for all merchants in that collection
   group; each document carries its own `merchantId`. Dashboard filtering hides
   records immediately after 72 hours, while Firestore's background deletion is
   asynchronous and typically completes within a further 24 hours. Payment
   requests and idempotency records are not covered by this policy.
5. The local `dashboard/.env.local` uses the supplied Firebase web-app
   configuration and `http://localhost:3000` for the backend. For other
   environments, set `VITE_API_BASE_URL` and the public `VITE_FIREBASE_*`
   values in an ignored env file. Do not define merchant API secrets as
   `VITE_*` variables.
6. Configure merchant receiver accounts and webhook settings using the
   authenticated dashboard.
7. Only after a security and policy review, open Mobile Devices in the merchant
   dashboard and enable the reviewed Android parser versions under Backend SMS
   template approvals. The backend accepts only the fixed provider, sender ID,
   and parser-version combinations listed below; it does not accept arbitrary
   templates. An active receiver account is also required for each provider.
   Do not trigger
   the Android runtime permission request until the applicable Google Play
   policy requirements and user disclosure have been reviewed and the user
   explicitly opts in. The receiver uploads only structured
   `MONEY_RECEIVED` fields; SMS bodies are never stored.

   Android parser identifiers:

   | Provider | Sender ID | Parser version |
   | --- | --- | --- |
   | `BKASH` | `bKash` | `bkash-money-received-v1` |
   | `NAGAD` | `NAGAD` | `nagad-money-received-v1` |

## Device and webhook security

- Pairing codes are one-time, short-lived, and stored as hashes.
- Device tokens are returned only during pairing; the backend stores token
  hashes. Revoke a device from the merchant dashboard if it is lost.
- Device requests use a timestamp and an HMAC-SHA256 signature over the exact
  raw request body. Use the Android app rather than constructing unsigned
  requests manually.
- Webhook secrets are encrypted server-side. The plaintext signing secret is
  returned only when first configured or rotated; save it securely.
- Webhook deliveries sign `timestamp + "." + exact_body` using HMAC-SHA256 and
  send `X-Payment-Signature: t=<unix-seconds>,v1=<hex-signature>`. Validate
  the signature with a constant-time comparison and reject stale timestamps.
- The delivery worker uses retries and idempotency keys and does not follow
  redirects. Configure an HTTPS endpoint under your control.

## Local checks

```powershell
cd backend
npm ci
npm run build
npm test
npm run lint
npm run typecheck

cd ..\dashboard
npm ci
npm test
npm run build

cd ..\android-app
.\gradlew.bat testDebugUnitTest
.\gradlew.bat assembleDebug
```

The backend tests do not require live credentials, but they do not replace
Firestore Emulator or live project integration tests. `gcloud auth
application-default login` is required before local backend requests can
authenticate to Firestore when using ADC. Android build/test
commands require a compatible JDK and Android SDK. The rate limiter is
process-local; production multi-instance deployments need a shared,
distributed rate limiter before launch.

## Production readiness blockers

- Firebase project, service-account credentials, Auth setup, Firestore indexes,
  and deployment environment must be supplied by the operator.
- Merchant-specific approved template records must still be configured in
  Firestore; without active records the backend rejects candidate events.
- Android runtime permission and explicit user consent are required on each
  device. Confirm applicable Google Play requirements before distribution.
- No Firestore Emulator or live Firebase integration test has been run.
- A distributed rate limiter and deployment-level monitoring/alerting are
  required before scaling beyond one backend process.
- No official bKash/Nagad API verification is implemented or claimed.
