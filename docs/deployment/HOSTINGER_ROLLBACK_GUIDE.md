# Rollback Guide

Use this when a new release causes problems. Every release keeps its own complete build, so returning to the previous one needs no rebuild. See the [deployment guide](HOSTINGER_VPS_DEPLOYMENT.md) for the folder layout.

The first deployment has no earlier release. If it fails, show a maintenance page (below) and fix the problem.

## When to roll back

- The API does not start, or keeps restarting
- Registration, payment or admin login fails
- Private data is shown to the wrong person: enable maintenance mode immediately, then investigate

If only one external service fails, check its settings and status page first.

## 1. Return to the previous release

As `deploy`:

```bash
ls -1t /srv/starsteps/releases
readlink /srv/starsteps/current
pm2 logs starsteps-api --lines 200 --nostream > ~/incident-$(date +%F-%H%M).log

PREV=/srv/starsteps/releases/REPLACE_WITH_PREVIOUS_FOLDER
test -f "$PREV/server/dist/server.js" && test -f "$PREV/client/web/dist/index.html" &&
  ln -sfn "$PREV" /srv/starsteps/current &&
  pm2 startOrRestart /srv/starsteps/shared/ecosystem.config.cjs --update-env
```

Do not roll back to a commit from before the production fixes in section 1 of the deployment guide. If that cannot be avoided, first pause the payment reminder automation in the admin dashboard.

The saved log may contain personal data. Delete it after the investigation.

## 2. Verify

```bash
readlink "/proc/$(pm2 pid starsteps-api)/cwd"      # previous release
curl -fsS https://api.starsteps.in/api/v1/health/ready
curl -fsS https://api.starsteps.in/api/v1/payments/fee
curl -so /dev/null -w '%{http_code}\n' https://api.starsteps.in/api/v1/registrations   # 401
```

Then sign in to the admin dashboard, open the website in a private window, and run `pm2 save`.

## 3. Environment changes

`api.env` is shared by all releases, so a code rollback does not undo changes to it. Keep a copy before each edit:

```bash
cp -p /srv/starsteps/shared/api.env "/srv/starsteps/shared/api.env.$(date +%Y%m%d-%H%M%S)"
```

The PM2 file `shared/ecosystem.config.cjs` and the Nginx files are shared in the same way. If the failed release changed them, restore the copies made during the deployment.

Restart after restoring a copy. Delete old copies when they are no longer needed, because they contain secrets.

## 4. Database

- **Do not restore the database just because the code was rolled back.** A restore loses every registration and payment made since the backup.
- There is no migration system. Models currently only add fields, collections and indexes, which older code normally ignores. Check this again for each release that changes `server/src/models`.
- **Releases from before seat holds do not know the registration status `expired`.** They count these registrations as taken seats, ignore refunds when a student joins, and send no change notices. Before such a rollback, set `ENABLE_SEAT_EXPIRY_SCHEDULER=false`. Nothing is lost, and the newer release continues with the same data.
- **Releases from before individual accounts know only the shared password.** Keep `ADMIN_PASSWORD_HASH` in `api.env` until such a rollback is no longer needed. After the rollback everyone who has that password can sign in again, also people whose account was deactivated.
- New unique indexes stay in the database after a rollback. They only refuse duplicates that would be errors in older releases too.
- Restore only if data was damaged. Turn on maintenance mode, restore into a new database, compare it, and then switch `MONGODB_URI`. Afterwards, compare payments with the Razorpay dashboard.
- Permanently deleted registrations can only be recovered from a backup.

## 5. Payments during an outage

- Razorpay retries webhooks that fail, for a limited time. Stored webhooks are processed after the restart.
- Compare Razorpay payments with the admin dashboard for the outage period.
- Do not send receipts by hand before checking, to avoid duplicates.

## 6. Maintenance mode

As `ops`, in the website and API `server` blocks of `/etc/nginx/conf.d/starsteps.conf`, add this line directly below `server_name`:

```nginx
return 503;
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

This also pauses webhooks, which the providers retry for a limited time. Remove the line and reload to finish.

If an Nginx change itself caused the problem, restore the saved copy: see section 5 of the [Nginx guide](HOSTINGER_NGINX_CONFIGURATION.md).

To stop the background jobs as well, run `pm2 stop starsteps-api` as `deploy`.

## 7. Suspected secret leak

1. Create a new key at the provider, update `api.env` and restart.
2. Disable the old key.
3. If admin access may be affected, change `ADMIN_SESSION_SECRET`, which signs everyone out, and reset the passwords of the affected accounts. Check the audit log.
4. Review provider, admin and server logs for the affected period.

## After a rollback

Record what happened, the commit, the time and any affected payments. Fix the problem on a development machine, run all checks, and deploy it as a new release. Do not edit files inside a release folder.
