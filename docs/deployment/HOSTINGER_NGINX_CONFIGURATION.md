# Nginx Configuration

Configuration for `starsteps.in`. It contains no secrets. It was tested locally with Ubuntu 24.04's Nginx package (1.24.0), but not on a real server: see the [validation report](HOSTINGER_NGINX_VALIDATION_REPORT.md). Always run `sudo nginx -t` before reloading.

## Files

```text
Browser ── 80/443 ── Nginx ─┬─ starsteps.in      → files in /srv/starsteps/current/client/web/dist
                            ├─ www.starsteps.in  → redirect to starsteps.in
                            ├─ api.starsteps.in  → Node.js on 127.0.0.1:5001
                            └─ any other name    → refused
```

| File | Context | Contents |
|---|---|---|
| `/etc/nginx/nginx.conf` | Main and `http` | Ubuntu's file, **not edited**. It loads `conf.d/*.conf` first, then `sites-enabled/*` |
| `/etc/nginx/conf.d/starsteps-common.conf` | `http` | Maps, log format, rate-limit zones |
| `/etc/nginx/snippets/starsteps-tls.conf` | `server` | Certificate and TLS versions |
| `/etc/nginx/snippets/starsteps-web-headers.conf` | `location` | Website security headers |
| `/etc/nginx/snippets/starsteps-proxy.conf` | `location` | Forwarding to the API |
| `/etc/nginx/sites-available/starsteps-acme` | `server` | Temporary, HTTP only, for the first certificate |
| `/etc/nginx/sites-available/starsteps` | `server` | Final website and API |

Only one of the two site files is enabled at a time. No `upstream` block is needed for a single Node.js process.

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

Save as `/etc/nginx/conf.d/starsteps-common.conf`:

```nginx
# Leave out query strings and hide payment-link tokens in access logs.
map $request_uri $starsteps_log_path {
    default                            "-";
    "~*^/pay/"                         "/pay/[hidden]";
    "~*^/api/v1/payments/resume/"      "/api/v1/payments/resume/[hidden]";
    "~^(?<starsteps_path>[^?]*)"       $starsteps_path;
}

log_format starsteps '$remote_addr [$time_local] "$request_method $starsteps_log_path" '
                     '$status $body_bytes_sent $request_time';

# Limit only POST requests. An empty key is not counted.
map $request_method $starsteps_post_key {
    default "";
    POST    $binary_remote_addr;
}

limit_req_zone $starsteps_post_key zone=starsteps_public:10m rate=30r/m;
limit_req_zone $starsteps_post_key zone=starsteps_orders:10m rate=30r/m;
limit_req_status 429;

# Blocked requests appear in the access log as 429. At the default level the error
# log would also record them, with the full address.
limit_req_log_level warn;

# Lets the website read Nginx's own 429 message. Empty for every other origin.
map $http_origin $starsteps_cors_origin {
    default                "";
    "https://starsteps.in" $http_origin;
}
```

Save as `/etc/nginx/snippets/starsteps-tls.conf`. The certificate files do not exist until section 2 is finished:

```nginx
ssl_certificate     /etc/letsencrypt/live/starsteps.in/fullchain.pem;
ssl_certificate_key /etc/letsencrypt/live/starsteps.in/privkey.pem;
ssl_protocols       TLSv1.2 TLSv1.3;
server_tokens       off;
```

Save as `/etc/nginx/snippets/starsteps-web-headers.conf`:

```nginx
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(self), microphone=(self), display-capture=(self), geolocation=()" always;
add_header Strict-Transport-Security "max-age=86400" always;
add_header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' https://*.razorpay.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https://*.razorpay.com; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' https://api.starsteps.in https://*.razorpay.com https://*.livekit.cloud wss://*.livekit.cloud; frame-src https://*.razorpay.com; object-src 'none'; base-uri 'self'; form-action 'self' https://*.razorpay.com; frame-ancestors 'none'" always;
```

Save as `/etc/nginx/snippets/starsteps-proxy.conf`:

```nginx
proxy_pass http://127.0.0.1:5001;
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-Host "";
proxy_set_header Forwarded "";
proxy_connect_timeout 5s;
proxy_read_timeout 120s;
```

