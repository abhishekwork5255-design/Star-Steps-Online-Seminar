# Seminars, payments and messages

How the parts work and how to set them up. No external service has been tested live yet. Variable names are in the [environment guide](deployment/HOSTINGER_ENVIRONMENT_VARIABLES.md).

## Seminars

1. Create a seminar under **Seminars** in the admin dashboard. It starts as a draft.
2. **Publish** it. It then appears on the website while registration is open and seats are free.
3. Open its live session under **Live Seminar**, and start it on the day.
4. End the session. Attendance is kept.

- A seat is taken at registration, before payment, and held for 15 minutes. See [Unpaid seats](#unpaid-seats).
- Rescheduling updates every registration. Cancelling a seminar cancels its registrations and is final. Students are informed; see [Change notices](#change-notices). **Nothing is refunded automatically.**
- The live room opens only while the seminar is published and not cancelled. A seminar cannot be unpublished while it is live.

### Unpaid seats

- The hold ends 15 minutes after registration. The first payment order starts the 15 minutes once more; further attempts do not.
- With `ENABLE_SEAT_EXPIRY_SCHEDULER=true`, an ended hold is released. The registration gets the status `expired`. Registrations and payments are never deleted. **While the scheduler is off, unpaid seats stay taken.**
- Before releasing, the server asks Razorpay about every open order. The seat is kept while a payment is being processed or Razorpay cannot be reached, and checked again later.
- A student who registers again, or uses a payment link, gets the same registration back if a seat is free. Payment reminders stop when the seat is released.
- A payment that arrives after the release gets its seat back if one is free. If not, it is recorded as paid and listed under **Access & Seats → Payments without a seat**. Give a seat there, or refund in Razorpay and record it. The seminar is never overbooked.
- Registrations from before this feature have no hold and are not released until the student starts a payment.

### Change notices

- Changing the date, time or timezone, or cancelling, creates one message per registered student and channel, together with the change. Unpaid students are included; expired and cancelled registrations are not.
- The message contains the seminar, the old and new time in the timezone of the seminar, or the cancellation with its reason and next steps. **Students see the reason you enter.**
- Saving the same date again sends nothing. If the date changes twice before a message was delivered, students hear only the last one.
- The dashboard says how many messages were planned and why a channel was not used. Progress is shown in the seminar list, failures under **Notifications → Messages not delivered**.

### Refunds and live access

- Refund in the Razorpay dashboard. The application never starts a refund.
- Live access ends when Razorpay reports the full amount as refunded. A requested, failed or partial refund changes nothing. The student is removed from the open room and gets no new room token. Attendance, payment and registration are kept, and the seat stays taken until the registration is deleted.
- This needs the refund events of the [webhook](../server/RAZORPAY_WEBHOOK_SETUP.md). For a missed event or an older refund, choose **Check refund** in the student list of the seminar.
- An administrator with the `access` permission can grant live access by hand, with a reason. It is recorded with name and time, does not change the payment, and can be withdrawn.

## Razorpay

- An order is marked paid only after the server has checked the signature and confirmed the captured payment with Razorpay. The browser alone cannot do this.
- Three ways lead to the same check: the browser after checkout, the signed webhook, and a lookup of unpaid orders whose webhook never arrived. A payment is recorded once.
- After a failed payment, `/payment-failed` lets the student try again with the same registration. If Razorpay took the payment but the server could not confirm it, the page asks the student not to pay again.
- Setup: test keys and `RAZORPAY_MODE=test` first, automatic capture on, and the webhook from [the webhook guide](../server/RAZORPAY_WEBHOOK_SETUP.md). For live use, change mode, keys and webhook secret together.
- The application never refunds. It lists duplicate payments and events that need a decision under **Payments**.

## Messages

| Message | Email | WhatsApp | Sent when |
|---|---|---|---|
| Registration | Yes | Paused until the template is checked | After registration, if "Registration confirmation" is on |
| Payment confirmation and receipt | Yes, one email with PDF | `starsteps_payment_success` with PDF | After payment, always |
| Payment failed | Optional | No | 10 minutes after a failure, if "Payment failed" is on, the student has not paid, and message retries are on |
| Payment reminder | Optional, if "Payment pending" is on | `starsteps_payment_reminder_2` | Only with the reminder scheduler |
| New seminar date | Yes | `starsteps_seminar_rescheduled`, paused until approved | At once after the change |
| Seminar cancelled | Yes | `starsteps_seminar_cancelled`, paused until approved | At once after the cancellation |
| Admin password link | Yes | No | Invitation or forgotten password |
| Login code | Yes | No | On request |

Seminar reminders, feedback requests and the other switches marked "Not available yet" do nothing.

### Failures and retries

- **Registration, payment-failure and seminar-change messages** are stored before they are sent. Failures appear under **Notifications → Messages not delivered**, where they can be sent again or dismissed. Automatic retries need `ENABLE_NOTIFICATION_RETRY_SCHEDULER=true`.
- **Receipts** without any delivery appear under **Payments → Undelivered receipts**. Automatic retries need `ENABLE_RECEIPT_RETRY_SCHEDULER=true`.
- **Reminders** need `ENABLE_PAYMENT_REMINDER_SCHEDULER=true`.
- Attempts and intervals are set under **Automations**. Defaults: 5 attempts, 8 for receipts, 5 minutes between them, doubling except for reminders.
- A retry never creates or changes a payment.

### Resend

Verify the domain, set `RESEND_API_KEY` and `EMAIL_FROM`, and register with your own address. A repeated send of the same email within 24 hours is recognized by Resend and not delivered twice.

### Meta WhatsApp

1. Get the templates approved in language `en`:

| Template | Variables in the text, in this order | Other parts |
|---|---|---|
| `starsteps_payment_reminder_2` | Student name | Button address `https://starsteps.in/{{1}}`; the server adds `pay/<code>` |
| `starsteps_payment_success` | Student name, amount, date, payment ID, method, `Star Steps`, seminar name | PDF as document header |
| `starsteps_registration_success` | As approved in Meta | None |
| `starsteps_seminar_rescheduled` | Student name, seminar name, old time, new time | None |
| `starsteps_seminar_cancelled` | Student name, seminar name, time, reason | None |

2. **Registration template:** its real variable order is not recorded in this project. Open it in Meta, enter the same order under **Automations → Registration confirmation (WhatsApp)**, save, and only then start that automation. The two seminar templates do not exist in Meta yet: create them there, compare the variables, then start their automations.
3. Add the webhook and subscribe to `messages`. It reports delivered, read and failed messages.
4. Set `WHATSAPP_DRY_RUN=false`. Until then nothing is sent and no receipt is uploaded.

If Meta does not answer in time, the message may have arrived. It is never repeated automatically.

### Cloudflare R2

Private bucket, token limited to it with Object Read & Write. Receipts are PDF files with a name that cannot be guessed. WhatsApp gets a signed link valid for one hour. An upload failure leaves the payment paid, and the receipt is still emailed.

## LiveKit

- Use one LiveKit Cloud project for the URL, key and secret, and add the webhook from the [deployment guide](deployment/HOSTINGER_VPS_DEPLOYMENT.md#webhook-addresses).
- Only students with a paid registration for that seminar, or with access granted by an administrator, can join. They can watch, listen and send chat data. Camera and microphone are off until the host allows them.
- Rooms accept 101 participants: 100 students and the host. **This is a setting, not a tested capacity.** Rehearse with real connections and check the limits of the LiveKit plan.
- Attendance comes from signed webhooks. A reconnection adds a visit, and the end of the room closes visits whose leave event was lost.

## Reminder scheduler

It is off by default and must stay off in production until WhatsApp has been tested live. The steps are in [section 8 of the deployment guide](deployment/HOSTINGER_VPS_DEPLOYMENT.md#8-background-jobs).
