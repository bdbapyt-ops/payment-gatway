# Money Received Candidate Requirements

## Scope

Detect only incoming bKash/Nagad **Money Received** SMS that match an enabled,
provider-specific verified template. This project does not use official
merchant transaction APIs and does not claim provider-side verification.

## Required inputs before production parsing

For each provider, obtain:

- Masked real Money Received SMS samples covering known template versions.
- Sender IDs independently confirmed for the merchant account.
- Confirmation that each sample is an incoming Money Received notification.
- Which optional sender/receiver account fields are present.
- Approval to process the minimum structured fields needed for matching.

Do not add production sender IDs or message templates until these inputs are
reviewed. Never place unmasked customer SMS content in source control.

## Excluded messages

Send Money, Cash Out, Mobile Recharge, Payment Sent, OTP, balance inquiry,
personal SMS, unknown sender IDs, and unknown template versions are rejected
locally. Their content must not be sent to the backend or stored/logged.

## Data and matching rules

- Amount is represented as an integer number of poisha.
- TRX IDs are normalized for case and surrounding whitespace before forming
  the unique `{provider}:{trxId}` key.
- Receiver accounts must be in server-side provider allowlists.
- Device identity must come from authenticated server context, not a
  client-submitted device ID.
- The Firestore Admin SDK writes payment candidates and audit records.
- A merchant-scoped Firestore transaction prevents duplicate TRX IDs and
  linking one transaction to multiple payments.
- `SMS_MATCHED` is a matching state only, not payment-provider verification.

## Exit checklist

- [ ] Masked real Money Received fixtures approved for both providers.
- [ ] Sender IDs independently confirmed.
- [ ] Each parser has positive and negative tests per template version.
- [x] Device pairing, revocation, request signatures, and process-local rate
      limiting protect the implemented candidate endpoint.
- [ ] Replace the process-local limiter with shared storage before scaling to
      multiple backend instances.
- [ ] Firebase Emulator tests cover duplicate processing, order races, and
      write failures.
- [ ] Android permission, consent, disclosure, and Play policy review are
      complete before enabling SMS monitoring or distribution.
