# Student Journey

## Verified stage matrix

| Student Stage | Trigger | WhatsApp Template | Email | Initial Delay | Repeat Frequency | Maximum Attempts | Stop Condition | Admin Control |
|---|---|---|---|---|---|---|---|---|
| Form Started | Browser form interaction; no server event | None | None | 0 | 0 | 0 | Form abandoned or submitted | None |
| Registration Completed | `POST /api/v1/registrations` succeeds | `starsteps_registration_success`, paused until its variables are checked | Default/configured registration confirmation email | Immediate | Once per registration | 5 attempts by default, only with `ENABLE_NOTIFICATION_RETRY_SCHEDULER=true` | Sent, dismissed, cancelled or deleted registration | Email enable/subject/template, `registrationConfirmation` toggle, automation pause, "Messages not delivered" |
| Payment Pending | Razorpay order created by `POST /payments/create-order` | `starsteps_payment_reminder_2` | None | 5 minutes by default | 6 hours after successful sends; 5 minutes after send failure (defaults) | 5 sent reminders per registration and 5 failed attempts per order by default | Paid status, `remindersStopped=true`, newer pending payment, missing or deleted registration, or single-use token consumption | Pause/resume and timing through the automation |
| Payment Successful | `/payments/verify` with valid signature and captured Razorpay payment | `starsteps_payment_success`, language `en`, PDF document header | Payment receipt email with attached PDF | Immediate after verification | Once per channel due to sent flags | 8 attempts by default, only with `ENABLE_RECEIPT_RETRY_SCHEDULER=true` | Sent flags prevent another send | Not implemented |
| Seminar Scheduled | Administrator creates a live seminar session | None | Registration confirmation email contains seminar details | Immediate as part of registration | Not configured | Not configured | No dedicated scheduler | Create, start and end sessions |
| Seminar Reminder | No implementation | None | None | Not configured | Not configured | Not configured | Not configured | Event toggles exist only as settings, with no sending implementation |
| Seminar Completed | Administrator ends the live session; recorded in the journey | None | None | Not configured | Not configured | Not configured | Not configured | End session; no completion message is sent |

The WhatsApp template name `starsteps_registration_success` appears in the admin UI as text, but no matching sending call exists in the backend registration route.

## Journey detail

### 1. Form interaction

The public form collects:

- Student name
- Parent name (optional)
- Phone/WhatsApp
- Email
- Age
- Grade/education
- One seminar, selected from those the administrator published

The form requires name, phone, email and a seminar. Details of closed or full seminars are shown, but they cannot be selected. Phone is captured using an international phone input.

### 2. Registration submission

`POST /registrations`:

1. Validates every field, and refuses seminars that are unpublished, closed, cancelled, started or full. A student who is already registered but has not paid gets the same registration back.
2. Creates or reuses a normalized `Student`.
3. Generates `SS-<year>-<sequence>` for a new student.
4. Creates `Registration` with default `status=registered`.
5. Loads notification settings.
6. Sends the registration email if `emailEnabled` is true; defaults to enabled if settings are missing.
7. Records email success/failure in `NotificationLog` and `CommunicationLog`.
8. Returns the registration ID and student ID.

There is no WhatsApp call and no registration WhatsApp log at this stage.

### 3. Entering payment

After registration, the frontend calls `create-order` and loads Razorpay Checkout. A registration can remain pending in MongoDB and a corresponding Payment document is in `created` status.

A still-valid order is reused; creating a new one retires existing created payments and starts a new reminder schedule. A different existing paid order prevents a new order.

### 4. Abandoned payment

If checkout closes, the existing Payment remains `created`. After a failed attempt, `/payment-failed` offers another try. A failed payment is marked `failed` when the signed Razorpay webhook is processed.

By default, the scheduler can send a reminder after 5 minutes and repeats 6 hours after a successful send. A failed send is retried after 5 minutes, up to 5 failed attempts. These values are configurable.

### 5. Returning through a reminder

The reminder uses a random 32-byte token. Only a SHA-256 hash is persisted. Clicking `/pay/:token` atomically consumes the hash and reuses or creates a Razorpay order.

The consumed token is restored after order creation failure. It is invalidated after successful order creation and consumed again if a return is attempted. After a payment is resumed, the next reminder follows the configured initial delay.

### 6. Successful payment

The verify route:

1. Validates required fields and HMAC signature.
2. Finds the Payment order.
3. Fetches the payment from Razorpay.
4. Confirms order ID, amount, currency, and `captured` status.
5. Sets Payment paid.
6. Stops reminders and invalidates tokens across the registration.
7. Generates a PDF receipt.
8. Uploads it to R2 and sends a signed URL to Meta.
9. Emails the PDF.
10. Sends a WhatsApp document template.

Email and WhatsApp receipt failures are retried automatically when `ENABLE_RECEIPT_RETRY_SCHEDULER=true` (off by default). A payment without any delivered receipt is listed for the administrator either way. Sent flags, claims and leases prevent duplicates. A repeated verify with `receiptEmailSent=false` will retry email; same for WhatsApp.

### 7. Seminar scheduling/completion

Administrators create, publish, reschedule and cancel seminars under "Seminars". Rescheduling updates every active registration. Registered students are informed by email, and by WhatsApp once its templates are approved. An unpaid seat is held for 15 minutes; see [Unpaid seats](../INTEGRATIONS.md#unpaid-seats).

Live seminar sessions can be scheduled, started and ended by an administrator. Attendance and completion are recorded in the registration journey. No 24-hour or 1-hour reminder implementation exists.
