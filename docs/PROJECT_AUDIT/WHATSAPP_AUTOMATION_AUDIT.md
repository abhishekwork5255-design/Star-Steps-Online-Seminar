# WhatsApp Automation Audit

**Status:** Payment reminders are configurable through an Automation record. Template names are still set in the sending services.

## Inventory

| Name/template | Trigger | Stage | Language | Variables | Delay | Repeat/retries | Stop conditions | Logging |
|---|---|---|---|---|---|---|---|---|
| `starsteps_payment_reminder_2` | Due Payment reminder with `status=created`, reminders active, `reminderNextAt<=now` | Payment Pending | `en` | `{{1}} studentName`; URL button suffix `pay/<token>` | Defaults: 5 minutes after create-order; retry 5 minutes on failure; repeats every 6 hours after success | Stops after 5 failed attempts by default | Paid; remindersStopped; newer pending payment; missing registration | `CommunicationLog` |
| `starsteps_payment_success` | Valid captured Razorpay payment in `/payments/verify` | Payment Successful | `en` | Student name, amount, payment date, payment ID, payment method, `Star Steps`, seminar name; PDF document header | Immediate | Normal once per channel; sent flag allows repeat verify to retry unsent channel | `receiptWhatsAppSent=true` | `CommunicationLog` |
| `starsteps_registration_success` | No sending trigger found | Registration Completed (claimed only) | Claimed English by frontend | Unknown/none in actual implementation | Not configured | Not configured | No implementation | Not sent |
| `starsteps_test` | Manual test script only | Test | `en_US` | Test values `John`, `your email address` | Immediate | Manual once | Manual script/dry-run guard | No delivery log |
| Text sender | Manual test script or backward-compatible service call | Test | Not applicable | Free text | Immediate | Manual once | Dry run | No delivery log |

## Sending behavior

Meta templates are sent through `sendMetaWhatsAppTemplate`:

- WhatsApp defaults to dry-run unless `WHATSAPP_DRY_RUN === "false"`.
- Access token, phone number ID, and API version are required.
- Destination strips non-digits and requires 8-15 digits.
- Template name must match lowercase letters, digits, and underscore.
- Default language is `en_US`; reminder and success explicitly use `en`.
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

Reminders stop after the configured number of failed attempts (default 5; 0 means unlimited). A successful reminder can repeat until payment or another stop condition.

## Requested controls vs actual controls

| Control | Current behavior |
|---|---|
| Send/resend | Admin manual-send endpoint per registration |
| Pause individual | No field or route |
| Resume individual | Token itself does not expose an admin pause/resume |
| Pause all | Implemented by pausing the automation |
| Stop after payment | Implemented |
| Stop for cancellation/archive/delete/opt-out | Implemented for permanent deletion only |
| Communication history | Implemented for reminder and receipt WhatsApp |

## Implemented configurable controls

The `payment_reminder` Automation record now controls active status, initial delay, repeat frequency, maximum attempts, and retry interval. While paused, pending reminders are held and keep their schedule. Successful/failing sends update communication history and automation counters. The database remains the live source of truth after the admin saves an automation.
