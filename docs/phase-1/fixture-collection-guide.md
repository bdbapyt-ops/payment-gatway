# SMS Template Onboarding Guide

## Collection and masking

Before any production parser is enabled, collect provider-specific incoming
Money Received examples and independently confirm their sender IDs. Mask account
numbers, phone numbers, names, balances, and all other personal data. Keep
original messages outside the repository and outside logs.

The review copy must preserve only enough non-identifying structure to verify
event wording, amount syntax, TRX ID position, optional account fields, and
template version. Do not invent wording, sender IDs, or test data that could
be confused with actual provider formats.

## Parser approval

For each reviewed template version:

1. Record provider, verified sender ID, template version, and approval owner
   in a controlled configuration process.
2. Add masked positive and negative test fixtures.
3. Verify that only `MONEY_RECEIVED` parses to a candidate.
4. Verify that Send Money, Cash Out, Mobile Recharge, Payment Sent, OTP,
   personal messages, unknown sender IDs, and unknown versions are rejected.
5. Confirm ignored message bodies are never uploaded, logged, or persisted.
6. Enable the version only after independent review.

## Current configuration

The Android app includes strict parsers for the owner-provided formats. The
JSON registry example in this directory is a schema/sample only and is not
runtime configuration. Tests use clearly synthetic values; original messages
and personal data must not be copied into source control, logs, or test output.
