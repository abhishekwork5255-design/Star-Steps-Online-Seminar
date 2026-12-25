# Student Journey

## Verified stage matrix

| Student Stage | Trigger | WhatsApp Template | Email | Initial Delay | Repeat Frequency | Maximum Attempts | Stop Condition | Admin Control |
|---|---|---|---|---|---|---|---|---|
| Form Started | Browser form interaction; no server event | None | None | 0 | 0 | 0 | Form abandoned or submitted | None |
| Registration Completed | `POST /api/v1/registrations` succeeds | Not found: no registration WhatsApp call | Default/configured registration confirmation email | Immediate | Once per submission | 1 send attempt | Registration route stops after one email attempt; no automatic retry | Email enable/subject/template/event toggles exist, but registration route does not check `registrationConfirmation` or WhatsApp event |
| Payment Pending | Razorpay order created by `POST /payments/create-order` | `starsteps_payment_reminder_2` | None | 2 minutes | 1 hour after successful sends; 5 minutes after send failure | No maximum; no limit field; reminderCount only records sent attempts | Paid status, `remindersStopped=true`, newer pending payment, missing registration, or single-use token consumption | Not implemented |
| Payment Successful | `/payments/verify` with valid signature and captured Razorpay payment | `starsteps_payment_success`, language `en`, PDF document header | Payment receipt email with attached PDF | Immediate after verification | Once per channel due to sent flags | 1 normal send attempt per channel; no automatic retry | Sent flags prevent another send | Not implemented |
| Seminar Scheduled | Values captured in registration but no scheduling workflow | None | Registration confirmation email contains seminar details | Immediate as part of registration | Not configured | Not configured | No dedicated scheduler | Stage exists in data only |
| Seminar Reminder | No implementation | None | None | Not configured | Not configured | Not configured | Not configured | Event toggles exist only as settings, with no sending implementation |
| Seminar Completed | No implementation | None | None | Not configured | Not configured | Not configured | Not configured | Event toggles exist only as settings |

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
- Seminar name
- Seminar date
- Seminar time
- Seminar format/slot

The form requires name, phone, email, seminar name, seminar date, seminar time, and slot. Phone is captured using an international phone input.

### 2. Registration submission

`POST /registrations`:

1. Validates required fields.
2. Creates or reuses a normalized `Student`.
3. Generates `SS-<year>-<sequence>` for a new student.
4. Creates `Registration` with default `status=registered`.
5. Loads notification settings.
6. Sends the registration email if `emailEnabled` is true; defaults to enabled if settings are missing.
7. Records only email success/failure in `NotificationLog`.
8. Returns the registration ID and student ID.

There is no WhatsApp call and no registration WhatsApp log at this stage.

### 3. Entering payment

After registration, the frontend calls `create-order` and loads Razorpay Checkout. A registration can remain pending in MongoDB and a corresponding Payment document is in `created` status.

Creating a second order retires existing created payments and creates a new reminder schedule. A different existing paid order prevents a new order.

### 4. Abandoned payment

If checkout closes or payment fails, no `Payment.status="failed"` transition is performed in the backend. The existing Payment remains `created`.

After 2 minutes, the scheduler becomes eligible to send a reminder. It repeats one hour after successful send. A failed reminder send schedules retry in 5 minutes. There is no maximum attempt limit.

### 5. Returning through a reminder

The reminder uses a random 32-byte token. Only a SHA-256 hash is persisted. Clicking `/pay/:token` atomically consumes the hash and creates a Razorpay order.

The consumed token is restored after order creation failure. It is invalidated after successful order creation and consumed again if a return is attempted. Success sets reminder-next to 1 hour if a payment is resumed.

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

Email and WhatsApp receipt failures are not retried automatically. Their sent flags prevent the verify flow from treating and sending them again? A repeated verify with `receiptEmailSent=false` will retry email; same for WhatsApp. This is a retry-like behavior, but only when verification is called again.

### 7. Seminar scheduling/completion

The registration stores date, time, and slot, but no dedicated seminar-state workflow, check-in, completion, or 24-hour/1-hour reminder implementation exists.
