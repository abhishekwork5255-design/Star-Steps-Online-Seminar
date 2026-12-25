# Payment Workflow

## Registration and order creation

The public form creates a registration first. Then `POST /payments/create-order` creates a Razorpay order using the current `PaymentSettings` fee.

- Default fee: 99 INR
- Public fee endpoint: `GET /payments/fee`
- Admin fee endpoints: `GET/PUT /payments/settings`
- Allowed admin fee range: 1-100000 INR
- Existing paid Payment: HTTP 409
- A still-valid pending order is reused; otherwise older pending Payments are superseded and their reminders cleared
- New Payment: `status=created`; the first reminder follows the configured initial delay (default 5 minutes)
- A per-registration lock prevents concurrent order, verification, reminder and deletion work

## Razorpay client flow

The browser loads `checkout.razorpay.com/v1/checkout.js`, opens Checkout, and submits the response from the handler to `/payments/verify`.

The resume flow uses `/payments/resume/:token/create-order`, reuses the existing Razorpay order when still valid or creates a fresh one, and starts Checkout from the `/pay/:token` page.

## Successful payment

The server:

1. Requires order ID, payment ID, and signature.
2. Recomputes HMAC SHA-256 with Razorpay secret.
3. Uses `timingSafeEqual`.
4. Fetches payment details from Razorpay.
5. Checks order ID, amount, currency, and captured status.
6. Sets Payment paid.
7. Stops reminders and tokens for every Payment in the registration.
8. Generates a PDF receipt.
9. Uploads the PDF to R2.
10. Sends receipt email.
11. Sends WhatsApp template `starsteps_payment_success`.

If the registration was permanently deleted, the payment is still recorded as paid. No receipt is sent automatically; it is listed for administrator review. Refunds are never issued automatically.

## Failed payment

Razorpay Checkout emits `payment.failed` in the browser and displays the provider error. The backend also accepts signed Razorpay webhooks. A recovery worker confirms the state with Razorpay, then marks an unpaid order `failed` or completes a captured payment.

Client-side modal dismissal also does not update payment status.

## Abandoned payment

The created Payment remains active for the reminder scheduler unless later stopped or paid.

The initial reminder is due 5 minutes after order creation by default. The reminder URL uses a cryptographically random token whose hash is stored. The resume endpoint atomically consumes the token and reuses or replaces the Razorpay order.

## Reminder scheduling

- Poll interval: 30 seconds
- Batch: 10 due records per poll
- Initial delay: 5 minutes by default
- Successful reminder interval: 6 hours by default
- Failure retry: 5 minutes by default
- Maximum failed attempts: 5 by default; successful reminders have no limit
- Lease: 2 minutes
- Server restart: scheduler restarts and persisted due records are processed

## Reminder cancellation

Reminders stop for:

- Payment status paid
- `remindersStopped=true`
- newer pending Payment for the same registration
- missing or permanently deleted registration
- resume token consumption
- paid state found before send

Permanent registration deletion also stops reminders, and an administrator can pause the reminder automation or send manually. There is no student cancellation, archive, or opt-out implementation.

## Receipt generation

`receipt.service.ts` generates a PDF to the OS temporary directory and deletes it after send/upload processing.

R2 stores `payment-receipts/<paymentId>.pdf` and generates a signed URL valid for 3600 seconds. The WhatsApp document link is the signed URL.
