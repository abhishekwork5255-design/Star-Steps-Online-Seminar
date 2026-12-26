# Hostinger VPS Deployment

**Status:** a Hostinger KVM 2 VPS with Ubuntu 26.04.1 LTS has been purchased. The commands were tested in local Ubuntu 26.04 containers; nothing here has been run on the VPS yet.
**Target system:** Ubuntu 26.04 LTS (Resolute Raccoon)
**Prepared from the source code on:** 2026-12-25

Related documents:

- [Environment variables](HOSTINGER_ENVIRONMENT_VARIABLES.md)
- [Nginx configuration](HOSTINGER_NGINX_CONFIGURATION.md)
- [Nginx validation report](HOSTINGER_NGINX_VALIDATION_REPORT.md)
- [Deployment checklist](HOSTINGER_DEPLOYMENT_CHECKLIST.md)
- [Rollback guide](HOSTINGER_ROLLBACK_GUIDE.md)

`starsteps.in` is used as the example domain. Replace it everywhere if the real domain differs.

## 1. Production fixes included in the code

The deployment audits found six problems that matter in production. They are fixed in the source code and covered by automated tests. **Deploy only a commit that contains these fixes.**

| # | Problem found | Behaviour now | Tests (`server/src`) |
|---|---|---|---|
| 1 | All visitors behind Nginx shared one rate limit | `server.ts` trusts exactly one proxy, so limits are counted per visitor address | `routes/rateLimitProxy.http.test.ts` |
| 2 | LiveKit webhooks were rejected, so attendance was not recorded | The API accepts `application/webhook+json` and reads the `Authorization` header. Signatures are still required | `routes/seminarLive.routes.http.test.ts` |
| 3 | With reminders enabled the process never exited by itself | Shutdown stops the scheduler, waits for the current reminder to be saved, and then closes MongoDB | `services/notifications/payment-reminder.scheduler.test.ts`, `serverShutdown.mongo.test.ts` |
| 4 | Only five students on one school network could request a login code in 15 minutes | Wider limits per address and strict limits per email. Each code allows five guesses, also when sent at the same moment | `routes/seminarPortalLimits.http.mongo.test.ts` |
| 5 | The API accepted connections from any network | `server.ts` listens only on `127.0.0.1` | `serverBinding.mongo.test.ts` |
| 6 | If its port was in use, the API reported that it was running and started its background jobs | It logs the reason, closes MongoDB and exits with code 1. Jobs start only after the port is open | `serverStartup.mongo.test.ts` |

What this means for the server:

- **Nginx must be the only proxy, and port 5001 must stay closed.** The API trusts the visitor address sent by Nginx. If another proxy such as Cloudflare is added, change the `trust proxy` value in `server.ts` and the Nginx address settings together.
- **`kill_timeout` must stay at 60 seconds or more.** One call to Razorpay, Resend or R2 can take 20 seconds, and a receipt needs several. PM2 waits only as long as the process needs to finish.
- **The API works only behind a proxy on the same server.** Hosts that connect from outside the machine, such as Render, cannot reach it. Do not deploy this code to the old `onrender.com` service while it is in use.
- **If PM2 keeps restarting the API**, look for `API failed to start` in `pm2 logs starsteps-api`.
- **The API checks its settings before it starts.** In production it exits with the names, never the values, of missing or unsafe settings. A service with no settings at all only produces a warning; one with some settings missing is an error.
- **Test and live Razorpay keys are kept apart.** `RAZORPAY_MODE` must match the key. Live keys are refused outside production.
- The LiveKit fix was tested with locally signed requests, not with a live LiveKit project.

## 2. Architecture

```text
Browser
  ├── https://starsteps.in        → Nginx → static files (client/web/dist)
  ├── https://api.starsteps.in    → Nginx → Node.js on 127.0.0.1:5001 (PM2, one process)
  ├── Razorpay Checkout           (direct from the browser)
  └── LiveKit                     (direct WebSocket/WebRTC from the browser)

Node.js API ── MongoDB Atlas, Razorpay, Resend, Meta WhatsApp, Cloudflare R2, LiveKit API
Webhooks    ── Razorpay, Meta and LiveKit → https://api.starsteps.in
```

