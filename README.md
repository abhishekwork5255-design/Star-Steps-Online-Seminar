# STAR-STEPS Online Seminar

STAR-STEPS is a React/TypeScript seminar-registration website with an Express/MongoDB API, Razorpay checkout, Meta WhatsApp templates, Resend email delivery, Cloudflare R2 receipt storage, and an API-key-protected admin console.

## Repository layout

```text
client/web/   React 19 + TypeScript + Vite public website and admin dashboard
server/       Express 5 + TypeScript API and notification workers
docs/PROJECT_AUDIT/  Source-code-derived project audit and implementation plan
```

## Technology

- Frontend: React, TypeScript, Vite, React Router-style pathname routing, `react-phone-number-input`
- Backend: Express 5, TypeScript/tsx, Mongoose 9
- Database: MongoDB
- Payments: Razorpay Orders and Payment verification
- WhatsApp: Meta WhatsApp Cloud API
- Email: Resend
- PDF receipts: PDFKit
- Receipt media storage: Cloudflare R2 via AWS S3-compatible SDK
- Authentication: JWT cookie session for `/admin/auth`; API-key middleware for the current admin dashboard

## Run locally

```bash
cd client/web
npm install
npm run dev

cd ../../server
npm install
npm run dev
```

Create `server/.env` and `client/web/.env.local` as described by the environment keys below. Never commit real credentials.

## Environment variables

### Backend

| Variable | Purpose |
|---|---|
| `PORT` | HTTP listener port |
| `MONGODB_URI` | MongoDB connection |
| `RESEND_API_KEY` | Resend email API |
| `EMAIL_FROM` | Sender address |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT` | Cloudflare R2 receipt upload |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Razorpay checkout and verification |
| `META_WHATSAPP_ACCESS_TOKEN`, `META_WHATSAPP_PHONE_NUMBER_ID`, `META_WHATSAPP_API_VERSION` | Meta WhatsApp API |
| `META_WHATSAPP_TEST_RECIPIENT` | Manual WhatsApp test destination |
| `WHATSAPP_DRY_RUN` | Defaults to dry-run unless explicitly `false` |
| `WHATSAPP_LIVE_TEST_APPROVED` | Additional guard for live manual template test |
| `ENABLE_PAYMENT_REMINDER_SCHEDULER` | Set `true` to start the in-process reminder scheduler |
| `ADMIN_API_KEY` | API-key access for admin routes |
| `ADMIN_PASSWORD_HASH`, `ADMIN_SESSION_SECRET` | Optional cookie-session login endpoints |

The legacy SMTP variable names exist in the environment but the active email implementation is Resend.

### Frontend

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | API base URL, including `/api/v1` |

## Core workflow

1. A student submits the public registration form.
2. The API creates or reuses a `Student` and creates a `Registration`.
3. The API sends a configured registration confirmation email.
4. The frontend creates a Razorpay order for the registration.
5. Razorpay opens; successful checkout is verified server-side against Razorpay.
6. The server marks payment paid, stops reminders, generates a PDF receipt, emails it, and sends a WhatsApp receipt template.
7. If the order is abandoned, an in-process scheduler sends a WhatsApp resume link.

## Known documentation

See `docs/PROJECT_AUDIT/` for the complete source-derived audit, message matrix, database relationships, admin control matrix, and implementation plan.
