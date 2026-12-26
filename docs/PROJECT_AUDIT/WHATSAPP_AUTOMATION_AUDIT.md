# WhatsApp Automation Audit

**Status:** Payment reminders are configurable through an Automation record. Template names are still set in the sending services.

## Inventory

| Name/template | Trigger | Stage | Language | Variables | Delay | Repeat/retries | Stop conditions | Logging |
|---|---|---|---|---|---|---|---|---|
| `starsteps_payment_reminder_2` | Due Payment reminder with `status=created`, reminders active, `reminderNextAt<=now` | Payment Pending | `en` | `{{1}} studentName`; URL button suffix `pay/<token>` | Defaults: 5 minutes after create-order; retry 5 minutes on failure; repeats every 6 hours after success | Stops after 5 failed attempts by default | Paid; remindersStopped; newer pending payment; missing registration | `CommunicationLog` |
| `starsteps_payment_success` | Valid captured Razorpay payment in `/payments/verify` | Payment Successful | `en` | Student name, amount, payment date, payment ID, payment method, `Star Steps`, seminar name; PDF document header | Immediate | Normal once per channel; sent flag allows repeat verify to retry unsent channel | `receiptWhatsAppSent=true`. Reopened if Meta later reports a failure | `CommunicationLog` |
| `starsteps_registration_success` | Registration created | Registration Completed | `en` | Set under Automations. **The approved order is unknown, so this automation starts paused** | Immediate | 5 attempts by default, only with the message retry scheduler | Cancelled or deleted registration | `CommunicationLog`, `NotificationJob` |
| `starsteps_seminar_rescheduled` | New date, time or timezone | Registration Completed | `en` | Student name, seminar name, old time, new time. **Not created in Meta yet, so this automation starts paused** | Immediate | 5 attempts by default, only with the message retry scheduler | Cancelled, expired or deleted registration, newer change, or seminar started | `CommunicationLog`, `NotificationJob` |
| `starsteps_seminar_cancelled` | Cancellation | Seminar Cancelled | `en` | Student name, seminar name, time, reason. **Not created in Meta yet, so this automation starts paused** | Immediate | As above | Deleted registration | `CommunicationLog`, `NotificationJob` |
| `starsteps_test` | Manual test script only | Test | `en_US` | Test values `John`, `your email address` | Immediate | Manual once | Manual script/dry-run guard | No delivery log |
| Text sender | Manual test script or backward-compatible service call | Test | Not applicable | Free text | Immediate | Manual once | Dry run | No delivery log |

## Sending behavior

Meta templates are sent through `sendMetaWhatsAppTemplate`:

- WhatsApp defaults to dry-run unless `WHATSAPP_DRY_RUN === "false"`.
- Access token, phone number ID, and API version are required.
- Destination strips non-digits and requires 8-15 digits.
- Template name must match lowercase letters, digits, and underscore.
- Default language is `en_US`; reminder and success explicitly use `en`.
- If Meta gives no answer within 10 seconds, the message may have arrived. It is not repeated automatically.
- In dry-run mode nothing is sent or uploaded, and reminders wait without using attempts.
- Delivery reports only move a status forward: submitted, sent, delivered, read.
- Meta API failures throw and, for reminders, schedule a retry after the configured interval (default 5 minutes).

## Payment reminder exact behavior

The scheduler polls every 30 seconds and processes up to 10 due records per cycle.

Each due record requires:

- `status=created`
- `remindersStopped != true`
- `reminderNextAt <= now`
- no active lease or expired lease

It obtains a 2-minute MongoDB lease. The record is stopped if:

- another paid payment exists;
- it is no longer the newest pending payment for the registration;
- the registration is missing.

Before sending, it creates a random token and saves its hash. It rechecks paid state immediately before send.

On send success:

- `reminderCount` increments;
- `reminderNextAt` moves by the configured repeat interval (default 6 hours);
- lease expires/clears.

On send failure:

- reminder token and lease are cleared;
- `reminderNextAt` moves by the configured retry interval (default 5 minutes);
- `reminderFailureCount` increments.

Reminders stop after the configured number of failed attempts (default 5; 0 also means 5), and after 5 sent reminders per registration.

## Requested controls vs actual controls

| Control | Current behavior |
|---|---|
| Send/resend | Admin manual-send endpoint per registration |
| Pause individual | No field or route |
| Resume individual | Token itself does not expose an admin pause/resume |
| Pause all | Implemented by pausing the automation |
| Stop after payment | Implemented |
| Stop for cancellation/archive/delete/opt-out | Implemented for cancellation and permanent deletion. Archive and opt-out do not exist |
| Communication history | Implemented for reminder and receipt WhatsApp |

## Implemented configurable controls

The `payment_reminder` Automation record now controls active status, initial delay, repeat frequency, maximum attempts, and retry interval. While paused, pending reminders are held and keep their schedule. Successful/failing sends update communication history and automation counters. The database remains the live source of truth after the admin saves an automation.
