# Backend

Node.js 22.12+ with strict TypeScript, Express, Firebase Admin SDK, and
Firestore. The backend provides tenant-scoped merchant dashboard APIs, public
website payment endpoints, hosted-checkout endpoints, mobile device pairing
and signed `MONEY_RECEIVED` candidate intake, atomic payment matching, and
signed webhook delivery.

The backend does not integrate with bKash/Nagad Merchant APIs. SMS candidate
matching is not provider-side verification. Keep Firebase service-account
values and all device/webhook secrets exclusively on the server.

## Setup

```powershell
Copy-Item .env.example .env
npm ci
```

Configure environment values using
[the platform guide](../docs/PLATFORM_CONFIGURATION.md). The backend requires
a Firebase project ID and either Google Application Default Credentials /
workload identity or both service-account values. Receiver-account environment
variables are reserved placeholders and are not currently automatically
applied; merchants configure their own receiver accounts in Firestore through
the dashboard.

Local `.env` files and service-account JSON files are excluded from Git. Keep
them private; production must use its own secret manager or workload identity.

## Scripts

| Command                | Purpose                            |
| ---------------------- | ---------------------------------- |
| `npm run dev`          | Run development server with reload |
| `npm run build`        | Compile source to `dist/`          |
| `npm start`            | Run compiled server                |
| `npm test`             | Run Vitest tests                   |
| `npm run lint`         | Run ESLint                         |
| `npm run typecheck`    | Strict-check source and tests      |
| `npm run format:check` | Check Prettier formatting          |

Automated matching tests include deterministic in-memory repositories and
fail-closed route tests without credentials. They do not replace Firestore
Emulator or live Firebase integration tests.

## API outline

- `POST /api/v1/payment/create`
- `GET /api/v1/payment/status/:paymentId`
- `POST /api/v1/payment/cancel`
- `/api/v1/dashboard/*` authenticated with Firebase Auth
- `/api/v1/mobile/*` authenticated with paired device credentials/signatures
- `/api/v1/checkout/:paymentId*` public hosted-checkout data, submission and
  status endpoints
- `GET /health`

See the dashboard's API Documentation page and
[merchant integration examples](../docs/INTEGRATION_EXAMPLES.md) for request
and response formats.
