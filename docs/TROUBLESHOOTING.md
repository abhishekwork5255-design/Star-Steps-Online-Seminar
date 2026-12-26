# Troubleshooting

Start with the log: `pm2 logs starsteps-api` on the server, or the terminal locally. Email addresses, phone numbers and secrets are hidden in it.

| Problem | Likely cause | What to do |
|---|---|---|
| `Configuration error: ...`, and the API stops | A setting is missing or unsafe | Correct the names listed. See the [environment guide](deployment/HOSTINGER_ENVIRONMENT_VARIABLES.md) |
| `RAZORPAY_KEY_ID does not belong to RAZORPAY_MODE` | Test and live values are mixed | Change mode, key ID, key secret and webhook secret together |
| Port `already in use` | Another copy is running | Stop it, or change `PORT` |
| Error about a replica set | Single MongoDB server | Use Atlas or a [local replica set](LOCAL_DEVELOPMENT.md) |
| `/health` works, `/health/ready` answers 503 | Database not reachable | Check Atlas, its access list and the VPS address |
| `Index build failed for ...` | Usually duplicates in old data | Section 9 of the [deployment guide](deployment/HOSTINGER_VPS_DEPLOYMENT.md) |
| Website shows connection errors | Wrong `VITE_API_URL`, or the origin is not in `ADMIN_FRONTEND_ORIGINS` | Rebuild the website, or correct the origin and restart |
| Admin login works, then every page says unauthorized | The cookie is not sent | Website and API must share a parent domain and use HTTPS |
| "Enter your email address and password" with the shared password | A Super Admin exists, so the shared password ended | Sign in with your own account |
| Nobody can sign in as Super Admin | Password or account lost | `npm run admin:setup` on the server repairs an account |
| Invitation or reset email does not arrive | Email not configured, or the link was requested too often | Check Resend and the log; send the link again under **Administrators** |
| "You are not allowed to do this" | The account lacks a permission | A Super Admin can add it; it applies at once |
| Signed out after a pause | Sessions end after 2 hours without use | Sign in again |
| Website build stops with `Set VITE_API_URL` | Variable missing | Give it on the build command |
| "Too many requests" for a whole class | More than about 120 at the same moment, or 300 in 15 minutes, from one network | Wait, or raise the limits before large events |
| Paid, but shown as unpaid | Webhook missing | Check the webhook in Razorpay, then **Payments → Payment events needing review**. The order is also looked up automatically |
| No registration email | See the reason under **Messages not delivered** | Fix it, then **Send again** |
| No WhatsApp message at all | Dry-run mode, a paused automation, or WhatsApp is switched off | Check `WHATSAPP_DRY_RUN`, **Automations** and **Notifications** |
| Meta error about the number of parameters | Variables differ from the approved template | Correct the list under **Automations** |
| No reminders | Scheduler off, automation paused or dry-run mode | Expected before launch |
| Unpaid seats are not released | Scheduler off, or Razorpay reports a payment in progress | See the note under **Access & Seats** |
| `ENABLE_SEAT_EXPIRY_SCHEDULER needs ENABLE_RAZORPAY_WEBHOOK_WORKER` | The worker records late payments | Switch the worker on |
| Refunded student can still join | Refund not completed, only partial, or its webhook is missing | **Check refund** in the student list of the seminar |
| Student was not informed about a change | Channel off, automation paused or sending failed | See **Messages not delivered** and the note shown after the change |
| Student cannot join | Not paid, refunded, seat released, seminar unpublished or cancelled, or session not live | Check the registration and the seminar |
| No attendance | LiveKit webhook missing or from another project | Compare the key in the webhook settings |
