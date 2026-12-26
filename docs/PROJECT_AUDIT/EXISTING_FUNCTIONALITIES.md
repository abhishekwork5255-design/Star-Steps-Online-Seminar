# Existing Functionalities

## Public website

| Feature | Frontend | Backend | Database |
|---|---|---|---|
| Seminar information and FAQs | `App.tsx` | None | None |
| Student registration | `submitRegistration` in `App.tsx` | `POST /api/v1/registrations` | `Student`, `Registration` |
| Contact/phone capture | `react-phone-number-input` | Registration route validates only non-empty `phone` | `Registration.phone` |
| Razorpay payment | `startPayment` in `App.tsx` | `POST /api/v1/payments/create-order`, `/verify` | `Payment`, `Registration` |
| Payment success confirmation | `PaymentSuccessPage` | Verify route response | `Payment` |
| Failed or unconfirmed payment | `PaymentFailedPage` | None; keeps details in the browser tab | None |
| Abandoned-payment resume | `PaymentResumePage` | `POST /payments/resume/:token/create-order` | `Payment` |
| Registration confirmation email | Not direct | Registration route | `NotificationLog`, `NotificationSettings` |

## Student identity

| Feature | Implementation |
|---|---|
| Reuse student | `Student` uniqueness by normalized email and normalized name |
| New student ID | `SS-<Indian calendar year>-<6-digit sequence>` |
| Counter | `StudentCounter` document keyed by year |
| Registration link | `Registration.student` and `Registration.studentId` |

## Payments

| Feature | Implementation |
|---|---|
| Dynamic fee | `PaymentSettings.seminarFee`, default 99 INR |
| Order creation | Razorpay orders API |
| Paid prevention | Existing `paid` Payment returns HTTP 409 |
| Pending-order retirement | A still-valid order is reused; when a new order is needed, older `created` payments are superseded |
| Signature verification | HMAC SHA-256 timing-safe comparison |
| Authoritative verification | Razorpay payment fetch checks order, amount, currency, captured status |
| Receipt | PDF generation, email, WhatsApp document header |
| Repeat verify handling | Claims and leases prevent duplicate receipts; covered by automated tests |

## Notifications

| Feature | Implementation |
|---|---|
| Registration messages | Stored as `NotificationJob` with the registration, sent at once, listed on failure |
| Payment-failure email | Optional; needs the message retry scheduler |
| Payment receipt email | Verify route, no notification-settings check |
| Payment reminder WhatsApp and optional email | In-process reminder scheduler |
| Payment-success WhatsApp receipt | Verify route |
| Notification history | `NotificationLog` for registration email; `CommunicationLog` for registration, reminder and receipt messages |
| WhatsApp reminder history | Recorded in `CommunicationLog` |
| WhatsApp receipt history | Recorded in `CommunicationLog` |
| Meta dry-run | Default suppression unless `WHATSAPP_DRY_RUN=false` |

## Admin

| Feature | Implementation |
|---|---|
| Admin sign-in | Individual accounts with permissions; HttpOnly cookie for a session stored on the server |
| Admin accounts, audit log | `/admin/accounts`, `/admin/audit-log` (Super Admin only) |
| Seat holds, late payments, refunds, manual access | `/admin/access`, `/payments/late-payments` |
| Registration list/search | `GET /registrations` (admin session required) + frontend filtering |
| Notification settings | `GET/PUT /notifications/settings` |
| Notification history | `GET /notifications/logs` |
| Seminar fee | `GET/PUT /payments/settings` |
| Automation configuration | `GET/PUT /notifications/automations` | List, preview, edit timing/template/state; pause/resume |
| Communication history | `GET /notifications/communication` | Filterable latest 200 rows in the admin automation tab |
| Manual resend | `POST /notifications/automations/:key/send/:registrationId` | Registration messages and payment reminder |
| Failed messages | `GET /notifications/failed`, `POST /notifications/failed/:id/retry` and `/dismiss` | "Messages not delivered" |
| Overview metrics | Frontend-only counts |
| Registration deletion | `POST /registrations/bulk-delete` (admin session required); archive is not implemented |
| Individual resend | Registration confirmation email; any failed message; undelivered receipts |
| Automation pause/resume | Implemented |
| Payment reminder controls | Through the `payment_reminder` automation |
| Template selection | Only free-text email subject/template and WhatsApp preview fields |
| Audit/change history | `AuditLog` for all administrative changes; `AutomationAudit` with before/after values for automations |

## Authentication

- Admin dashboard: `/admin/auth`, with an HttpOnly cookie, sessions stored on the server and a permission check per route. See [Admin accounts](../ADMIN_ACCOUNTS.md)
- Seminar portal: one-time email code, followed by a separate student session

The earlier API-key mechanism is no longer used by the dashboard or any route.
