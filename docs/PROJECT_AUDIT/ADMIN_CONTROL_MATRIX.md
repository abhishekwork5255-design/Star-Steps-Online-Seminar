# Admin Control Matrix

| Functionality | Existing Implementation | Current Admin Control | Required Admin Control | Backend Changes | Frontend Changes |
|---|---|---|---|---|---|
| Student registration | `POST /registrations`, `Registration` model | View/search registrations only | View, filter, edit status, add notes, archive/delete safely | Add protected detail/update/archive endpoints and audit log | Student detail and safe archive/delete UI |
| WhatsApp sending | Meta service, reminder and payment-success hard-coded calls | WhatsApp channel enable and preview text; no send status event integration | Send/resend/pause/resume, template selection, preview, logs | Automation and communication-run models/APIs | Automation and communication centre |
| Email notifications | Resend service; registration and receipt routes | Enable, subject, HTML template, event toggles | Send/resend/pause/resume, templates, mapping, schedule | Automation models/APIs and route integration | Template/editor/schedule UI |
| Payment reminders | Payment reminder setInterval service | None | Enable/disable, initial delay, repeat, max attempts, retry interval, global pause | Move config to database; durable job/run model | Automation settings with preview |
| Template selection | Hard-coded WhatsApp names; email text model | Email subject/template and WhatsApp preview field only | Approved WhatsApp template catalog, language, variable mapping | Template catalog/configuration validation | Template picker and variable mapper |
| Student deletion | No implementation | None | Archive by default; explicit retention-safe delete | Protected archive/delete with dependencies/audit | Confirmation and archive/delete UI |
| Seminar fee | PaymentSettings route/UI | Read/update fee | Fee history, effective date, currency | Add history/audit and validation | Fee history and preview |
| Seminar scheduling | Registration date/time/slot fields | Records visible in registration table | Configure seminars and student assignment/reminders | Seminar model and protected endpoints | Seminar management UI |
| Notification logs | NotificationLog 100 rows | View latest 100; counts only | Filter by channel/status/date/student/template; resend | Expand schema and pagination/export | Filterable history/detail |
| Event toggles | Boolean fields in NotificationSettings | Edit/save booleans | Link toggles to real automation definitions | Remove or migrate ambiguous booleans | Automation matrix instead of raw event list |
| Settings audit | Mongoose timestamps only | None | Actor, timestamp, before/after values | Audit model and middleware | Change history panel |
| Payment status | Payment route | None | View status, retry receipt, stop reminders | Protected payment detail/actions | Payment management UI |

## Implemented automation controls

- Admin can pause/resume the seeded payment reminder and registration confirmation definitions.
- Admin can edit channel, template name/language, initial delay, repeat frequency, maximum attempts, retry interval, and stop conditions.
- Admin can preview payload shape through the preview endpoint.
- Admin can resend registration confirmation email and view communication history.
- Automation changes are written to `AutomationAudit` with actor and before/after state.

## Current security limitations

- Admin dashboard key is stored in browser `sessionStorage`.
- API-key middleware is separate from cookie-session middleware.
- `/admin/auth` routes are present but not mounted.
- Public `GET /registrations` exposes all registration records without authentication.
- Admin API-key endpoints require a shared key, not user identity.
- No role system or per-admin audit actor exists.
