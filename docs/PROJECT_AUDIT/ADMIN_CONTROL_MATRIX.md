# Admin Control Matrix

| Functionality | Existing Implementation | Current Admin Control | Required Admin Control | Backend Changes | Frontend Changes |
|---|---|---|---|---|---|
| Student registration | `POST /registrations`, `Registration` model | View/search registrations; bulk permanent deletion with confirmation | View, filter, edit status, add notes, archive | Add protected detail/update/archive endpoints and audit log | Student detail and archive UI |
| WhatsApp sending | Meta service, reminder and payment-success hard-coded calls | WhatsApp channel enable and preview text; no send status event integration | Send/resend/pause/resume, template selection, preview, logs | Automation and communication-run models/APIs | Automation and communication centre |
| Email notifications | Resend service; registration and receipt routes | Enable, subject, HTML template, event toggles | Send/resend/pause/resume, templates, mapping, schedule | Automation models/APIs and route integration | Template/editor/schedule UI |
| Payment reminders | Payment reminder setInterval service using the `payment_reminder` Automation record | Pause/resume, initial delay, repeat, max attempts, retry interval | Per-student pause | Durable job/run model | Per-student controls |
| Template selection | Hard-coded WhatsApp names; email text model | Email subject/template and WhatsApp preview field only | Approved WhatsApp template catalog, language, variable mapping | Template catalog/configuration validation | Template picker and variable mapper |
| Student deletion | `POST /registrations/bulk-delete` (admin session, transactional) | Permanently delete selected registrations, with an audit entry; a student is removed only when no registration remains; payment records are kept | Archive by default | Archive endpoint | Archive UI |
| Seminar fee | PaymentSettings route/UI | Read/update fee | Fee history, effective date, currency | Add history/audit and validation | Fee history and preview |
| Seminar scheduling | `Seminar` and `SeminarSession` models, `/admin/seminars` and live-seminar endpoints | Create, edit, publish, open/close, reschedule and cancel seminars; capacity; registrations; create, start and end live sessions; moderation; attendance | Seminar reminders | Reminder workflow | Reminder controls |
| Notification logs | NotificationLog 100 rows | View latest 100; counts only | Filter by channel/status/date/student/template; resend | Expand schema and pagination/export | Filterable history/detail |
| Event toggles | Boolean fields in NotificationSettings | Edit/save booleans | Link toggles to real automation definitions | Remove or migrate ambiguous booleans | Automation matrix instead of raw event list |
| Settings audit | `AuditLog`, written by the routes | Audit log for Super Admins, by area | Export | None | None |
| Admin accounts | `Admin`, `AdminSession`, `/admin/accounts` | Invite, change, activate and deactivate; roles and permissions; end sessions | Second factor | Second sign-in step | Second sign-in step |
| Unpaid seats, refunds and access | Seat scheduler, refund webhook, `AccessGrant`, `/admin/access` | See holds, released seats, late payments and refunds; give a seat; grant or withdraw access; ask Razorpay about refunds | None | None | None |
| Payment status | Payment and student-journey routes | View payment history per registration; send or close undelivered receipts of deleted registrations | Retry any receipt, stop reminders | Further protected payment actions | Payment management UI |

## Implemented automation controls

- Admin can pause/resume the seeded payment reminder and registration confirmation definitions.
- Admin can edit channel, template name/language, initial delay, repeat frequency, maximum attempts, retry interval, and stop conditions.
- Admin can preview payload shape through the preview endpoint.
- Admin can send failed registration messages again or dismiss them, and set the variables of the WhatsApp registration template.
- Admin can resend registration confirmation email and view communication history.
- Automation changes are written to `AutomationAudit` with actor and before/after state.

## Resolved security issues

Verified against the source code and automated tests on 2026-12-25:

- The registration list requires an authenticated admin session.
- The dashboard signs in through `/admin/auth` and uses an HttpOnly session cookie; no admin key is kept in the browser.
- Every administrator has an own account with a role and permissions. Sessions are stored and can be ended on the server, and admin login is rate limited.
- Notification, payment-administration, student-journey, live-seminar administration and bulk-deletion endpoints require an admin session.
- Administrator access no longer uses the shared API key; the old API-key middleware is not used by any route.

## Current security limitations

- The shared password works until the first Super Admin is created. See [Admin accounts](../ADMIN_ACCOUNTS.md).
- There is no second factor for administrators.
