# First Deployment Checklist

For Ubuntu 26.04 LTS. Details are in the [deployment guide](HOSTINGER_VPS_DEPLOYMENT.md). Do not tick an item until it has actually been checked.

## Before the deployment

- [ ] All six production fixes (section 1 of the guide) reviewed, committed and pushed
- [ ] Before pushing: the old `onrender.com` API is no longer in use, or does not deploy from `main`
- [ ] Domain owned, with access to its DNS settings
- [ ] Old `A`, `AAAA` and `CNAME` records of `starsteps.in` and `www` noted and replaced; all three names show only the VPS IPv4 address
- [ ] VPS meets the size, location and static IPv4 requirements
- [ ] Decided whether to keep any records from the development database
- [ ] Page title and social media links checked

## Accounts

- [ ] Atlas: production database, separate user, backups, access limited to the VPS address
- [ ] Razorpay: account activated, automatic capture on, test and live keys available
- [ ] Resend: domain verified
- [ ] Meta: reminder, receipt and the two seminar-change templates approved, permanent token, reminder button uses the production domain
- [ ] R2: private bucket, limited token
- [ ] LiveKit: production project, plan suits the expected number of students
- [ ] Login-code limits reviewed if more than 100 students will join from one school network

## Server

- [ ] `lsb_release -a` shows Ubuntu 26.04, and `dpkg --print-architecture` shows `amd64`
- [ ] System updated, automatic security updates on
- [ ] `ops` and `deploy` can sign in with SSH keys; root and password sign-in are off
- [ ] Order of the variables in `starsteps_registration_success` compared with "Registration confirmation (WhatsApp)" under Automations
- [ ] Firewall allows only SSH, HTTP and HTTPS
- [ ] Node.js 24, Nginx, Certbot, PM2 and MongoDB Database Tools installed; MongoDB's package source uses `resolute`
- [ ] `api.env` is owned by `deploy` with mode 600, and every required name is set
- [ ] All secrets are new and different from the development values
- [ ] `RAZORPAY_MODE=test`, `WHATSAPP_DRY_RUN=true`, all four schedulers off

## Release

- [ ] Backend tests, type checks, lint and frontend build pass on the exact commit
- [ ] `server/dist` rebuilt in the release folder
- [ ] Changes under `deployment/` since the last release are installed on the server
- [ ] Website contains the production API address and no `onrender.com` or `localhost:5001`
- [ ] Trial start on port 5002 succeeded, without configuration errors in the log
- [ ] PM2 runs one process from the new release folder, and its log shows `API running` without `API failed to start`
- [ ] `npm run db:check-indexes` shows the correct database and `all indexes exist`
- [ ] API, Nginx, firewall and `certbot.timer` return by themselves after a server reboot
- [ ] `certbot renew --dry-run` succeeds
- [ ] `nginx -t` passes, only the final `starsteps.conf` is in `conf.d`, and an Nginx backup exists
- [ ] Unknown host names are refused, and the Nginx logs have mode 640

## Application

- [ ] Website, `/admin` and a direct page refresh work over HTTPS
- [ ] Port 5001 is not reachable from outside
- [ ] Registration list without login returns 401
- [ ] First Super Admin created with `npm run admin:setup`; the shared password is refused
- [ ] Admin login works, survives a refresh, and logout works
- [ ] Invitation email received; the new account sees only its permitted areas
- [ ] Password reset email received, and its link works once
- [ ] Cookie shows `HttpOnly`, `Secure` and `SameSite=Lax`
- [ ] Failed sign-ins from one connection do not block another connection
- [ ] Seminar created and published under "Seminars"; it appears on the website with the right date, time and timezone
- [ ] Test registration receives a Student ID and an email
- [ ] Deleting that test registration works

## Sandbox tests

- [ ] `RAZORPAY_KEY_ID` starts with `rzp_test_`; one order created through the website appears in the Razorpay test dashboard as "created", with a receipt of at most 40 characters
- [ ] Successful payment: marked paid, receipt email received
- [ ] Failed payment: failure page shown, "Try payment again" works, marked failed through the webhook
- [ ] Full refund in the Razorpay test dashboard: shown under "Access & Seats", and the student can no longer join
- [ ] Test seminar rescheduled and cancelled: both emails received with the right times
- [ ] `ENABLE_SEAT_EXPIRY_SCHEDULER=true` in test mode: an unpaid seat is released after 15 minutes, a paid one is kept
- [ ] Browser closed after paying: payment completed by the webhook worker
- [ ] Repeated webhook does not send a second receipt
- [ ] Receipt that could not be sent appears under "Undelivered receipts" and can be sent from there
- [ ] Email to a wrong address appears under "Messages not delivered"
- [ ] Student portal login code arrives and works
- [ ] Seminar: host and student connect, permissions work, attendance is recorded
- [ ] CSP reports reviewed

## Go live, one service at a time

- [ ] Backup taken and a practice restore completed
- [ ] Test data removed through the admin dashboard
- [ ] `RAZORPAY_MODE=live`, live keys and live webhook set; one small real payment and refund completed
- [ ] `WHATSAPP_DRY_RUN=false`; receipt and delivery status received on your own number
- [ ] `ENABLE_PAYMENT_REMINDER_SCHEDULER=true`; one reminder received, link opens, no duplicate
- [ ] Undelivered receipts reviewed, then `ENABLE_RECEIPT_RETRY_SCHEDULER=true`; one failed receipt delivered once
- [ ] "Messages not delivered" reviewed, then `ENABLE_NOTIFICATION_RETRY_SCHEDULER=true`
- [ ] Old unpaid registrations reviewed under "Access & Seats", then `ENABLE_SEAT_EXPIRY_SCHEDULER=true`
- [ ] Both seminar-change WhatsApp templates tested on your own number, then their automations started
- [ ] Rehearsal with as many LiveKit participants as expected; 100 have never been tested
- [ ] Test seminars unpublished or deleted, and the real seminars published
- [ ] `ADMIN_PASSWORD_HASH` removed when a rollback to an older release is no longer needed
- [ ] Correct seminar fee set in the admin dashboard
- [ ] External uptime monitoring on
- [ ] Previous release and rollback steps known to the person on duty

## First week

- [ ] Logs, failed webhooks, undelivered receipts and disk space checked daily
- [ ] Content Security Policy enforced after review
- [ ] HSTS time increased