| Part | Implementation found in the source |
|---|---|
| Frontend | React 19, TypeScript, Vite 8. Single-page app with routes such as `/admin`, `/pay/:token` and `/payment-success` |
| Backend | Express 5, TypeScript compiled to CommonJS, entry `server/src/server.ts` |
| Database | Mongoose 9. Registration and bulk deletion use transactions |
| Admin session | Random token in the cookie `starsteps_admin_session`, checked in the database for every request. Ends after 8 hours, 2 idle hours or sign-out |
| Student portal session | 30-minute signed cookie `starsteps_seminar_student` after an emailed code |
| Registration and Student IDs | Created together in a transaction, protected by a per-student lock |
| Payments | Razorpay orders, signature checks, stored webhooks and a recovery worker |
| Receipts | PDF written to the system temporary folder, emailed, uploaded to R2 for WhatsApp, then deleted locally |
| Background jobs | Reminder, receipt and message schedulers (off by default) and the Razorpay worker, all inside the API process. See section 8 |
| Deployment files | [`deployment/`](../../deployment/README.md): Nginx, optional container, PM2 |

Docker is not needed: there is one Node.js process and a folder of static files. A tested Nginx container is available as an alternative to Ubuntu's package. Use one or the other.

LiveKit traffic does not pass through this server, and the API has no WebSocket endpoints, so Nginx needs no WebSocket configuration.

## 3. Server requirements

| Item | Recommendation |
|---|---|
| Operating system | Ubuntu 26.04 LTS. Ubuntu 24.04 LTS is an alternative with one change, in section 6.4 |
| CPU and memory | 2 vCPU and 4 GB RAM. Type-checking the server used about 1.3 GB in a local test, so avoid 1 GB plans |
| Disk | 40 GB or more |
| Location | Closest to the MongoDB Atlas region, and to students |
| Node.js | 24.x. The project was built and tested on 24.18.0; Vite needs `^20.19.0` or `>=22.12.0` |
| Network | A static IPv4 address, for the Atlas access list |

The repository has no `engines` field or `.nvmrc`, so the Node.js version is not enforced automatically.

## 4. Build and start commands

| Step | Directory | Command | Output |
|---|---|---|---|
| Install backend | `server` | `npm ci --include=dev` | `node_modules` |
| Build backend | `server` | `npm run build` (runs `tsc`) | `server/dist` |
| Remove build tools | `server` | `npm prune --omit=dev` | smaller `node_modules` |
| Start backend | `server` | `npm start` (runs `node dist/server.js`) | listens on `PORT`, default 5001 |
| Install frontend | `client/web` | `npm ci --include=dev` | `node_modules` |
| Build frontend | `client/web` | `VITE_API_URL=https://api.starsteps.in/api/v1 npm run build` | `client/web/dist` |

Important details:

- **Old build files.** Four outdated files under `server/dist` are tracked in Git. In every new release folder, delete `server/dist` before building. Never deploy the committed copy.
- **`--include=dev` is required.** TypeScript is a development dependency and is skipped when `NODE_ENV=production`.
- **`VITE_API_URL` is fixed at build time.** The build stops if it is missing. The deployment steps also check the result.
- **Keep the folder structure.** The receipt generator loads `client/web/public/receipt-logo.png` relative to `server/dist`. Without it, receipts are created without the logo.
- **Start the server from the `server` folder.** It reads `.env` from the current directory.

## 5. Domains and cookies

| Host | Purpose |
|---|---|
| `starsteps.in` | Website and admin dashboard (main address) |
| `www.starsteps.in` | Permanent redirect to `starsteps.in` |
| `api.starsteps.in` | API and webhooks |

DNS: `A` records for all three pointing to the VPS IPv4 address. Add `AAAA` records only if IPv6 is configured and tested.

**Existing records must be replaced.** On 2026-12-26 `starsteps.in` had two `A` and two `AAAA` records of another Hostinger service, `www` was a `CNAME` to `www.starsteps.in.cdn.hstgr.net`, and `api` did not exist. Before requesting the certificate, note the old values, then remove those `A`, `AAAA` and `CNAME` records and add the three `A` records. Let's Encrypt prefers IPv6, so a remaining old `AAAA` record makes the certificate request fail. The change takes any website now at this address offline. Leave `MX` and `TXT` records as they are, because email uses them.

