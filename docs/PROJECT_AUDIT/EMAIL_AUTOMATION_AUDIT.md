# Email Automation Audit

The active email provider is Resend in `email.service.ts`. SMTP/Nodemailer variables are not used by the runtime send path.

## Inventory

| Event/template | Trigger | Stage | Variables/template | Frequency/retries | Stop condition | History |
|---|---|---|---|---|---|---|
| Registration confirmation | `POST /registrations` | Registration Completed | Subject and HTML are database-configurable through NotificationSettings; fallback subject/template are hard-coded in `template.service.ts` | Immediate; 5 attempts by default with `ENABLE_NOTIFICATION_RETRY_SCHEDULER=true` | Email, event or automation off; cancelled or deleted registration | `NotificationLog`, `CommunicationLog`, `NotificationJob` |
| Payment receipt | Valid, captured `/payments/verify` | Payment Successful | Inline HTML plus attached PDF; subject `Star Steps Seminar - Payment Receipt` | Immediate; 8 attempts by default with `ENABLE_RECEIPT_RETRY_SCHEDULER=true` | `receiptEmailSent=true` | `CommunicationLog` entry |
| Payment failed | Failed payment, if the event is switched on | Payment Pending | Built-in text | 10 minutes later; needs the message retry scheduler | Paid, newer order, cancelled or deleted | `CommunicationLog`, `NotificationJob` |
| Payment reminder | With the WhatsApp reminder, if "Payment pending" is on | Payment Pending | Built-in text with the same payment link | As the WhatsApp reminder; one count for both | As the WhatsApp reminder | `CommunicationLog` |
| Seminar rescheduled | New date, time or timezone | Registration Completed | Built-in text with old and new time | At once; 5 attempts by default with the message retry scheduler | Cancelled, expired or deleted registration, newer change, or seminar started | `CommunicationLog`, `NotificationJob` |
| Seminar cancelled | Cancellation | Seminar Cancelled | Built-in text with reason and next steps | As above | Deleted registration | `CommunicationLog`, `NotificationJob` |
| Admin password link | Invitation or forgotten password | None | Built-in text with a single-use link | At once; not repeated | None | `AuditLog`, without address or link |
| Resend SMTP verification helper | Manual call only | None | No actual SMTP connection | Manual | No call in server startup/routes | None |

## Registration confirmation

Template variables:

- `studentId`
- `studentName`
- `parentName`
- `phone`
- `email`
- `age`
- `grade`
- `seminarName`
- `seminarDate`
- `seminarTime`
- `seminarSlot`
- `registrationDate`

The message is stored in the same transaction as the registration and then sent at once. A failure does not affect the registration. It is listed under "Messages not delivered". `emailEnabled`, the `registrationConfirmation` event and the `registration_confirmation` automation control the send. Receipts are always sent, whatever `paymentReceipt` says.

The default HTML is a complete HTML email with student and seminar details.

## Payment receipt

The receipt email is attached to the verification flow. The PDF includes:

- Student name and ID
- Registration ID
- Email
- Seminar name, date and time
- Amount
- Razorpay payment ID
- Paid date/time

The receipt email is also the payment confirmation; there is no second email. Resend recognizes a repeated send of the same content for 24 hours.

## Requested controls vs actual controls

- Email enabled/subject/template: managed in the admin notification settings.
- Event toggles: `registrationConfirmation`, `paymentPending` and `paymentFailed` have an effect. The others are marked in the dashboard.
- Send/resend/pause: registration confirmation can be resent per registration and paused as an automation; receipts cannot be paused.
- Retry interval/count: applied to every email except login codes.
- Cancelled registrations receive no further messages. Opt-out and archive are not implemented.
