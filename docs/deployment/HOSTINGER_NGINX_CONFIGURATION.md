# Nginx Configuration

Configuration for `starsteps.in`. It contains no secrets. It was tested locally with Ubuntu 26.04's Nginx package (1.28.3), with Ubuntu 24.04's (1.24.0) and with Nginx 1.30.9 in a container, but not on a real server: see the [validation report](HOSTINGER_NGINX_VALIDATION_REPORT.md). Always run `sudo nginx -t` before reloading.

## Files

```text
Browser ── 80/443 ── Nginx ─┬─ starsteps.in      → files in /srv/starsteps/current/client/web/dist
                            ├─ www.starsteps.in  → redirect to starsteps.in
                            ├─ api.starsteps.in  → Node.js on 127.0.0.1:5001
                            └─ any other name    → refused
```

The configuration is kept in [`deployment/nginx`](../../deployment/README.md). Edit it there, not only on the server.

| File in `deployment/nginx` | Place on the server | Contents |
|---|---|---|
| `conf.d/starsteps.conf` | `/etc/nginx/conf.d/` | Log format, rate-limit zones, website and API |
| `snippets/starsteps-tls.conf` | `/etc/nginx/snippets/` | Certificate and TLS versions |
| `snippets/starsteps-web-headers.conf` | `/etc/nginx/snippets/` | Website security headers |
| `snippets/starsteps-proxy.conf` | `/etc/nginx/snippets/` | Forwarding to the API |
| `bootstrap/starsteps-acme.conf` | `/etc/nginx/conf.d/`, temporarily | HTTP only, for the first certificate |
| `nginx.conf`, `Dockerfile` | Not used | Only for the optional container |

Ubuntu's own `/etc/nginx/nginx.conf` is not edited. It loads `conf.d/*.conf`. Only one of the two `starsteps` files may be in `conf.d` at a time. No `upstream` block is needed for a single Node.js process.

Values taken from the application:

| Item | Value | Reason |
|---|---|---|
| API port | `5001` | Default in `server.ts` |
| API paths | `/api/v1/...` | Includes all webhooks |
| Website folder | `/srv/starsteps/current/client/web/dist` | Vite output |
| Page fallback | `index.html` | Routes such as `/admin` and `/pay/:token` exist only in the browser |
| Request size | `128k` | Express accepts up to 100 KB of JSON, and there are no file uploads |
| WebSocket | Not configured | The API has none; browsers connect directly to LiveKit |

## 1. Shared settings

If Nginx is already configured on the server, save a copy first (section 5).

Create the log files before Nginx does. Otherwise they are readable by every account until the first rotation:

```bash
for f in web api; do
  sudo test -e /var/log/nginx/starsteps-$f.log ||
    sudo install -m 640 -o www-data -g adm /dev/null /var/log/nginx/starsteps-$f.log
done
```

Copy the snippets. `/srv/starsteps/setup` holds an exported copy of `deployment/` (section 6.6 of the deployment guide):

```bash
sudo install -m 644 /srv/starsteps/setup/deployment/nginx/snippets/*.conf /etc/nginx/snippets/
```

The certificate files named in `starsteps-tls.conf` do not exist until section 2 is finished.

`X-Forwarded-For` is replaced, not extended, so visitors cannot supply a false address. The API trusts this value for its rate limits, so do not remove or change this line. See section 1 of the [deployment guide](HOSTINGER_VPS_DEPLOYMENT.md). The two empty values remove headers that visitors could forge. Other headers, including `Authorization`, cookies and webhook signatures, pass through unchanged, and so does the request body.

## 2. Temporary configuration for the first certificate

```bash
sudo install -d -m 755 /var/www/letsencrypt
sudo install -m 644 /srv/starsteps/setup/deployment/nginx/bootstrap/starsteps-acme.conf /etc/nginx/conf.d/
sudo rm /etc/nginx/sites-enabled/default       # removes only the link to Ubuntu's sample site
sudo nginx -t && sudo systemctl reload nginx
```

DNS for all three names must already point to the VPS, without old `AAAA` records (section 5 of the deployment guide). Test with `--dry-run` added first, because Let's Encrypt limits failed attempts:

```bash
sudo certbot certonly --webroot -w /var/www/letsencrypt --cert-name starsteps.in \
  -d starsteps.in -d www.starsteps.in -d api.starsteps.in \
  --deploy-hook "systemctl reload nginx"
```

Continue only if `sudo certbot certificates` lists `starsteps.in` with all three names.

