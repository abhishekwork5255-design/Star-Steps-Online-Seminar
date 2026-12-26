# Local development

## Requirements

Node.js 24 and a MongoDB replica set. Registration uses transactions, so a single MongoDB without a replica set does not work. A local one in Docker:

```bash
docker run -d --name starsteps-dev-mongo -p 127.0.0.1:27017:27017 mongo:8.0 --replSet rs0 --bind_ip_all
docker exec starsteps-dev-mongo mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
```

## Start

```bash
cd server
cp -n .env.example .env          # then fill in what you need
npm ci
npm run dev                      # http://127.0.0.1:5001

cd ../client/web
cp -n .env.example .env.local
npm ci
npm run dev                      # http://localhost:5173, admin at /admin
```

[How to create the secrets](deployment/HOSTINGER_ENVIRONMENT_VARIABLES.md#generate-secrets). Then create your admin account with `npm run build && npm run admin:setup`; see [Admin accounts](ADMIN_ACCOUNTS.md).

**`npm run dev` uses the database in `.env` and restarts after every change.** Each start adds missing collections, indexes and automation settings there, and the Razorpay worker processes waiting events. Never point it at the production database.

## Safe defaults

- Use Razorpay test keys. Live keys are refused outside production.
- Leave `WHATSAPP_DRY_RUN=true` and all four `ENABLE_..._SCHEDULER` values `false`.
- **A Resend key sends real emails, also in development; there is no dry-run mode for email.** Use only your own address in test registrations. Rescheduling or cancelling a seminar emails everyone registered for it. To prevent that, leave `RESEND_API_KEY` empty or switch email off under **Notifications**.
- Razorpay, Meta and LiveKit cannot reach your computer, so webhooks do not arrive. A finished checkout still works. An unpaid order is checked at Razorpay after 10 minutes.

## Tests

```bash
cd server
export MONGODB_TEST_URI='mongodb://127.0.0.1:27017/starsteps_test?replicaSet=rs0&directConnection=true'
export LIVEKIT_URL=wss://livekit.invalid
npm run typecheck && npm test

cd ../client/web
npm run lint && npm test
VITE_API_URL=https://api.starsteps.in/api/v1 npm run build
```

The test database name must end in `_test` or `-test`. The tests replace all external services, so they prove nothing about the real ones.

`server/dist` contains four outdated files that are tracked in Git. Production always builds its own copy.
