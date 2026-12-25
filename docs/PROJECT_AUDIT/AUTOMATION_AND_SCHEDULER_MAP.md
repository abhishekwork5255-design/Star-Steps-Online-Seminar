# Automation and Scheduler Map

## Existing scheduler

| Item | Value |
|---|---|
| Job | Payment reminder polling |
| Service | `server/src/services/notifications/payment-reminder.service.ts` |
| Start guard | `ENABLE_PAYMENT_REMINDER_SCHEDULER=true` |
| Poll frequency | 30 seconds |
| Batch | 10 due payments |
| Initial delay | 2 minutes after `create-order` |
| Normal repeat | 1 hour after success |
| Failure retry | 5 minutes |
| Maximum attempts | Not configured |
| Lease | 2 minutes |
| Duplicate prevention | MongoDB atomic lease and newest-pending-payment check |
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
| `reminderCount` | Incremented only after successful send |

There is no `reminderMaxAttempts`, `reminderInterval`, `retryInterval`, pause, status, or admin-audit field.

## Trigger map

| Trigger | Execution |
|---|---|
| Server starts with env enabled | `startPaymentReminderScheduler()` processes immediate due records and starts interval |
| Payment order created | `reminderNextAt=now+2m` |
| Reminder send succeeds | `reminderNextAt=now+1h`, count increments |
| Reminder send fails | `reminderNextAt=now+5m`, count unchanged |
| Payment becomes paid | all registration reminders stop |
| New order is created | older created payments stop |
| Resume link creates order | same payment resumes with `reminderNextAt=now+1h` |

## Database-backed reminder configuration

The `payment_reminder` Automation document is now read at order creation and during each reminder attempt. Its fields control:

- initial delay
- repeat frequency
- retry interval
- maximum attempts
- active/paused status

The existing in-process polling scheduler remains. It is no longer the source of truth for configured timing, and successful/failing attempts update communication and automation counters.

## Non-scheduler jobs

- Registration email: direct awaited send in POST route
- Payment receipt email/WhatsApp/PDF: direct awaited work inside verify route
- No cron, BullMQ, Redis queue, separate worker, retry queue, or webhook workflow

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
- include an administrator ID and timestamps for configuration changes.