Certbot renews automatically through a system timer and reloads Nginx after a renewal. Check it:

```bash
systemctl list-timers | grep certbot
sudo certbot renew --dry-run
```

## 3. Full configuration

After the certificate exists, replace the temporary file with the final one:

```bash
sudo rm /etc/nginx/conf.d/starsteps-acme.conf      # the original stays in the repository
sudo install -m 644 /srv/starsteps/setup/deployment/nginx/conf.d/starsteps.conf /etc/nginx/conf.d/
sudo nginx -t && sudo systemctl reload nginx
```

If the test fails, Nginx keeps running with the old configuration. Correct the file and test again; do not restart Nginx until the test passes.

If the VPS has no IPv6, `nginx -t` reports `Address family not supported`. Remove the `listen [::]` lines in that case.

## 4. Notes

- **Headers on the API:** the application already sets security headers with `helmet`, so they are not repeated in Nginx.
- **Rate limits:** registrations and payment orders are counted separately, each with 30 requests a minute per address and a burst of 120. The reasons:
  - About 100 students may share one school address. Each sends one registration and one order, so a class can submit at the same moment with room for some retries. The earlier shared limit with a burst of 20 stopped after 21 requests, or about 10 students.
  - The sustained rate stays low because every registration can send an email. Only the burst was raised.
  - For a group well above 100 students on one network, raise `burst` beforehand.
  - Webhooks are not limited, because providers may send many at once. `/payments/verify` is not limited either, so that a paid student is never refused.
  - Login codes and admin sign-in have limits inside the application. For each address, it allows 200 login-code requests and 300 code checks in 15 minutes, which is enough for a class of 100. Stricter limits apply per email.
  - A blocked visitor gets a JSON message that the website can show.
- **Content Security Policy:** it starts in report-only mode, so it blocks nothing. The Razorpay entries are based on observed domains, not an official Razorpay list. Complete a test payment and a seminar, check the browser console for reports, adjust, and only then rename the header to `Content-Security-Policy`.
- **LiveKit domain:** the policy assumes LiveKit Cloud. Change `*.livekit.cloud` for a self-hosted server.
- **HSTS:** starts at one day for the website and `www`. Raise both to `31536000` after HTTPS has been stable for a week. The API already sends one year through `helmet`, which affects only `api.starsteps.in` and names below it.
- **Error logs:** a failed API request is logged with its full address, which can include an admin's search text. Payment-link requests are excluded. Keep `/var/log/nginx/*.log` at mode 640.
- **`.htaccess`:** this Apache file is copied into the build but has no effect in Nginx. The configuration above hides it.
- **Port 5001:** the API accepts connections only from `127.0.0.1`. Do not add a firewall rule for 5001.

## 5. Change and roll back safely

Before every change, as `ops`:

```bash
B=/root/nginx-backup-$(date +%Y%m%d-%H%M%S).tar.gz
sudo tar -czf "$B" -C /etc nginx && echo "$B"
```

After editing:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

To return to a saved copy, set `B` to its path. The current files are moved aside, not deleted:

```bash
sudo tar -tzf "$B" >/dev/null &&
  sudo mv /etc/nginx "/etc/nginx.failed-$(date +%Y%m%d-%H%M%S)" &&
  sudo tar -xzf "$B" -C /etc &&
  sudo nginx -t && sudo systemctl reload nginx
```

The copy does not include certificates, which stay in `/etc/letsencrypt`.

## 6. Check after reloading

```bash
sudo nginx -T 2>/dev/null | grep -c starsteps_public            # 2 or more: shared settings loaded
curl -sI  http://starsteps.in/ | head -3                       # 301 to https
curl -sI  https://www.starsteps.in/ | head -3                  # 301 to starsteps.in
curl -so /dev/null -w '%{http_code}\n' https://starsteps.in/admin        # 200
curl -so /dev/null -w '%{http_code}\n' https://starsteps.in/.htaccess    # 404
curl -s   https://api.starsteps.in/api/v1/health
curl -so /dev/null -w '%{http_code}\n' https://api.starsteps.in/api/v1/registrations   # 401
curl -sko /dev/null -w '%{http_code}\n' --resolve unknown.example:443:127.0.0.1 https://unknown.example/   # on the VPS: 000, refused
sudo ls -l /var/log/nginx/                                     # starsteps logs: -rw-r-----
curl -m 5 http://api.starsteps.in:5001/api/v1/health           # from another computer: must fail
```
