# STAR-STEPS Online Seminar

STAR-STEPS is a React/TypeScript seminar-registration website with an Express/MongoDB API, Razorpay checkout, Meta WhatsApp templates, Resend email delivery, Cloudflare R2 receipt storage, LiveKit live seminars, and an admin console with individual accounts and permissions.

The project has not been deployed to production yet.

## Repository layout

```text
client/web/   React 19 + TypeScript + Vite public website and admin dashboard
server/       Express 5 + TypeScript API and notification workers
deployment/   Nginx, optional container and PM2 configuration
docs/         Development, integrations, deployment and troubleshooting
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
- Live seminars: LiveKit
- Admin authentication: individual accounts with roles and permissions, and sessions that can be ended on the server
- Student portal authentication: one-time email code, followed by a separate session cookie

## Run locally

```bash
cd client/web
npm install
npm run dev

cd ../../server
npm install
npm run dev
```

Create `server/.env` and `client/web/.env.local` from the `.env.example` files first. [Local development](docs/LOCAL_DEVELOPMENT.md) explains the database and safe settings. Never commit real credentials.

## Environment variables

### Backend

| Variable | Purpose |
|---|---|
| `PORT` | HTTP listener port |
| `MONGODB_URI` | MongoDB connection |
| `RESEND_API_KEY` | Resend email API |
| `EMAIL_FROM` | Sender address |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT` | Cloudflare R2 receipt upload |
| `RAZORPAY_MODE` | `test` or `live`; must match the key |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Razorpay checkout and verification |
| `RAZORPAY_WEBHOOK_SECRET` | Required to accept Razorpay webhooks |
| `ENABLE_RAZORPAY_WEBHOOK_WORKER` | The webhook recovery worker runs unless this is `false` |
| `META_WHATSAPP_ACCESS_TOKEN`, `META_WHATSAPP_PHONE_NUMBER_ID`, `META_WHATSAPP_API_VERSION` | Meta WhatsApp API |
| `META_WHATSAPP_APP_SECRET`, `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Meta delivery-status webhook |
| `PAYMENT_REMINDER_TEMPLATE` | Optional reminder template name |
| `META_WHATSAPP_TEST_RECIPIENT` | Manual WhatsApp test destination |
| `WHATSAPP_DRY_RUN` | Defaults to dry-run unless explicitly `false` |
| `WHATSAPP_LIVE_TEST_APPROVED` | Additional guard for live manual template test |
| `ENABLE_PAYMENT_REMINDER_SCHEDULER` | Set `true` to start the in-process reminder scheduler |
| `ENABLE_RECEIPT_RETRY_SCHEDULER` | Set `true` to send failed payment receipts again automatically |
| `ENABLE_NOTIFICATION_RETRY_SCHEDULER` | Set `true` to send failed registration messages again and to send payment-failure emails |
| `ENABLE_SEAT_EXPIRY_SCHEDULER`, `SEAT_EXPIRY_POLL_SECONDS` | Set `true` to release unpaid seats after 15 minutes; optional interval |
| `ADMIN_SESSION_SECRET` | Required for admin login |
| `ADMIN_PASSWORD_HASH` | Former shared password; works only until the first Super Admin exists |
| `ADMIN_FRONTEND_ORIGINS` | Comma-separated website origins allowed to call the API; defaults to `http://localhost:5173` |
| `SEMINAR_STUDENT_SESSION_SECRET`, `SEMINAR_OTP_SECRET` | Required for the student seminar portal |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | LiveKit seminars |
| `NODE_ENV` | Set `production` when deployed, so session cookies are HTTPS-only |
| `MONGODB_TEST_URI` | Tests only; the database name must end in `_test` or `-test` |

`ADMIN_API_KEY` belongs to a retired login method and is not used by any route. The legacy SMTP variable names exist in the environment but the active email implementation is Resend.

### Frontend

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | API base URL, including `/api/v1`. The production build stops without it |

## Core workflow

1. A student submits the public registration form.
2. The API creates or reuses a `Student` and creates a `Registration`.
3. The API sends a configured registration confirmation email.
4. The frontend creates a Razorpay order for the registration.
5. Razorpay opens; successful checkout is verified server-side against Razorpay.
6. The server marks payment paid, stops reminders, generates a PDF receipt, emails it, and sends a WhatsApp receipt template.
7. If the order is abandoned, an in-process scheduler sends a WhatsApp resume link, and an email if that is switched on.

## Authentication and access

- Listing registrations, bulk deletion, notification settings, payment administration, the student journey and seminar administration all require an admin session with the matching permission. See [Admin accounts](docs/ADMIN_ACCOUNTS.md).
- Registration, checkout, the public fee and signed provider webhooks are public by design.
- Session cookies use `SameSite=Lax`, so the website and API should be served from the same parent domain.

## Status

**Implemented and covered by automated tests**, using an isolated test database and test doubles for external providers:

- Admin accounts, permissions, sessions, password reset, audit log and origin checks
- Seat holds, late payments, change notices, refunds and manual access
- Registration and Student ID rules, including concurrent sign-ups
- Seminar management, seat limits under simultaneous bookings, and older registrations
- Payment locking, verification, webhook recovery and receipt idempotency
- Transactional bulk registration deletion
- Stored messages, retries, payment lookup, startup checks and application rate limits
- Seminar portal login, live seminar and moderation endpoints

**Implemented but not tested against the live service:**

- Razorpay, Resend, Meta WhatsApp, Cloudflare R2 and LiveKit

**Remaining limitations:**

- The first Super Admin must be created on the server
- Schedulers and the webhook worker run inside the API process
- Chat exists only as database models; there are no chat endpoints or uploads
- Seminar reminders and feedback requests are not implemented
- Unpaid seats are released only when the seat scheduler is switched on; it is off by default
- Refunds are made in Razorpay, not in the application
- Receipts for payments completed after a registration was deleted need administrator review

## Tests

```bash
cd server
npm run typecheck
npm test

cd ../client/web
npm run lint
VITE_API_URL=https://api.starsteps.in/api/v1 npm run build
npm test
```

`npm test` requires `MONGODB_TEST_URI`, pointing to a replica set because the tests use transactions.

## Documentation

- [Local development](docs/LOCAL_DEVELOPMENT.md)
- [Seminars, payments and messages](docs/INTEGRATIONS.md)
- [Admin accounts, permissions and audit log](docs/ADMIN_ACCOUNTS.md)
- [Deployment](docs/deployment/HOSTINGER_VPS_DEPLOYMENT.md) and [deployment files](deployment/README.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)

See `docs/PROJECT_AUDIT/` for the complete source-derived audit, message matrix, database relationships, admin control matrix, and implementation plan.