| Setting | Current code | Works with these domains? |
|---|---|---|
| Domain | Not set, so the cookie belongs only to the API host | Yes, keep it |
| Path | `/` | Yes |
| HttpOnly | Always on | Yes |
| Secure | On only when `NODE_ENV=production` | Yes, `NODE_ENV` must be set |
| SameSite | `Lax` | Yes. `starsteps.in` and `api.starsteps.in` are the same site |
| Lifetime | Admin 8 hours, student 30 minutes | Yes |
| CORS | Only origins in `ADMIN_FRONTEND_ORIGINS`, with credentials | Yes |
| Frontend requests | `credentials: "include"` | Yes |

**No cookie code needs to change.** Required settings:

```dotenv
NODE_ENV=production
ADMIN_FRONTEND_ORIGINS=https://starsteps.in
```

Use the exact origin, without a trailing slash or path. Because `www` redirects to the main address, it does not need to be listed.

Logins will not work if the API is served from an unrelated domain, because `SameSite=Lax` cookies are not sent there.

## 6. Prepare the server

Two accounts are used: `ops` for administration with `sudo`, and `deploy` without `sudo`, which owns and runs the application.

### 6.1 Updates and accounts (as root, first login)

```bash
apt update && apt full-upgrade -y
apt install -y ufw git curl ca-certificates unattended-upgrades nginx certbot
dpkg-reconfigure -plow unattended-upgrades
timedatectl set-timezone Asia/Kolkata

adduser ops && usermod -aG sudo ops
adduser --disabled-password --gecos "" deploy

for u in ops deploy; do
  install -d -m 700 -o "$u" -g "$u" "/home/$u/.ssh"
  install -m 600 -o "$u" -g "$u" /root/.ssh/authorized_keys "/home/$u/.ssh/authorized_keys"
done
```

This assumes an SSH key was added when the VPS was created. If not, add your public key to both `authorized_keys` files first.

### 6.2 SSH

Keep the current session open until a new login as `ops` has been tested.

```bash
sudo tee /etc/ssh/sshd_config.d/00-starsteps.conf >/dev/null <<'CONF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
AllowUsers ops deploy
CONF
sudo sshd -t && sudo systemctl reload ssh
sudo sshd -T | grep -Ei '^(permitrootlogin|passwordauthentication)'
```

Ubuntu starts the SSH service only at the first connection. `ssh.service is not active, cannot reload` therefore appears if nobody is connected over SSH, for example in Hostinger's browser terminal. The new settings then apply from the next connection.

### 6.3 Firewall

The Node.js server accepts connections only from this server (`127.0.0.1`). The firewall is a second layer of protection: do not open port 5001.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
sudo ufw status verbose
```

If Hostinger's control panel firewall is also enabled, allow only ports 22, 80 and 443 there.

### 6.4 Node.js and PM2

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh
less /tmp/nodesource_setup.sh        # review before running
sudo bash /tmp/nodesource_setup.sh
sudo apt install -y nodejs
sudo npm install -g pm2
node --version && pm2 --version
```

MongoDB Database Tools provide `mongodump` and `mongorestore` for the backups in section 9. Ubuntu does not include them, so add MongoDB's package source:

```bash
sudo apt install -y gnupg
curl -fsSL https://pgp.mongodb.com/server-8.0.asc |
  sudo gpg --dearmor --yes -o /usr/share/keyrings/mongodb-server-8.0.gpg
echo "deb [arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg] https://repo.mongodb.org/apt/ubuntu resolute/mongodb-org/8.0 multiverse" |
  sudo tee /etc/apt/sources.list.d/mongodb-org-8.0.list
sudo apt update
sudo apt install -y mongodb-database-tools
mongodump --version && mongorestore --version
```

`resolute` is Ubuntu 26.04. On Ubuntu 24.04, write `noble` instead. Only the tools are installed, not a database server.

### 6.5 Folders and environment file

```bash
sudo install -d -m 755 -o deploy -g deploy /srv/starsteps /srv/starsteps/releases
sudo install -d -m 700 -o deploy -g deploy /srv/starsteps/shared
sudo install -d -m 755 /var/www/letsencrypt
sudo -iu deploy
git clone --no-checkout https://github.com/abhishekwork5255-design/Star-Steps-Online-Seminar.git /srv/starsteps/repo
install -m 600 /dev/null /srv/starsteps/shared/api.env
nano /srv/starsteps/shared/api.env   # see HOSTINGER_ENVIRONMENT_VARIABLES.md
```

