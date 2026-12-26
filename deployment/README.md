# Deployment files

Prepared and tested locally only. No VPS, domain, DNS record or certificate exists yet. These files contain no secrets and no certificates.

| File | Use |
|---|---|
| `nginx/conf.d/starsteps.conf` | Website and API |
| `nginx/snippets/` | TLS, website headers and API forwarding |
| `nginx/bootstrap/starsteps-acme.conf` | HTTP only, until the first certificate exists |
| `nginx/nginx.conf`, `nginx/Dockerfile`, `nginx/bootstrap/nginx.conf`, `docker/nginx-compose.yml` | Optional Nginx container |
| `pm2/ecosystem.config.cjs` | API process |

`starsteps.in` appears in `conf.d`, `bootstrap`, the TLS snippet and the content policy in the header snippet. Change all of them for another domain.

## Recommended: Ubuntu's Nginx package

Follow the [deployment guide](../docs/deployment/HOSTINGER_VPS_DEPLOYMENT.md) and the [Nginx guide](../docs/deployment/HOSTINGER_NGINX_CONFIGURATION.md). Ubuntu updates the package automatically.

## Alternative: container

Use it only if Ubuntu's Nginx is not installed or is stopped, because both need ports 80 and 443. It works only on Linux: the API listens on `127.0.0.1`, so the container shares the server's network. No other port is opened.

```bash
cd /srv/starsteps/current/deployment/docker

# First certificate only
docker compose -f nginx-compose.yml --profile bootstrap up -d --build bootstrap
#   request the certificate as in the Nginx guide, with this deploy hook instead:
#   --deploy-hook "docker exec starsteps-nginx-1 nginx -s reload || true"
docker compose -f nginx-compose.yml --profile bootstrap rm -sf bootstrap

# Website and API
docker compose -f nginx-compose.yml up -d --build nginx
docker compose -f nginx-compose.yml exec nginx nginx -t
```

- After every release, run `up -d --build --force-recreate nginx`. Otherwise the container keeps serving the previous website.
- Logs: `docker compose -f nginx-compose.yml logs nginx`.
- The Nginx version is fixed in the `Dockerfile`. Update it regularly to the newest stable version, because nothing updates it automatically.

## Test locally

The container can be tested without touching other containers or ports. Use a second compose file that sets `network_mode: none` for the service, and point `STARSTEPS_WEB_DIST`, `STARSTEPS_CERTIFICATES` and `STARSTEPS_ACME` to temporary folders with a self-signed certificate. Never put a certificate in this repository. Results are in the [validation report](../docs/deployment/HOSTINGER_NGINX_VALIDATION_REPORT.md).
