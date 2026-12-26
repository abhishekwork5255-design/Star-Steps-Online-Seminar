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
- refund.created
- refund.processed
- refund.failed

Refund events never start a refund. The server reads the refund state from
Razorpay and ends live access only after the full amount was refunded.

The server persists webhook events before returning HTTP 202.
The recovery worker processes pending, failed and expired-lease events.
New events are processed before retries. The delay between retries grows from
5 seconds to 1 hour. After 20 attempts (about 10 hours), or if Razorpay reports
a payment as refunded, the event waits under Payments in the admin dashboard,
where an administrator can retry it.

If a webhook never arrives, the worker looks up unpaid orders at Razorpay,
first after 10 minutes and for the last time after about 4 days. It only reads.
A captured payment is queued and checked like a webhook.

Test and live mode need separate webhooks and secrets. Set RAZORPAY_MODE to
test or live to match the key ID.

Worker configuration:
ENABLE_RAZORPAY_WEBHOOK_WORKER=true

Do not commit real secrets.
