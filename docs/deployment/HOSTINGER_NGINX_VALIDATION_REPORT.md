# Nginx Validation Report

**Audit date:** 2026-12-25
**Result:** PASS in local containers. NOT TESTED on a real VPS.
**Current target:** Ubuntu 26.04 LTS, see [the last section](#follow-up-ubuntu-2604-lts-2026-12-26). Earlier sections are kept as they were written.
**Backup:** `backups/nginx-production-audit-20261225-141650/` (documents, uncommitted work, build output, Git status, test scripts and logs)

The configuration was extracted directly from the [Nginx guide](HOSTINGER_NGINX_CONFIGURATION.md) and tested as written there.

## Files

- **Inspected:** all five deployment documents, `server/src/server.ts`, the backend routes and origin check, the frontend API calls and routes, `client/web/public/.htaccess`, the frontend build, and the default files of Ubuntu's Nginx package.
- **Modified:** `HOSTINGER_NGINX_CONFIGURATION.md`, `HOSTINGER_VPS_DEPLOYMENT.md`, `HOSTINGER_DEPLOYMENT_CHECKLIST.md`, `HOSTINGER_ROLLBACK_GUIDE.md`.
- **Created:** this report.
- **Unchanged:** `HOSTINGER_ENVIRONMENT_VARIABLES.md` and all application code.

The rate-limit zone, log format and both snippets were already defined in the guide. The original configuration passed `nginx -t`; the problems below appeared only when it was run.

## Issues and corrections

| Severity | Issue found | Correction |
|---|---|---|
| High | A final slash or a capital letter avoided the registration limit: 30 of 30 requests passed | Patterns ignore case and accept a final slash |
| High | Registrations and orders shared one limit that stopped after 21 requests, or about 10 students on one school network | Separate limits, burst 120, same sustained rate of 30 a minute |
| Medium | Orders from payment links had no limit | Included in the order limit |
| Medium | Payment-link tokens could reach the logs through HTTP requests, mixed-case addresses and API failures | Safe log format on every server block, case-insensitive hiding, quieter error log for that route |
| Medium | New log files were readable by every account on the server | Created in advance with mode 640 |
| Low | A blocked student saw only a general connection error | JSON message readable by the website |
| Low | Visitors could send `X-Forwarded-Host` and `Forwarded` to the API. The code does not use them today | Both removed |
| Low | The default TLS server inherited Ubuntu's TLS 1.0 and 1.1 setting. Neither version connected in the test | TLS 1.2 and 1.3 set explicitly |
| Low | The temporary and final site used the same file, and there was no Nginx rollback procedure | Separate files; backup and restore steps added |

## Tests

| Test | Environment | Result |
|---|---|---|
| Full Nginx suite, 96 checks | Ubuntu 24.04, Nginx 1.24.0-2ubuntu7.23 | PASS, 96 of 96 |
| Full Nginx suite, 96 checks | Ubuntu 26.04, Nginx 1.28.3 | PASS, 96 of 96 |
| `nginx -t` | Official `nginx:1.24.0` image with Ubuntu's `nginx.conf` | PASS |
| Real Express application behind Nginx, 18 checks | Node.js 24, local MongoDB, dummy secrets | PASS, 18 of 18 |
| Backend `npx tsc --noEmit` and `npm run build` | Project folder | PASS |
| Backend `npm test` | Copy without `.env`, local MongoDB 8.0 | PASS, 156 of 156 |
| Frontend `npm run lint`, `npx tsc -b`, `npm run build` | Project folder | PASS |
| Production frontend build contains only the production API address | Separate folder | PASS |

The Nginx suite covers the certificate stage, redirects, unknown hosts, TLS versions, page refresh, caching, security headers, hidden files, forwarded headers, request size, rate limits, 429 answers, log content, maintenance mode and rollback. The application checks cover CORS, the admin cookie and session, and signed and rejected webhooks for Razorpay, Meta and LiveKit.

First runs that failed, both because of the test setup:

- **Rate limits:** the mock backend accepted too few connections, so the bursts were slow and the limit refilled. After correcting the mock, both full suites were run again.
- **One LiveKit test:** it needs `LIVEKIT_URL`, which it does not set itself. The full backend suite was run again with a dummy address.

Vite still warns that the main JavaScript file is larger than 500 kB (1,109 kB, 297 kB compressed). This affects loading time, not correctness.

## Not tested

- Real certificate issue and renewal, which need DNS and the VPS. A self-signed certificate was used.
- Firewall, and closure of port 5001 from outside.
- IPv6 connections, systemd reloads and log rotation.
- Live Razorpay, Meta, LiveKit, Resend and R2 traffic.
- Content Security Policy in a browser with a real payment and seminar.

## Remaining risks

| Priority | Risk | Action |
|---|---|---|
| Medium | The production fixes and the follow-up changes below are not on `main` yet. The deployment steps use `origin/main` and would leave them out | Review, merge and push before deploying |
| Medium | An API with this change is unreachable on hosts that connect from outside the machine, such as Render | Do not deploy this code to the old `onrender.com` service while it is in use |
| Low | On a new, empty database, repeated LiveKit webhooks can be recorded twice until the unique index is built | Run the index check in section 9 of the deployment guide before the first seminar |
| Low | Nginx error logs can contain an admin's search text when the API is down | Keep logs restricted |
| Low | With IPv6, one visitor can use many addresses to avoid limits | Leave out `AAAA` records at first |

## Follow-up: files in `deployment/`

The configuration was moved unchanged from the guide into `deployment/nginx`, in one file for log format, limits and sites. Tested on 2026-12-25 through the compose file, without network access and with a temporary self-signed certificate:

| Test | Result |
|---|---|
| Nginx 1.30.9 container, 39 checks: redirects, certificate path, page refresh, `/payment-failed`, caching, headers, unknown hosts, TLS versions, forwarded headers, request size, rate limits, hidden payment links in logs | PASS, 39 of 39 |
| Container with a read-only file system, reduced rights and health check | PASS |
| Certificate-only container | PASS |
| `nginx -t` with Nginx 1.24.0, the version in Ubuntu 24.04 | PASS |

Host networking of the container was not tested, because it needs a Linux server.

## Follow-up: application changes on the same day

Two risks found by this audit were then fixed in the application:

- **Login-code limits** (`server/src/routes/seminarPortalAuth.routes.ts`), per 15 minutes:

| Counted by | Code requests | Code checks |
|---|---|---|
| Network address | 200 | 300 |
| Address and email | 5, with 30 seconds between codes | 10 |
| Email, all visitors | 10 | Five guesses per code, also when sent at the same moment |

- **Local binding** (`server/src/server.ts`): the API listens only on `127.0.0.1`.

| Test | Result |
|---|---|
| Complete backend suite, including 17 new tests | PASS, 173 of 173 |
| Type check and production build | PASS |
| Production build behind Nginx 1.24.0, with the worker and scheduler on | PASS, 26 of 26 |

One existing LiveKit test failed once on a new test database, because it does not wait for a unique index. The original code fails in the same way. The test now waits for the index.

## Follow-up: deployment configuration audit, 2026-12-26

An audit of all deployment files found ten problems, mostly in the instructions. The Nginx files needed no change.

| # | Severity | Problem | Correction |
|---|---|---|---|
| 1 | Medium | The trial start failed once the seat scheduler was on | Trial switches off all four schedulers and the Razorpay worker |
| 2 | Medium | `umask 077` from a backup made a later release unreadable for Nginx | Backup runs in a subshell; the release sets `umask 022` |
| 3 | Medium | `mongodump` and `mongorestore` were never installed | Installation added to section 6.4 of the deployment guide |
| 4 | Low | PM2 stopped the API after 15 seconds, but one provider call can take 20 | `kill_timeout` is 60 seconds |
| 5 | Low | Changed Nginx and PM2 files never reached the server | Comparison and refresh step added to section 7 |
| 6 | Low | The container instructions needed a release before one existed | Certificate step uses the exported files. Missing folders stop the start instead of being created |
| 7 | Low | One `exit` did not return to `ops` | Commands are run in a new `ops` connection |
| 8 | Low | The admin session was described as a signed cookie | Text corrected |
| 9 | Low | The certificate container was always reported as unhealthy | It has its own health check and mounts only the certificate-check folder |
| 10 | Low | Optional variables were missing from the templates | Added as comments with their defaults |

Tested on macOS with Node.js 24.18.0:

| Test | Result |
|---|---|
| Nginx 1.24.0 and 1.30.9, built from source, with only paths and ports changed: `nginx -t` for both configurations, and 30 checks each | PASS, 30 of 30 on both |
| Old and new health check command against the certificate configuration | Old fails with 404, new passes, and fails when Nginx is stopped |
| `docker compose config`, with and without the `bootstrap` profile | PASS |
| PM2 7.1.4 with a test program: one process, release switch, new `kill_timeout` applied, 20 seconds of work finished before the stop | PASS |
| Trial switches from the guide against the API's own settings check, with all schedulers on in `api.env` | PASS |
| Refresh step, file permissions after a backup, and syntax of all shell blocks | PASS |
| `mongodb-database-tools` and its signing key exist in MongoDB's source for Ubuntu 24.04 | Confirmed, not installed |

Not tested: building or running the container (Docker was off), the commands on Ubuntu, real certificates, the firewall, a restart after a reboot, and a real backup and restore.

## Follow-up: Ubuntu 26.04 LTS, 2026-12-26

The VPS runs Ubuntu 26.04.1 LTS, so the instructions written for 24.04 were checked again. Only MongoDB's package source had to change.

| Item | Written for 24.04 | On 26.04 |
|---|---|---|
| Node.js 24 | NodeSource `setup_24.x` | Works unchanged; the source does not depend on the Ubuntu version |
| MongoDB Database Tools | `noble` source | `resolute` source exists and contains the tools. `noble` also installed, but is no longer used |
| Nginx, Certbot, `ufw` | Ubuntu packages | Same names and commands |
| SSH | `systemctl reload ssh` | Works in an SSH session. Without one the service is not running; explained in section 6.2 of the guide |
| TLS comment in `starsteps.conf` | Ubuntu's file lists TLS 1.0 and 1.1 | No longer true on 26.04. Comment corrected, settings unchanged |
| `sudo`, `install`, `cp` and similar | GNU versions | Now Rust versions (`sudo-rs`, `uutils`). The guide's commands worked |

### Checks performed

In local containers with Ubuntu 26.04.1. "Services" is an arm64 container running systemd; "amd64" is the processor type of the VPS, emulated.

| Check | Where | Result |
|---|---|---|
| Install Node.js 24.24.0, npm 11.21.3, PM2 7.1.4, Nginx 1.28.3, Certbot 4.0.0 | Both | PASS |
| Install MongoDB Database Tools 100.20.1 from `resolute` | Both | PASS |
| `npm ci` and production builds of backend and website | Both | PASS |
| `nginx -t` with the temporary and the final configuration | Both | PASS |
| Guide sections 6.1 to 6.6, and all of section 7 | Services | PASS |
| Accounts, SSH keys, refused root and password sign-in, SSH reload | Services | PASS |
| `ufw`: 22, 80 and 443 open from another container; a test service on another port blocked | Services | PASS |
| Certificate request, forced renewal and Nginx reload by the deploy hook | Services, with Pebble, a local test version of Let's Encrypt | PASS |
| `certbot.timer` active, `certbot.service` runs, log rotation keeps mode 640 | Services | PASS |
| Redirects, page refresh, headers, TLS versions, unknown host, request size, rate limit (121 of 150 passed), hidden payment links | Services | PASS |
| Restart: Nginx, `ufw`, `certbot.timer`, PM2 and the API return by themselves | Services, container restart | PASS |
| Second release, rollback, Nginx backup and restore, maintenance mode | Services | PASS |
| `mongodump`, `mongorestore` into a new database, `db:check-indexes` | Services, local MongoDB 8.0 | PASS |
| Optional container: `compose config`, build, `nginx -t`, both health checks | Docker Desktop, without network | PASS |
| Backend type check and tests | Copy without `.env`, macOS, Node.js 24.18.0 | PASS, 365 of 365 |
| Website lint, type check, build and tests | Same copy | PASS, 15 of 15 tests |

Differences from the guide: `ops` could use `sudo` without a password, `ufw enable` ran with `--force`, and the repository came from a local copy of `main` instead of GitHub.

Failed runs:

- **`certbot renew --dry-run`: FAIL, not passed yet.** This command ignores the local test server and contacted Let's Encrypt's staging service for `starsteps.in`, twice. It failed because the public DNS does not point to the VPS. No certificate was issued.
- **First forced renewal:** Certbot did not trust the local test server. It passed after the certificate check was switched off for the test.
- **First backend test run:** the test database name did not end in `_test`. The complete suite passed with a correct name.
- **systemd on emulated amd64:** several system services failed under emulation, so services were tested only on arm64.

### Checks that need the real VPS

| Check | Why |
|---|---|
| Services, restart and firewall on the VPS itself | Containers share the kernel of the computer. The kernel, Hostinger's image and its panel firewall were not tested |
| Real certificate and `certbot renew --dry-run` | Needs the DNS change |
| Port 5001 closed from the internet | Needs the public address |
| Connection to MongoDB Atlas, backup and restore there | Needs the Atlas access list with the VPS address |
| Razorpay, Resend, Meta, R2 and LiveKit | Needs real accounts and webhooks |
| Optional container with host networking | Needs Linux. Docker packages for 26.04 exist but were not installed |

### Remaining risks

| Priority | Risk | Action |
|---|---|---|
| High | `starsteps.in` and `www` point to another Hostinger service, also over IPv6, and `api` does not exist | Replace the records before requesting the certificate: section 5 of the deployment guide |
| Low | Hostinger's image may contain other packages or SSH settings than the official one | Compare `sudo sshd -T` and `sudo ss -tlnp` with the guide before going live |
| Low | `sudo-rs` and `uutils` are new. Commands outside the guide may behave differently | Test other scripts before using them |