```text
/srv/starsteps/
  repo/                     Git clone, used only to export releases
  releases/<time>-<commit>/ one complete build per deployment
  current                   link to the active release
  shared/api.env            secrets, mode 600, owner deploy
  shared/ecosystem.config.cjs
  setup/deployment/         exported Nginx and PM2 files
```

The repository is currently public, so cloning needs no key. If it becomes private, add a read-only deploy key.

Do not copy `.env` files from the development Mac. Create production values separately.

### 6.6 PM2 configuration and setup files

As `deploy`, export the setup files and copy the [PM2 configuration](../../deployment/pm2/ecosystem.config.cjs):

```bash
mkdir -p /srv/starsteps/setup
git -C /srv/starsteps/repo archive origin/main deployment | tar -x -C /srv/starsteps/setup
cp /srv/starsteps/setup/deployment/pm2/ecosystem.config.cjs /srv/starsteps/shared/
```

### 6.7 HTTPS certificate

Follow [the Nginx guide](HOSTINGER_NGINX_CONFIGURATION.md): first the shared settings, then the temporary HTTP configuration and the certificate, then the full configuration. The website answers only after the first release in section 7.

## 7. Deploy a release

Run the backend tests on a development machine first. They need `MONGODB_TEST_URI` and must not run on the production server.

Sign in as `deploy` and start a new shell with `bash`. Run all steps of this section in it: a failing step closes that shell, and nothing goes live before the switch.

```bash
set -euo pipefail
umask 022                            # Nginx must be able to read the release
cd /srv/starsteps/repo
git fetch --prune origin
SHA=$(git rev-parse origin/main)
git log -1 --oneline "$SHA"          # confirm this is the intended commit
REL=/srv/starsteps/releases/$(date +%Y%m%d-%H%M%S)-${SHA:0:7}
mkdir "$REL"
git archive "$SHA" | tar -x -C "$REL"

# Backend: always rebuild, never use the committed dist
cd "$REL/server"
rm -rf dist
npm ci --include=dev
npm run build
npm prune --omit=dev
ln -s /srv/starsteps/shared/api.env .env

# Frontend
cd "$REL/client/web"
npm ci --include=dev
VITE_API_URL=https://api.starsteps.in/api/v1 npm run build
grep -rq "https://api.starsteps.in/api/v1" dist/assets
if grep -rqE "onrender\.com|localhost:5001" dist; then echo "WRONG API URL"; exit 1; fi
rm -rf node_modules
```

Try the new release on a private port, without background jobs:

```bash
cd "$REL/server"
PORT=5002 NODE_ENV=production ENABLE_PAYMENT_REMINDER_SCHEDULER=false \
  ENABLE_RECEIPT_RETRY_SCHEDULER=false ENABLE_NOTIFICATION_RETRY_SCHEDULER=false \
  ENABLE_SEAT_EXPIRY_SCHEDULER=false ENABLE_RAZORPAY_WEBHOOK_WORKER=false \
  node dist/server.js &
TRIAL=$!
sleep 8
curl -fsS http://127.0.0.1:5002/api/v1/health/ready
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5002/api/v1/registrations   # expect 401
kill "$TRIAL"; wait "$TRIAL" || true
```

This trial connects to the production database and lets Mongoose create missing collections and indexes. All five switches are needed: the API refuses to start with the seat scheduler on and the Razorpay worker off.

Check whether the server files changed since the last release:

```bash
diff -r /srv/starsteps/setup/deployment "$REL/deployment" && echo "No change: skip the next step"
```

Only if there are differences, replace the exported files. The earlier ones are kept:

```bash
OLD=$(date +%Y%m%d-%H%M%S)
mv /srv/starsteps/setup/deployment "/srv/starsteps/setup/deployment.$OLD"
cp -R "$REL/deployment" /srv/starsteps/setup/
cp -p /srv/starsteps/shared/ecosystem.config.cjs "/srv/starsteps/shared/ecosystem.config.cjs.$OLD"
cp /srv/starsteps/setup/deployment/pm2/ecosystem.config.cjs /srv/starsteps/shared/
```

