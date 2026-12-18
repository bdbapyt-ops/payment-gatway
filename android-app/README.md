# Android Foundation

Kotlin + Jetpack Compose application module for pairing a device with a
user-configured HTTPS backend, sending signed heartbeats, and retrying a
structured local queue of approved incoming `MONEY_RECEIVED` events. Device
tokens are AES-GCM encrypted with an Android Keystore key; no device credential
is compiled into the APK.

The SMS_RECEIVED receiver and strict local parsers for the owner-provided
bKash and Nagad Money Received formats are implemented and enabled after the
owner confirmed policy review. The app still requires a paired device and the
user's explicit opt-in through Android's runtime permission prompt. Configure
matching merchant-specific backend approvals before expecting the server to
accept events. SMS bodies are parsed in memory only; they are never queued,
logged, or uploaded. Review current Google Play SMS/Call Log policy and provide
any required user disclosure before distribution.

Device-authenticated requests use `Authorization: Bearer <deviceToken>`,
`X-Request-Timestamp` (Unix seconds), and `X-Request-Signature`. The signature
is HMAC-SHA256 with the UTF-8 device token as key over the timestamp bytes,
one ASCII period byte, and the exact UTF-8 JSON bytes written to the request
body.

The Room queue assigns a stable event ID, locally deduplicates provider/TRX
pairs, records delivery status, and uses network-constrained WorkManager jobs
with exponential backoff. A periodic WorkManager heartbeat reports device
connectivity without a permanent foreground service. Server acceptance
followed by a lost response can result in a retry; the backend deduplicates
provider/TRX pairs and event IDs.

## Build Requirements

- JDK 17
- Android SDK Platform 35
- Android Gradle Plugin downloads dependencies from Google Maven and Maven Central
- `app/google-services.json` must match the registered Android package; the
  Google Services Gradle plugin validates it and generates Firebase options.
  Keep this project-specific client configuration out of source control.

The app currently authenticates devices through the backend and does not use a
Firebase Android client SDK. The Google Services configuration does not replace
device pairing or backend authentication.

From this directory:

```powershell
.\gradlew.bat assembleDebug
.\gradlew.bat testDebugUnitTest
.\gradlew.bat assembleRelease
```

Release minification is enabled. Signing is not configured; add credentials
only through local secure properties or CI secrets when distribution is
authorized. Android builds and tests require JDK 17+ and Android SDK Platform
35.
