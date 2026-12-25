# First Deployment Checklist

Details are in the [deployment guide](HOSTINGER_VPS_DEPLOYMENT.md). Do not tick an item until it has actually been checked.

## Before buying the VPS

- [ ] All six production fixes (section 1 of the guide) reviewed, committed and pushed
- [ ] Before pushing: the old `onrender.com` API is no longer in use, or does not deploy from `main`
- [ ] Domain owned, with access to its DNS settings
- [ ] VPS meets the size, location and static IPv4 requirements
- [ ] Decided whether to keep any records from the development database
- [ ] Page title changed from `web`, and social media links point to the real profiles

## Accounts

- [ ] Atlas: production database, separate user, backups, access limited to the VPS address
- [ ] Razorpay: account activated, automatic capture on, test and live keys available
- [ ] Resend: domain verified
- [ ] Meta: both templates approved, permanent token, reminder button uses the production domain
- [ ] R2: private bucket, limited token
- [ ] LiveKit: production project, plan suits the expected number of students
- [ ] Login-code limits reviewed if more than 100 students will join from one school network

## Server

- [ ] System updated, automatic security updates on
- [ ] `ops` and `deploy` can sign in with SSH keys; root and password sign-in are off
- [ ] Firewall allows only SSH, HTTP and HTTPS
- [ ] Node.js 24, Nginx, Certbot and PM2 installed
- [ ] `api.env` is owned by `deploy` with mode 600, and every required name is set
- [ ] All secrets are new and different from the development values
- [ ] Razorpay in test mode, `WHATSAPP_DRY_RUN=true`, reminder scheduler off

## Release

- [ ] Backend tests, type checks, lint and frontend build pass on the exact commit
- [ ] `server/dist` rebuilt in the release folder
- [ ] Website contains the production API address and no `onrender.com` or `localhost:5001`
- [ ] Trial start on port 5002 succeeded
- [ ] PM2 runs one process from the new release folder, and its log shows `API running` without `API failed to start`
- [ ] Index check shows the correct database and no differences
- [ ] API returns by itself after a server reboot
- [ ] `certbot renew --dry-run` succeeds
- [ ] `nginx -t` passes, only the final `starsteps` site is enabled, and an Nginx backup exists
- [ ] Unknown host names are refused, and the Nginx logs have mode 640

## Application

- [ ] Website, `/admin` and a direct page refresh work over HTTPS
- [ ] Port 5001 is not reachable from outside
- [ ] Registration list without login returns 401
- [ ] Admin login works, survives a refresh, and logout works
- [ ] Cookie shows `HttpOnly`, `Secure` and `SameSite=Lax`
- [ ] Failed sign-ins from one connection do not block another connection
- [ ] Test registration receives a Student ID and an email
- [ ] Deleting that test registration works

## Sandbox tests

- [ ] Successful payment: marked paid, receipt email received
- [ ] Failed payment: marked failed through the webhook
- [ ] Browser closed after paying: payment completed by the webhook worker
- [ ] Repeated webhook does not send a second receipt
- [ ] Student portal login code arrives and works
- [ ] Seminar: host and student connect, permissions work, attendance is recorded
- [ ] CSP reports reviewed

## Go live, one service at a time

- [ ] Backup taken and a practice restore completed
- [ ] Test data removed through the admin dashboard
- [ ] Razorpay live keys and live webhook set; one small real payment and refund completed
- [ ] `WHATSAPP_DRY_RUN=false`; receipt and delivery status received on your own number
- [ ] `ENABLE_PAYMENT_REMINDER_SCHEDULER=true`; one reminder received, link opens, no duplicate
- [ ] Correct seminar fee set in the admin dashboard
- [ ] External uptime monitoring on
- [ ] Previous release and rollback steps known to the person on duty

## First week

- [ ] Logs, failed webhooks, undelivered receipts and disk space checked daily
- [ ] Content Security Policy enforced after review
- [ ] HSTS time increased