PM2 reads its file again at the switch below. If files under `nginx` changed, install them as `ops` after the switch: save a copy (section 5 of the [Nginx guide](HOSTINGER_NGINX_CONFIGURATION.md)), then repeat the snippet command of its section 1 and the last two commands of its section 3.

Switch to the new release:

```bash
readlink /srv/starsteps/current || true      # note the previous release for rollback
ln -sfn "$REL" /srv/starsteps/current
pm2 startOrRestart /srv/starsteps/shared/ecosystem.config.cjs --update-env
sleep 8
readlink "/proc/$(pm2 pid starsteps-api)/cwd"   # must show the new release
curl -fsS https://api.starsteps.in/api/v1/health/ready
pm2 logs starsteps-api --lines 40 --nostream
pm2 save
```

A restart causes a short interruption. Avoid deploying during a live seminar or busy payment period.

`/health` only shows that the process is running. `/health/ready` also checks MongoDB and answers 503 if it cannot be reached.

Keep at least the three latest releases. List older ones and check them before deleting any.

### First deployment only

Run these commands as `ops`, in a new connection. One `exit` is not enough here: it only leaves the extra `bash`, and `deploy` cannot use `sudo`.

```bash
sudo env PATH="$PATH:/usr/bin" pm2 startup systemd -u deploy --hp /home/deploy
sudo -iu deploy pm2 save
sudo -iu deploy pm2 install pm2-logrotate
sudo -iu deploy pm2 set pm2-logrotate:max_size 10M
sudo -iu deploy pm2 set pm2-logrotate:retain 14
sudo reboot                                      # then confirm the API returns by itself
```

An automatic GitHub deployment pipeline is not included. It would need server access keys stored in GitHub and should be reviewed separately.

## 8. Background jobs

**Run exactly one PM2 process, in `fork` mode.** No separate worker is needed.

| Job | Starts when | Protection against duplicates |
|---|---|---|
| Payment reminders | `ENABLE_PAYMENT_REMINDER_SCHEDULER=true` | Two-minute claim on each payment, plus the per-registration payment lock |
| Receipt retries | `ENABLE_RECEIPT_RETRY_SCHEDULER=true` | Ten-minute claim on each payment, a claim on each channel, and the payment lock |
| Message retries | `ENABLE_NOTIFICATION_RETRY_SCHEDULER=true` | One stored job per message, with a claim, and a repeat key at Resend |
| Unpaid seats | `ENABLE_SEAT_EXPIRY_SCHEDULER=true` | One process holds a five-minute lease in the database (`SchedulerLease`), plus the seminar lock and the payment lock |
| Razorpay worker | Unless `ENABLE_RAZORPAY_WEBHOOK_WORKER=false` | Claim on each stored event; receipts have their own claims. It also looks up unpaid orders whose webhook never arrived |

- The database claims would protect against a second process, but sign-in limits are kept in memory per process, and one process is enough for this application.
- Never run a development machine with the production database and jobs enabled. It would act as a second scheduler.
- Work is stored in MongoDB, so due reminders and pending webhooks continue after a restart.
- The webhook worker calls the API at `127.0.0.1:PORT`. `PORT` must be a number, not a socket path.
- A normal restart waits for the current reminder to be saved. Each reminder is counted before it is sent. If the process is killed by force at that moment, a reminder may be missing but is not repeated. A receipt can still be sent twice in that case.
- Keep `ENABLE_PAYMENT_REMINDER_SCHEDULER=false` until WhatsApp is live. In dry-run mode reminders wait and use up no attempts, unless reminder emails are switched on.
- Keep `ENABLE_RECEIPT_RETRY_SCHEDULER=false` until receipts are verified. Undelivered receipts are listed in the admin Payments tab either way. When first switched on, it sends every overdue receipt, so review that list first.

### Switching the schedulers on

They start only when the value is exactly `true`, and all stay `false` in production until these steps are done. Change one at a time, then restart the PM2 process.

| Before switching on | Reminders | Receipt retries |
|---|---|---|
| Provider works live | WhatsApp template and button link | Resend, WhatsApp template and R2 |
| Checked in the admin dashboard | Automation limits and intervals; repeat interval is not 0 | "Undelivered receipts" list reviewed |
| Live check on your own number and address | One reminder arrives once and its link opens | One failed receipt arrives once |

