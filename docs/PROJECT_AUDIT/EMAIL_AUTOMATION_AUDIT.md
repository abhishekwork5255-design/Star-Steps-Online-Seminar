# Email Automation Audit

The active email provider is Resend in `email.service.ts`. SMTP/Nodemailer variables are not used by the runtime send path.

## Inventory

| Event/template | Trigger | Stage | Variables/template | Frequency/retries | Stop condition | History |
|---|---|---|---|---|---|---|
| Registration confirmation | `POST /registrations` | Registration Completed | Subject and HTML are database-configurable through NotificationSettings; fallback subject/template are hard-coded in `template.service.ts` | Immediate once per registration submission | Email settings false or send attempt finishes | Success/failure row in NotificationLog |
| Payment receipt | Valid, captured `/payments/verify` | Payment Successful | Inline HTML plus attached PDF; subject `Star Steps Seminar - Payment Receipt` | Immediate; retried by calling verify again while `receiptEmailSent=false` | `receiptEmailSent=true` | `CommunicationLog` entry |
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

The send is immediate, but it is awaited and failures are caught. There is no automatic retry. `emailEnabled` and the `registration_confirmation` automation state control the send. `registrationConfirmation` event and `paymentReceipt` event booleans are not consulted by the routes.

The default HTML is a complete HTML email with student and seminar details.

## Payment receipt

The receipt email is attached to the verification flow. The PDF includes:

- Student name and ID
- Registration ID
- Email
- Seminar slot
- Amount
- Razorpay payment ID
- Paid date/time

No automatic retry runs on email failure. A later verify call for the same captured payment can retry email because `receiptEmailSent` remains false.

## Requested controls vs actual controls

- Email enabled/subject/template: managed in the admin notification settings.
- Event toggles: stored and switchable but not consistently used to gate sending.
- Send/resend/pause: registration confirmation can be resent per registration and paused as an automation; receipts cannot be paused.
- Retry interval/count: stored per automation but not applied to email.
- Opt-out/archive/cancel stop: not implemented.
