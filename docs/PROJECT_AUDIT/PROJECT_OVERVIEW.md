# Project Overview

**Audit date:** 2026-12-12

This document describes the currently implemented system. It distinguishes verified source behaviour from proposed future configuration.

## Architecture

```text
Browser
  ├── Public website and registration form
  ├── Razorpay hosted checkout
  ├── Resume-payment route (/pay/:token)
  └── Admin dashboard (/admin)
        │
        │ HTTP + x-admin-api-key
        ▼
Express API (/api/v1)
  ├── Registration routes
  ├── Payment routes
  ├── Notification routes
  └── Admin authentication routes
        │
        ├── MongoDB/Mongoose
        ├── Razorpay API
        ├── Resend email API
        ├── Meta WhatsApp Graph API
        └── Cloudflare R2
```

The frontend is a Vite SPA. Routing is implemented by pathname checks in `client/web/src/App.tsx`; `react-router-dom` is installed but not used for the main application routes.

## Frontend structure

| Area | Implementation |
|---|---|
| Public website | `client/web/src/App.tsx`, `App.css` |
| Payment confirmation | `PaymentSuccessPage` in `App.tsx` |
| Single-use resume checkout | `PaymentResumePage` in `App.tsx` |
| Admin dashboard | `AdminDashboard.tsx`, `AdminDashboard.css` |
| About content | `components/AboutSection.tsx` |
| Entry point | `main.tsx` |

The public form resets after registration and exposes a separate **Pay Now** button through `pendingRegistrationId`.

## Backend structure

| Area | Implementation |
|---|---|
| Server/bootstrap | `server/src/server.ts` |
| MongoDB | `server/src/config/db.ts` |
| Student IDs | `server/src/services/students/student-id.service.ts` |
| Registrations | `server/src/routes/registration.routes.ts` |
| Payments | `server/src/routes/payment.routes.ts` |
| Notification settings/logs | `server/src/routes/notification.routes.ts` |
| Admin login/session | `server/src/routes/adminAuth.routes.ts`, `server/src/middleware/adminAuth.middleware.ts` |
| Admin API-key middleware | `server/src/middleware/adminKey.middleware.ts` |
| Email | `server/src/services/notifications/email.service.ts` |
| WhatsApp | `server/src/services/notifications/meta-whatsapp.service.ts` |
| Templates | `server/src/services/notifications/template.service.ts` |
| Payment reminders | `server/src/services/notifications/payment-reminder.service.ts` |
| PDF receipts | `server/src/services/notifications/receipt.service.ts` |
| R2 receipt upload | `server/src/services/notifications/r2.service.ts` |

## Database overview

MongoDB collections are created by Mongoose models:

- `Student`
- `StudentCounter`
- `Registration`
- `Payment`
- `NotificationSettings`
- `NotificationLog`
- `PaymentSettings`

No migrations are present. Mongoose document defaults and updates are used directly.

## Existing integrations

- Razorpay: order creation, client checkout, authoritative payment fetch, signature verification
- Resend: registration confirmation email and payment receipt email
- Meta WhatsApp: payment reminder and payment-success receipt templates
- Cloudflare R2: signed temporary URL for a receipt PDF attached by WhatsApp document header
- PDFKit: local temporary PDF generation

## Operational characteristics

- The reminder scheduler is an in-process JavaScript `setInterval`, not a durable external queue.
- It starts only when `ENABLE_PAYMENT_REMINDER_SCHEDULER=true`.
- Reminder state is persisted in MongoDB so a restarted process can recover due records.
- There is no registered MongoDB job queue or external scheduler.
- The active email implementation does not use the SMTP variables shown in the environment.