`X-Forwarded-For` is replaced, not extended, so visitors cannot supply a false address. The API trusts this value for its rate limits, so do not remove or change this line. See section 1 of the [deployment guide](HOSTINGER_VPS_DEPLOYMENT.md). The two empty values remove headers that visitors could forge. Other headers, including `Authorization`, cookies and webhook signatures, pass through unchanged, and so does the request body.

## 2. Temporary configuration for the first certificate

Save as `/etc/nginx/sites-available/starsteps-acme`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name starsteps.in www.starsteps.in api.starsteps.in;

    location /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
    }

    location / {
        return 404;
    }
}
```

```bash
sudo install -d -m 755 /var/www/letsencrypt
sudo ln -s /etc/nginx/sites-available/starsteps-acme /etc/nginx/sites-enabled/starsteps-acme
sudo rm /etc/nginx/sites-enabled/default       # removes only the link to Ubuntu's sample site
sudo nginx -t && sudo systemctl reload nginx
```

DNS for all three names must already point to the VPS. Test with `--dry-run` added first, because Let's Encrypt limits failed attempts:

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

After the certificate exists, save as `/etc/nginx/sites-available/starsteps`:

```nginx
# HTTP: certificate checks, otherwise redirect to HTTPS
server {
    listen 80;
    listen [::]:80;
    server_name starsteps.in www.starsteps.in api.starsteps.in;
    server_tokens off;
    access_log /var/log/nginx/starsteps-web.log starsteps;

    location /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

# Refuse unknown host names
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    listen 443 ssl default_server;
    listen [::]:443 ssl default_server;
    server_name _;
    # Ubuntu's nginx.conf still lists TLS 1.0 and 1.1
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_reject_handshake on;
    access_log /var/log/nginx/starsteps-web.log starsteps;
    return 444;
}

# www to the main address
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name www.starsteps.in;

    include snippets/starsteps-tls.conf;

    access_log /var/log/nginx/starsteps-web.log starsteps;
    add_header Strict-Transport-Security "max-age=86400" always;
    return 301 https://starsteps.in$request_uri;
}

# Website
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name starsteps.in;

    include snippets/starsteps-tls.conf;

    root  /srv/starsteps/current/client/web/dist;
    index index.html;
    access_log /var/log/nginx/starsteps-web.log starsteps;

    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_types text/css text/javascript application/javascript application/json image/svg+xml;

    # Hidden files such as .htaccess, and source maps
    location ~ (/\.|\.map$) {
        return 404;
    }

    # File names change with every build
    location /assets/ {
        include snippets/starsteps-web-headers.conf;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        try_files $uri =404;
    }

    location / {
        include snippets/starsteps-web-headers.conf;
        add_header Cache-Control "no-cache" always;
        try_files $uri /index.html;
    }
}

# API and webhooks
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name api.starsteps.in;

    include snippets/starsteps-tls.conf;

    client_max_body_size 128k;
    access_log /var/log/nginx/starsteps-api.log starsteps;

    # Express ignores letter case and a final slash, so these patterns do too.
    location ~* ^/api/v1/registrations/?$ {
        limit_req zone=starsteps_public burst=120 nodelay;
        include snippets/starsteps-proxy.conf;
    }

    location ~* ^/api/v1/payments/create-order/?$ {
        limit_req zone=starsteps_orders burst=120 nodelay;
        include snippets/starsteps-proxy.conf;
    }

    # The address contains a payment-link token, so keep it out of the error log.
    location ~* ^/api/v1/payments/resume/ {
        error_log /var/log/nginx/error.log crit;
        limit_req zone=starsteps_orders burst=120 nodelay;
        include snippets/starsteps-proxy.conf;
    }

    # Used only when Nginx blocks a request. The API's own 429 answers are not changed.
    error_page 429 @rate_limited;
    location @rate_limited {
        default_type application/json;
        add_header Access-Control-Allow-Origin $starsteps_cors_origin always;
        add_header Vary Origin always;
        add_header Retry-After 60 always;
        return 429 '{"success":false,"message":"Too many requests from this network. Please wait a minute and try again."}';
    }

    location /api/v1/ {
        include snippets/starsteps-proxy.conf;
    }

    location / {
        return 404;
    }
}
```

Switch from the temporary site to the final one:

```bash
sudo ln -s /etc/nginx/sites-available/starsteps /etc/nginx/sites-enabled/starsteps
sudo rm /etc/nginx/sites-enabled/starsteps-acme      # removes only the link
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
