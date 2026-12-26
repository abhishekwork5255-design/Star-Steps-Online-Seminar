# Environment Variables for Production

Names were taken from the source code on 2026-12-25. This document contains no real values.

- Backend values go in `/srv/starsteps/shared/api.env` (owner `deploy`, mode `600`).
- The server reads them once at startup. Restart it after a change.
- "Secret" values must never appear in Git, Nginx files, screenshots or variables starting with `VITE_`.

The server checks these settings at startup and names every problem in the log, never a value:

- **Stops the start:** a missing "Required" setting, a service with only some of its settings, session secrets that are short or equal, or a Razorpay key that does not match `RAZORPAY_MODE`.
- **Only a warning:** a service with no settings at all. That feature does not work until it is configured.

Outside production, only `MONGODB_URI`, `PORT` and the Razorpay mode are checked.

## Core

| Variable | Purpose | Required | Type |
|---|---|---|---|
| `NODE_ENV` | Must be `production`: makes cookies HTTPS-only and hides error details. Never `test`, which prevents startup | Required | Public |
| `PORT` | API port, default `5001`. Must be a number and match Nginx | Optional | Public |
| `MONGODB_URI` | MongoDB connection. Include the database name | Required | **Secret** |
| `ADMIN_FRONTEND_ORIGINS` | Website origins allowed by CORS and admin origin checks, separated by commas. Default allows only local development | Required | Public |

## Admin login

| Variable | Purpose | Required | Type |
|---|---|---|---|
| `ADMIN_SESSION_SECRET` | Protects stored admin sessions | Required | **Secret** |
| `ADMIN_PASSWORD_HASH` | bcrypt hash of the former shared password. Works only until the first Super Admin exists. A new installation can leave it empty | Optional | **Secret** |

Accounts are created with `npm run admin:setup`: see [Admin accounts](../ADMIN_ACCOUNTS.md).

## Student seminar portal

| Variable | Purpose | Required | Type |
|---|---|---|---|
| `SEMINAR_STUDENT_SESSION_SECRET` | Signs student sessions | Portal only | **Secret** |
| `SEMINAR_OTP_SECRET` | Protects stored login codes | Portal only | **Secret** |

The portal also needs Resend, which sends the login codes.

## Razorpay

| Variable | Purpose | Required | Type |
|---|---|---|---|
| `RAZORPAY_MODE` | `test` or `live`. Must match the start of the key ID. Live keys are refused unless `NODE_ENV=production` | Payments | Public |
| `RAZORPAY_KEY_ID` | API key ID, sent to the browser for checkout | Payments | Public |
| `RAZORPAY_KEY_SECRET` | API secret, also used to verify payments | Payments | **Secret** |
| `RAZORPAY_WEBHOOK_SECRET` | Verifies webhooks. Use a different value from the key secret | Payments | **Secret** |
| `ENABLE_RAZORPAY_WEBHOOK_WORKER` | The worker runs unless this is `false`. Leave it on | Optional | Public |
| `ENABLE_SEAT_EXPIRY_SCHEDULER` | Unpaid seats are released after 15 minutes only when this is `true`. Needs the worker above. Keep `false` until payments have been verified | Seats | Public |
| `SEAT_EXPIRY_POLL_SECONDS` | Seconds between two checks, 10 to 600. Default 30 | Optional | Public |

## Resend

| Variable | Purpose | Required | Type |
|---|---|---|---|
| `RESEND_API_KEY` | Sends confirmations, receipts and login codes | Email | **Secret** |
| `EMAIL_FROM` | Sender on a verified domain. The default, for development only, is Resend's test sender | Email | Public |
| `ENABLE_NOTIFICATION_RETRY_SCHEDULER` | Failed registration and seminar-change messages are sent again, and payment-failure emails are sent, only when this is `true`. Keep `false` until email has been verified | Messages | Public |

## Meta WhatsApp

| Variable | Purpose | Required | Type |
|---|---|---|---|
| `WHATSAPP_DRY_RUN` | Messages are sent only when this is exactly `false` | WhatsApp | Public |
| `META_WHATSAPP_ACCESS_TOKEN` | API token | WhatsApp | **Secret** |
| `META_WHATSAPP_PHONE_NUMBER_ID` | Sending number ID | WhatsApp | Internal |
| `META_WHATSAPP_API_VERSION` | Graph API version, for example `v` followed by a number | WhatsApp | Public |
| `META_WHATSAPP_APP_SECRET` | Verifies delivery-status webhooks | WhatsApp webhook | **Secret** |
| `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Value entered in Meta when adding the webhook | WhatsApp webhook | **Secret** |
| `PAYMENT_REMINDER_TEMPLATE` | Reminder template, default `starsteps_payment_reminder_2` | Optional | Public |
| `ENABLE_PAYMENT_REMINDER_SCHEDULER` | Reminders run only when this is `true`. Keep `false` until WhatsApp is live | Reminders | Public |
| `ENABLE_RECEIPT_RETRY_SCHEDULER` | Failed receipts are sent again automatically only when this is `true`. Keep `false` until one retry has been verified | Receipts | Public |

## Cloudflare R2

All five are required for WhatsApp receipts.

| Variable | Purpose | Type |
|---|---|---|
| `R2_ACCOUNT_ID` | Cloudflare account; the code checks that it is present | Internal |
| `R2_ENDPOINT` | S3 endpoint URL of the account | Internal |
| `R2_BUCKET_NAME` | Receipt bucket | Internal |
| `R2_ACCESS_KEY_ID` | Access key | **Secret** |
| `R2_SECRET_ACCESS_KEY` | Secret key | **Secret** |

## LiveKit

All three are required for live seminars and must come from the same project.

| Variable | Purpose | Type |
|---|---|---|
| `LIVEKIT_URL` | Server URL starting with `wss://`, also sent to browsers | Public |
| `LIVEKIT_API_KEY` | Creates tokens and verifies webhooks | Internal |
| `LIVEKIT_API_SECRET` | Creates tokens and verifies webhooks | **Secret** |

