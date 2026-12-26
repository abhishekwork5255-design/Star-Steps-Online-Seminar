# Implementation Plan

**Audit approved and implementation started.** The initial automation-control implementation is complete for the core data/API/admin surface; broader seminar and durable-worker work remains.

## Implemented in this phase

- `Automation`, `AutomationRun`, `CommunicationLog`, and `AutomationAudit` Mongoose models
- Protected automation list, preview, update, pause/resume, audit, communication history, and manual-send APIs
- Database-backed payment reminder initial delay, repeat frequency, retry interval, maximum attempts, and active status
- Communication history for registration email and payment reminder/receipt events where a send is attempted
- Admin Automations tab for editing timing/template settings and viewing communication attempts
- Manual resend for registration confirmation email
- Payment and registration routes now honor the registration/payment automation active state

## Required modifications

1. Add a durable Automation model and per-student automation-run model.
2. Define real trigger enums and stop-condition enums rather than the existing loose event booleans.
3. Replace in-memory hard-coded reminder constants with database configuration.
4. Add communication history records for WhatsApp and email, including template name, attempt, provider ID/error, next attempt, and automation/run ID.
5. Add an admin automation configuration UI with preview and save confirmation.
6. Add pause/resume global, automation, and student controls.
7. Add manual send/resend with idempotency and audit.
8. Add template catalog and variable mapping validation.
9. Add seminar scheduling/reminder/completion workflows.
10. Add archive controls. (Done: the registration list is protected and safe permanent deletion is implemented.)
11. Add who/when audit for settings changes. (Done: `AuditLog` and individual admin accounts.)
12. Replace or supplement the setInterval worker with persisted job scheduling suitable for deployment restarts and multiple instances.

## Database changes

Proposed collections:

- `AutomationDefinition`: name, description, trigger, stage, channel, template, variable map, timing, retry, active status
- `AutomationRun`: automation, registration/student/payment, status, next attempt, attempt count, lease, stop reason
- `CommunicationLog`: channel, recipient, template, event, status, attempts, provider response/error
- `AutomationAudit`: actor, before/after, timestamp
- `Seminar`: seminar name/date/time/slot/status

Existing models should remain compatible during migration. Existing `NotificationSettings.events` and `Payment` fields can serve as migration inputs but should not remain the final source of truth.

## APIs

- CRUD automation definitions
- Preview automation result
- Pause/resume automation
- Pause/resume student
- Global pause/resume
- Manual send/resend
- Communication history filter/detail
- Payment reminder status and stop/restart
- Template catalog
- Protected student detail/archive/delete
- Seminar CRUD (done: `/admin/seminars` and public `/seminars`)

## UI modules

- Automation list/cards
- Configuration editor
- Trigger/condition editor
- Template picker and variable mapping
- Delay/repeat/retry fields
- Preview panel
- Status, next execution, last execution, success/failure counts
- Communication history
- Individual and global pause controls
- Change history
- Registration and payment detail actions

## Safeguards

- Idempotency key per automation run/attempt
- Atomic lease and unique send key
- Reconcile existing runs when schedule changes
- No duplicate pending runs
- Stop on paid/cancelled/archived/deleted/opt-out
- Validate template and variables against approved provider catalogs
- Default live WhatsApp sends to off until verified
- Repeated verify must not duplicate receipts
- Every manual send requires confirmation and audit

## Testing strategy

- Unit test template rendering and variable mapping
- Unit test due-run scheduling and retry calculation
- Integration test registration email success/failure
- Integration test Razorpay signature and payment fetch checks
- Integration test reminder stop conditions
- Integration test payment success receipt idempotency
- Integration test resume token consumption and restoration
- Admin authorization tests
- Scheduler restart catch-up test
- Duplicate-worker/lease test
- UI configuration preview test
- Build/typecheck frontend and backend

## Suggested implementation order

1. Establish durable run/history models and an admin-authenticated API.
2. Wrap existing behavior in automation definitions with migration defaults.
3. Implement payment reminder configuration and manual controls.
4. Implement communication history and resend.
5. Implement WhatsApp/email template mappings.
6. Implement seminar reminders/completion.
7. Add archive/deletion and payment controls.
