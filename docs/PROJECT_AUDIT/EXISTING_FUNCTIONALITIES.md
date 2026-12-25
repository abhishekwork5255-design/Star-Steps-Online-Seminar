# Existing Functionalities

## Public website

| Feature | Frontend | Backend | Database |
|---|---|---|---|
| Seminar information and FAQs | `App.tsx` | None | None |
| Student registration | `submitRegistration` in `App.tsx` | `POST /api/v1/registrations` | `Student`, `Registration` |
| Contact/phone capture | `react-phone-number-input` | Registration route validates only non-empty `phone` | `Registration.phone` |
| Razorpay payment | `startPayment` in `App.tsx` | `POST /api/v1/payments/create-order`, `/verify` | `Payment`, `Registration` |
| Payment success confirmation | `PaymentSuccessPage` | Verify route response | `Payment` |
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
| Pending-order retirement | Older `created` payments are marked reminders stopped |
| Signature verification | HMAC SHA-256 timing-safe comparison |
| Authoritative verification | Razorpay payment fetch checks order, amount, currency, captured status |
| Receipt | PDF generation, email, WhatsApp document header |
| Repeat verify handling | No duplicate WhatsApp/email is expected when sent flags are already true |

## Notifications

| Feature | Implementation |
|---|---|
| Email registration confirmation | Registration route, enabled by `emailEnabled` |
| Payment receipt email | Verify route, no notification-settings check |
| Payment reminder WhatsApp | In-process reminder scheduler |
| Payment-success WhatsApp receipt | Verify route |
| Notification history | `NotificationLog` only for registration email success/failure |
| WhatsApp reminder history | Not recorded in `NotificationLog` |
| WhatsApp receipt history | Not recorded in `NotificationLog` |
| Meta dry-run | Default suppression unless `WHATSAPP_DRY_RUN=false` |

## Admin

| Feature | Implementation |
|---|---|
| API-key connection | Browser stores key in `sessionStorage` |
| Registration list/search | Public `GET /registrations` + frontend filtering |
| Notification settings | `GET/PUT /notifications/settings` |
| Notification history | `GET /notifications/logs` |
| Seminar fee | `GET/PUT /payments/settings` |
| Automation configuration | `GET/PUT /notifications/automations` | List, preview, edit timing/template/state; pause/resume |
| Communication history | `GET /notifications/communication` | Filterable latest 200 rows in the admin automation tab |
| Manual resend | `POST /notifications/automations/:key/send/:registrationId` | Registration confirmation email resend |
| Overview metrics | Frontend-only counts |
| Student delete/archive | Not implemented |
| Individual resend | Not implemented |
| Automation pause/resume | Not implemented |
| Payment reminder controls | No admin route or UI |
| Template selection | Only free-text email subject/template and WhatsApp preview fields |
| Audit/change history | Not implemented |

## Authentication

Two independent mechanisms exist:

- Dashboard API-key auth: `x-admin-api-key` against `ADMIN_API_KEY`
- Cookie-session auth: `/admin/auth/login`, `/admin/auth/me`, `/admin/auth/logout`

The dashboard currently uses the API-key mechanism. The session routes exist but are not mounted in `server.ts`.