## Frontend

| Variable | Purpose | Required | Type |
|---|---|---|---|
| `VITE_API_URL` | API address including `/api/v1`. Built into the public JavaScript | Required when building | Public |

This is the only frontend variable. It is given on the build command, not in `api.env`.

## Do not set in production

| Variable | Reason |
|---|---|
| `MONGODB_TEST_URI` | Automated tests only |
| `META_WHATSAPP_TEST_RECIPIENT`, `WHATSAPP_LIVE_TEST_APPROVED` | Manual test scripts only |
| `ADMIN_API_KEY` | Retired login method; no route uses it |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Not read by the code; email uses Resend |
| `META_WHATSAPP_WABA_ID` | Not read by the code |

## Template

```dotenv
NODE_ENV=production
PORT=5001
MONGODB_URI='mongodb+srv://USER:PASSWORD@CLUSTER/starsteps_production?retryWrites=true&w=majority'
ADMIN_FRONTEND_ORIGINS=https://starsteps.in

ADMIN_PASSWORD_HASH=''
ADMIN_SESSION_SECRET=''
SEMINAR_STUDENT_SESSION_SECRET=''
SEMINAR_OTP_SECRET=''

RAZORPAY_MODE=test
RAZORPAY_KEY_ID=''
RAZORPAY_KEY_SECRET=''
RAZORPAY_WEBHOOK_SECRET=''
ENABLE_RAZORPAY_WEBHOOK_WORKER=true
ENABLE_SEAT_EXPIRY_SCHEDULER=false
# Optional, default 30
# SEAT_EXPIRY_POLL_SECONDS=30

RESEND_API_KEY=''
EMAIL_FROM='Star Steps <no-reply@starsteps.in>'

WHATSAPP_DRY_RUN=true
ENABLE_PAYMENT_REMINDER_SCHEDULER=false
ENABLE_RECEIPT_RETRY_SCHEDULER=false
ENABLE_NOTIFICATION_RETRY_SCHEDULER=false
META_WHATSAPP_ACCESS_TOKEN=''
META_WHATSAPP_PHONE_NUMBER_ID=''
META_WHATSAPP_API_VERSION=''
META_WHATSAPP_APP_SECRET=''
META_WHATSAPP_WEBHOOK_VERIFY_TOKEN=''
# Optional, only if the approved template has another name
# PAYMENT_REMINDER_TEMPLATE=starsteps_payment_reminder_2

R2_ACCOUNT_ID=''
R2_ENDPOINT=''
R2_BUCKET_NAME=''
R2_ACCESS_KEY_ID=''
R2_SECRET_ACCESS_KEY=''

LIVEKIT_URL=''
LIVEKIT_API_KEY=''
LIVEKIT_API_SECRET=''
```

Special characters in the MongoDB password must be URL-encoded.

## Generate secrets

Run once per secret, so that all of them are different:

```bash
openssl rand -hex 32
```

A new installation needs no admin password hash; use `npm run admin:setup`. To keep the shared password during the change, create its hash from a built release's `server` folder. The password is not shown or saved in the shell history:

```bash
read -rsp 'Admin password: ' P; echo
printf %s "$P" | node -e 'const p=require("fs").readFileSync(0,"utf8");console.log(require("bcryptjs").hashSync(p,12))'
unset P
```

Use a long, unique password of at most 72 bytes, because bcrypt ignores anything longer. Keep the single quotes around the hash in `api.env`.

## Check names without showing values

```bash
sed -nE 's/^([A-Z0-9_]+)=(.*)$/\1 \2/p' /srv/starsteps/shared/api.env |
  awk '{ print $1, ($2 == "" || $2 == "\047\047" ? "EMPTY" : "set") }'
```

## Changing a secret

| Secret | Effect |
|---|---|
| `ADMIN_SESSION_SECRET` | Signs out all administrators |
| `SEMINAR_STUDENT_SESSION_SECRET` | Signs out all students |
| `SEMINAR_OTP_SECRET` | Cancels login codes already sent |
| `RAZORPAY_WEBHOOK_SECRET` | Change it in Razorpay at the same time |
| `LIVEKIT_API_SECRET` | Open seminar tokens stop working; avoid during a seminar |
