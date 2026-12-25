# Razorpay Webhook Configuration

Endpoint:

POST /api/v1/payments/webhook

Required server environment variable:

RAZORPAY_WEBHOOK_SECRET=

Configure the same secret privately in the Razorpay Dashboard webhook settings
and the backend environment.

Do not use RAZORPAY_KEY_SECRET as the webhook secret.

Recommended events:
- payment.captured
- payment.failed
- payment.authorized
- order.paid

The server persists webhook events before returning HTTP 202.
The recovery worker processes pending, failed and expired-lease events.

Worker configuration:
ENABLE_RAZORPAY_WEBHOOK_WORKER=true

Do not commit real secrets.
