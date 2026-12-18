# Merchant API Integration Examples

All amounts are integer poisha (BDT minor units). Create payments only from a
trusted merchant server. The `X-API-Secret` must never be embedded in browser
JavaScript, a React bundle, a mobile app, or a public repository.

## Create payment

`POST /api/v1/payment/create`

Headers:

```http
Content-Type: application/json
X-API-Key: <website-public-api-key>
X-API-Secret: <website-secret-api-key>
```

Body:

```json
{
  "amount": 50000,
  "currency": "BDT",
  "order_id": "ORDER-10025",
  "success_url": "https://merchant.example/success",
  "cancel_url": "https://merchant.example/cancel",
  "webhook_url": "https://merchant.example/payment-webhook"
}
```

Response (`201 Created`):

```json
{
  "success": true,
  "payment_id": "generated-payment-uuid",
  "checkout_url": "https://gateway.example/checkout/generated-payment-uuid"
}
```

The backend validates the merchant credentials, amount, order ID, HTTPS
callback URLs, merchant status, duplicate order ID, and active receiver
accounts. The checkout amount comes from the backend-created payment and
cannot be changed by the customer.

## JavaScript Fetch (server-side only)

```js
const response = await fetch(`${process.env.PAYMENT_GATEWAY_URL}/api/v1/payment/create`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-API-Key": process.env.PAYMENT_API_KEY,
    "X-API-Secret": process.env.PAYMENT_API_SECRET,
  },
  body: JSON.stringify({
    amount: 50000,
    currency: "BDT",
    order_id: "ORDER-10025",
    success_url: "https://merchant.example/success",
    cancel_url: "https://merchant.example/cancel",
  }),
});

if (!response.ok) throw new Error(`Payment creation failed: ${response.status}`);
const payment = await response.json();
// Redirect the customer's browser to payment.checkout_url from your server response.
```

Do not run this example in a browser. Your server should return only the
created `checkout_url` to the browser.

## Node.js

```js
import express from "express";

const app = express();
app.use(express.json());

app.post("/checkout", async (req, res, next) => {
  try {
    const response = await fetch(`${process.env.PAYMENT_GATEWAY_URL}/api/v1/payment/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": process.env.PAYMENT_API_KEY,
        "X-API-Secret": process.env.PAYMENT_API_SECRET,
      },
      body: JSON.stringify({
        amount: req.body.amountPoisha,
        currency: "BDT",
        order_id: req.body.orderId,
        success_url: "https://merchant.example/payment/success",
        cancel_url: "https://merchant.example/payment/cancel",
      }),
    });
    const result = await response.json();
    if (!response.ok) return res.status(response.status).json(result);
    return res.status(200).json({ checkoutUrl: result.checkout_url });
  } catch (error) {
    return next(error);
  }
});
```

Validate the local order and amount on your server before calling the gateway.

## PHP

```php
<?php
$payload = [
    "amount" => 50000,
    "currency" => "BDT",
    "order_id" => "ORDER-10025",
    "success_url" => "https://merchant.example/success",
    "cancel_url" => "https://merchant.example/cancel",
];

$ch = curl_init(getenv("PAYMENT_GATEWAY_URL") . "/api/v1/payment/create");
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [
        "Content-Type: application/json",
        "X-API-Key: " . getenv("PAYMENT_API_KEY"),
        "X-API-Secret: " . getenv("PAYMENT_API_SECRET"),
    ],
    CURLOPT_POSTFIELDS => json_encode($payload, JSON_THROW_ON_ERROR),
]);
$body = curl_exec($ch);
if ($body === false) {
    throw new RuntimeException("Gateway request failed");
}
$status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
curl_close($ch);
$result = json_decode($body, true, flags: JSON_THROW_ON_ERROR);
if ($status !== 201) {
    throw new RuntimeException("Payment creation failed");
}
// Redirect the customer to $result["checkout_url"] from a server response.
```

## Laravel

```php
use Illuminate\Support\Facades\Http;

$result = Http::withHeaders([
    'X-API-Key' => config('services.payment_gateway.api_key'),
    'X-API-Secret' => config('services.payment_gateway.api_secret'),
])->post(config('services.payment_gateway.url') . '/api/v1/payment/create', [
    'amount' => 50000,
    'currency' => 'BDT',
    'order_id' => 'ORDER-10025',
    'success_url' => route('payment.success'),
    'cancel_url' => route('payment.cancel'),
])->throw()->json();

return redirect()->away($result['checkout_url']);
```

Keep the API secret in server environment/config, never in Blade/JavaScript
output.

## React browser

React must call your own server, not the gateway with merchant credentials:

```tsx
async function beginCheckout(orderId: string): Promise<void> {
  const response = await fetch("/api/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderId }),
  });
  if (!response.ok) throw new Error("Could not start checkout");
  const { checkoutUrl } = (await response.json()) as { checkoutUrl: string };
  window.location.assign(checkoutUrl);
}
```

Your `/api/checkout` server handler validates the order, uses its stored
integer-poisha amount, calls the gateway with server-only credentials, and
returns the resulting checkout URL.

## Status and cancellation

- `GET /api/v1/payment/status/:paymentId` requires the same API key headers and
  returns only payments owned by that merchant.
- `POST /api/v1/payment/cancel` accepts `{"payment_id":"<payment-uuid>"}` and
  can cancel only a still-pending payment.
- `SMS_MATCHED` means an authorized device's structured candidate matched the
  submitted reference and configured payment details. It is not
  provider-verified.

## Webhook verification

The server sends `X-Payment-Event`, `Idempotency-Key`, and
`X-Payment-Signature` headers. The signature is
`HMAC-SHA256(secret, unixTimestamp + "." + exactRawRequestBody)`, encoded as
hex. Verify the raw body before JSON parsing, use a constant-time comparison,
reject timestamps outside a short tolerance window, and deduplicate by
`Idempotency-Key`. Supported events are `payment.created`,
`payment.sms_matched`, `payment.pending_review`, and `payment.failed`.