For `ENABLE_NOTIFICATION_RETRY_SCHEDULER`: Resend works live, and "Messages not delivered" in the Notifications tab has been reviewed, because it sends every overdue message.

For `ENABLE_SEAT_EXPIRY_SCHEDULER`: Razorpay payments and webhooks work, and "Unpaid seats" under **Access & Seats** has been reviewed. When first switched on, it releases every hold that ended earlier. It checks every 30 seconds (`SEAT_EXPIRY_POLL_SECONDS`), waits for the current check when the server stops, and tries again after errors, at most 30 minutes later. The rules are in [Unpaid seats](../INTEGRATIONS.md#unpaid-seats).

### Limits and intervals

| | Reminders | Receipts | Razorpay events |
|---|---|---|---|
| Maximum | 5 sent per registration, and separately 5 failures per order | 8 attempts by default, including the one at payment | 20 attempts |
| After success | Next one 6 hours later | Finished | Finished |
| After a failure | 5 minutes | 5 minutes, then doubling, about 10 hours in all | 5 seconds, doubling up to 1 hour, about 10 hours in all |
| Changed in | Admin dashboard, Automations. 0 counts as 5 | Admin dashboard, Automations. Pausing holds retries only | Code only |
| Ends early | Paid, cancelled, seminar started, or replaced order | Message rejected for good, payment refunded, or closed by an administrator | Payment refunded |
| Then | Last link keeps working after 5 sent reminders | Listed if no receipt was delivered at all | "Payment events needing review" |

Registration messages and payment-failure emails: 5 attempts by default, 5 minutes and then doubling, changed under Automations. A message without a clear answer from WhatsApp is never repeated automatically, because it may have arrived.

Unpaid orders are checked at Razorpay 10 minutes after they were created, and then 1, 6, 24 and 72 hours after the previous check. This only reads. A captured payment is queued like a webhook.

### Undelivered receipts

A receipt problem never changes the payment: it stays paid, and nothing is charged or refunded.

1. Open **Payments** in the admin dashboard. "Undelivered receipts" lists every paid payment without a delivered receipt.
2. Find the reason under **Automations → Communication history**, and fix the provider problem first.
3. Check the prefilled details and choose **Send receipt**. A channel that already succeeded is not sent again. If the registration was deleted, look up the payer in Razorpay first.
4. Choose **Mark as handled** if no receipt is needed. This also ends automatic retries.

A payment listed under "Duplicate payments" is only flagged. Decide on a refund in Razorpay yourself, then record the outcome.

## 9. Database

- **Transactions are required.** MongoDB must be a replica set, which Atlas clusters are. A standalone MongoDB server will not work: registrations and bulk deletion would fail, without partial deletion.
- **Name the database in `MONGODB_URI`.** The development value has no database name, so MongoDB uses the default `test`. Use an explicit name such as `/starsteps_production`. A new name starts empty, so decide first whether any existing records must be kept.
- **Database user:** a separate production user with `readWrite` on the production database only. This role can also create indexes.
- **Network access:** allow only the VPS IPv4 address. Do not leave `0.0.0.0/0` enabled.
- **Separate tests from production.** Development currently uses one cluster for both. Use a different cluster, or at least a user that cannot access production.

### Verify indexes

Mongoose creates missing indexes at startup. The API logs `Index build failed for ...` if one cannot be built. **Run this check before the first real seminar and after every release that changes models.** It only reads. Run it from `/srv/starsteps/current/server`:

```bash
npm run db:check-indexes
```

Expected: the right database name and `Checked 30 models: all indexes exist.` Do not drop other indexes it reports without reviewing them.

If indexes are missing, find the cause in the API log. A unique index cannot be built while duplicates exist. Resolve them by hand, then create the missing indexes with `npm run db:check-indexes -- --create`. No index is ever dropped. The list of unique indexes is in [Database relationships](../PROJECT_AUDIT/DATABASE_RELATIONSHIPS.md).

### Individual accounts, seat holds and refunds

This release adds the collections `Admin`, `AdminSession`, `AuditLog`, `AccessGrant` and `SchedulerLease`, new optional fields, and their indexes. The API creates them at startup, and starting again changes nothing. No existing record is rewritten or deleted, and no migration script is needed.

Manual steps, once:

1. Take a backup.
2. Deploy, then run `npm run db:check-indexes`.
3. Run `npm run admin:setup`. All administrators have to sign in again.
4. Add the refund events to the Razorpay webhook. For refunds made earlier, use **Check refund** in the student list.
5. Older registrations have no hold. Review the unpaid ones yourself.

### Registrations from before managed seminars

No migration runs automatically, and none is needed for the API to start. Older registrations have no `seminar` reference. They keep the details the student typed, stay payable, and join only a room created for exactly those details. The API never guesses which managed seminar they belong to.

A new production database has none. If older records are kept, list them before opening registration (read-only, no personal details):

```bash
npm run db:legacy-report
```

To move a group to a managed seminar, first agree on it with the students and take a backup. Use the seminar ID and the exact values from the report. Without `--apply` the command only shows what would happen:

```bash
npm run db:link-legacy -- --seminar SEMINAR_ID --name "..." --date "..." --time "..." --slot "..."
```

It checks seats and duplicates, runs in one transaction, and deletes nothing. Payments keep every value and gain only the seminar reference. A group that already has a live session is refused.

### Backups

- Turn on Atlas backups if the chosen tier supports them, and confirm how long they are kept.
- Also keep an independent copy with `mongodump` (installed in section 6.4). The connection string goes in a mode-600 file, so that it does not appear in the process list. Once, as `deploy`:

```bash
install -d -m 700 /srv/starsteps/shared/backups
install -m 600 /dev/null /srv/starsteps/shared/mongodump.yaml
nano /srv/starsteps/shared/mongodump.yaml   # one line:  uri: "mongodb+srv://.../starsteps_production"
```

For every backup. The parentheses keep the strict file permissions out of the rest of the session, where they would make the next release unreadable for Nginx:

```bash
(
  umask 077
  mongodump --config=/srv/starsteps/shared/mongodump.yaml --gzip \
    --archive=/srv/starsteps/shared/backups/starsteps-$(date +%F-%H%M).archive.gz
)
```

- Backups contain student data. Encrypt them, store a copy outside the VPS, and limit who can open them.
- Take a backup before every deployment that changes database models.

### Restore

Always restore into a new database first, and check it before using it. Create `mongorestore.yaml` like `mongodump.yaml`, with mode 600, but with a user that may write to the new database and **no database name** in the address:

```bash
mongorestore --config=/srv/starsteps/shared/mongorestore.yaml --gzip \
  --archive=/srv/starsteps/shared/backups/FILE.archive.gz \
  --nsFrom='starsteps_production.*' --nsTo='starsteps_restore_check.*'
```

Compare record counts, then point `MONGODB_URI` to the restored database and restart. Do not use `--drop` on production. Practise a restore before launch.

The scripts in `server/scripts` include test-data cleanup and use `MONGODB_URI`. Never run them on the server.

## 10. Cloudflare R2

- Use a private bucket and an API token limited to that bucket with **Object Read & Write**. The code only uploads and reads objects.
- Receipts are stored as `payment-receipts/<Razorpay payment ID>-<code>.pdf`. The code cannot be guessed. The files are private, and WhatsApp gets a signed link that expires after one hour.
- Changing `R2_SECRET_ACCESS_KEY` changes the code for receipts sent later. Older files stay.
- Receipts are also emailed, but the application cannot recreate a lost file on request. Copy the bucket to separate storage periodically.
- Deleting a registration does not delete its receipts. Decide on a retention period.

## 11. External services

No live service has been tested. Complete each column in order.

| Service | Configuration check | Sandbox test | Live test |
|---|---|---|---|
| Razorpay | Test keys set; automatic capture enabled; webhook added | Test payment succeeds, fails, and completes after closing the browser | One small real payment; refund it in the Razorpay dashboard |
| Resend | Sending domain verified; `EMAIL_FROM` uses it | Confirmation and login code to your own address | Receipt email with PDF after a payment |
| Meta WhatsApp | Templates approved; webhook verified; permanent token | Meta test number, if available | One reminder and one receipt to your own number |
| Cloudflare R2 | Bucket private; token limited | Receipt upload in the Razorpay test | WhatsApp opens the receipt |
| LiveKit | URL and keys from one project; webhook added | Private session with a host and one student | Full rehearsal with attendance check |

### Webhook addresses

| Service | URL | Notes |
|---|---|---|
| Razorpay | `https://api.starsteps.in/api/v1/payments/webhook` | Events: `payment.captured`, `payment.failed`, `payment.authorized`, `order.paid`, `refund.created`, `refund.processed`, `refund.failed`. Test and live mode have separate webhooks |
| Meta | `https://api.starsteps.in/api/v1/notifications/whatsapp/webhook` | Subscribe to `messages`, which includes delivery status |
| LiveKit | `https://api.starsteps.in/api/v1/seminar-portal/live/webhook` | Signed with the LiveKit API key and secret |

### Service details

- **Razorpay:** the server accepts only captured payments. Payments left as "authorized" are not marked paid. See also `server/RAZORPAY_WEBHOOK_SETUP.md`.
- **Resend:** without `EMAIL_FROM`, the code uses Resend's shared test sender, which is not suitable for students. Set up the SPF and DKIM records Resend provides.
- **WhatsApp:** the reminder template button must use `https://starsteps.in/` as its fixed part, because the server adds `pay/<token>`. The templates `starsteps_payment_reminder_2` and `starsteps_payment_success` must be approved in language `en`.
- **LiveKit:** browsers connect directly to LiveKit, and camera access requires HTTPS.

## 12. Security review

### Verified

| Check | Result |
|---|---|
| Registration list and all admin endpoints need an admin session | Automated tests: missing, forged, expired and student sessions get 401 |
| Bulk deletion | Admin session, allowed origin, at most 100 per request, transactional |
| Origin checks | Registration, payment, notification and admin login changes return 403 for other origins |
| Razorpay and Meta webhooks | Signatures checked against the raw request, using constant-time comparison |
| CORS | No wildcard. An unknown origin received no CORS permission in a local test |
| Session secrets | Development values are at least 32 characters and all different. Generate new ones for production |
| Admin accounts | bcrypt; sign-in limited to 5 failures per 15 minutes for each visitor address; every admin route checks a permission |
| Admin sessions | Automated tests: a copied cookie is refused after logout, deactivation and password change or reset |
| Frontend | The only environment variable used is `VITE_API_URL` |

### Seminar admin actions

- All eight session and moderation endpoints require an admin session.
- Moderation accepts only student participants in a live session, and validates its input.
- Seminar management, session and moderation changes also check the request origin.
- Do not host untrusted content on any subdomain of `starsteps.in`.

### Unresolved risks

| Priority | Risk | Suggested action |
|---|---|---|
| Medium | The shared password works until the first Super Admin is created | Run `npm run admin:setup` directly after the deployment |
| Medium | Admin sign-in has no second factor | Use long, unique passwords; protect the email accounts |
| Low | A copied admin cookie works until sign-out, 2 idle hours or 8 hours | End sessions under **My Account**, or change `ADMIN_SESSION_SECRET` |
| Low | After a refund, a room token issued before can connect for up to 10 minutes; the student is removed again by the LiveKit webhook | Keep that webhook working |
| Low | Logs hide email addresses, phone numbers, tokens and secrets by pattern. Names or unusual formats can still appear | Restrict log access, keep logs 14 days |
| Low | Several visitors together can use up the 10 login codes per email in 15 minutes, which delays that student's next code | Wait, or help the student directly |
| Medium | Registration needs no login, so seats can be held without paying, for 15 minutes with the seat scheduler and without a limit while it is off | Switch the scheduler on after verification; check "Access & Seats" |

## 13. Logs and monitoring

| Log | Location |
|---|---|
| API | `/home/deploy/.pm2/logs/`, or `pm2 logs starsteps-api` |
| Nginx | `/var/log/nginx/`, rotated by Ubuntu |
| Certificates | `/var/log/letsencrypt/` |

Monitor `https://starsteps.in` and `https://api.starsteps.in/api/v1/health/ready` from an external uptime service. Check disk space, failed webhooks in the Razorpay dashboard, and undelivered receipts and messages in the admin dashboard regularly. See also [Troubleshooting](../TROUBLESHOOTING.md).
