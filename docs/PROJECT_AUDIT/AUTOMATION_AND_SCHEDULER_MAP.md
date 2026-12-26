# Automation and Scheduler Map

## Existing scheduler

| Item | Value |
|---|---|
| Job | Payment reminder polling |
| Service | `server/src/services/notifications/payment-reminder.service.ts` |
| Start guard | `ENABLE_PAYMENT_REMINDER_SCHEDULER=true` |
| Poll frequency | 30 seconds |
| Batch | 10 due payments |
| Initial delay | Configurable; default 5 minutes after `create-order` |
| Normal repeat | Configurable; default 6 hours after success |
| Failure retry | Configurable; default 5 minutes |
| Maximum attempts | Configurable; default 5 sent reminders per registration, and separately 5 failed attempts per order. 0 also means 5 |
| Lease | 2 minutes |
| Duplicate prevention | MongoDB atomic lease, newest-pending-payment check and per-registration payment lock |
| Restart behavior | Reprocesses persisted due records on startup |
| Multi-instance behavior | Lease reduces duplicate send races but there is no distributed-lock owner; a 2-minute lease can expire and allow another instance |

## Database fields controlling reminders

| Field | Purpose |
|---|---|
| `status` | Only `created` reminders are eligible |
| `remindersStopped` | Explicit global stop for this payment/registration |
| `reminderNextAt` | Next eligible execution |
| `reminderLeaseUntil` | Prevent concurrent processing |
| `reminderTokenHash` | Single-use resume token hash |
| `reminderCount` | Counted just before sending; taken back if the send fails. Carried over to a new order |
| `reminderFailureCount` | Incremented after a failed send |

Timing, attempt limits and pause state live on the Automation record rather than on the Payment; changes are written to `AutomationAudit`.

## Trigger map

| Trigger | Execution |
|---|---|
| Server starts with env enabled | `startPaymentReminderScheduler()` processes immediate due records and starts interval |
| Payment order created | `reminderNextAt=now+initial delay` |
| Reminder send succeeds | `reminderNextAt=now+repeat interval`, or none after the last allowed reminder. The last link keeps working |
| Registration cancelled, or seminar started (Indian time) | reminders stop and the link expires |
| Reminder send fails | `reminderNextAt=now+retry interval`, failure count increments |
| Payment becomes paid | all registration reminders stop |
| New order is created | older created payments stop |
| Resume link creates or reuses order | same payment resumes with `reminderNextAt=now+initial delay` |
| Registration permanently deleted | reminders for its payments stop |

## Database-backed reminder configuration

The `payment_reminder` Automation document is now read at order creation and during each reminder attempt. Its fields control:

- initial delay
- repeat frequency
- retry interval
- maximum attempts
- active/paused status

The existing in-process polling scheduler remains. It is no longer the source of truth for configured timing, and successful/failing attempts update communication and automation counters.

## Unpaid seats

`seat-hold.service.ts`, only with `ENABLE_SEAT_EXPIRY_SCHEDULER=true`. It checks ended holds every 30 seconds by default, one process at a time. See [Unpaid seats](../INTEGRATIONS.md#unpaid-seats).

## Non-scheduler jobs

- Registration messages: stored as `NotificationJob` with the registration, sent at once, and repeated by `notification-job.service.ts` only when `ENABLE_NOTIFICATION_RETRY_SCHEDULER=true`. This job also sends payment-failure emails
- Seminar change notices: stored as `NotificationJob` with the change, sent in the background directly afterwards, and repeated like registration messages
- Payment receipt email/WhatsApp/PDF: direct awaited work inside verify route. Failures are retried by `receipt-retry.service.ts` only when `ENABLE_RECEIPT_RETRY_SCHEDULER=true`: up to 8 attempts by default, first after 5 minutes, then doubling. Both values are set under Automations
- Razorpay webhook events: persisted, then processed by an in-process recovery worker. The same worker looks up unpaid orders whose webhook never arrived
- No cron, BullMQ, Redis queue, or separate worker process

## Proposed system requirements

A configurable automation system should:

- move schedule values to MongoDB;
- persist automation definitions and per-student automation runs;
- use unique job/run keys;
- reconcile pending jobs after schedule edits;
- pause/resume without deleting audit history;
- stop on payment/cancel/archive/opt-out;
- cap retries and prevent duplicate sends;
- record every attempt;
- support distributed workers and ownership leases;
- include an administrator ID and timestamps for configuration changes (done).
