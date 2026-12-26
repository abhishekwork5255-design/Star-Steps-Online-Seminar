# Build from the repository root:
#   docker build -t starsteps-nginx deployment/nginx
# Holds only configuration. Certificates and the website are mounted read-only.
FROM nginx:1.30.9-alpine

RUN rm -f /etc/nginx/conf.d/default.conf \
 && ln -sf /dev/stdout /var/log/nginx/starsteps-web.log \
 && ln -sf /dev/stdout /var/log/nginx/starsteps-api.log

COPY nginx.conf /etc/nginx/nginx.conf
COPY snippets/ /etc/nginx/snippets/
COPY bootstrap/ /etc/nginx/bootstrap/
COPY conf.d/ /etc/nginx/conf.d/

# The image's start scripts would rewrite files in conf.d, which is not needed here.
ENTRYPOINT []
CMD ["nginx", "-g", "daemon off;"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD curl -fsS -o /dev/null -H "Host: starsteps.in" http://127.0.0.1/ || exit 1
