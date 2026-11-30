# Deploying the backend (Railway)

## Settings
- Start command: `npm start` (set in `railway.json`; never `nodemon`/`npm run dev`)
- Health check path: `/health` (returns 503 if MongoDB is unreachable)
- Restart policy: `ON_FAILURE`, up to 10 retries (in `railway.json`)
- Variables: see `.env.example`. `MONGODB_URI` and `JWT_SECRET` are required; the server exits at startup with a clear message if either is missing.

## Database migrations
Run once after deploying v2 (safe to re-run; applied steps are skipped):

```bash
railway link                              # pick project "acceptable-trust", service "backend"
railway run npm run migrate -- --dry-run  # shows what will change, changes nothing
railway run npm run migrate               # applies it
```

Steps:
1. `001-drivers-to-resource`: copies every `driver` user into the `drivers` collection with the **same id** (old rides keep their driver), then removes the driver logins and their notifications.
2. `002-ride-time-slots`: fills `scheduledStart`/`scheduledEnd` on older rides (default 2h when no end time). This also runs automatically at startup.
3. `003-vehicle-status`: resets stored `busy` vehicle status to `available`; "busy" is now worked out from bookings.

Back up the database (Atlas snapshot or `mongodump`) before running step 1.

## Startup log
A healthy boot prints the port, environment, which integrations are configured, then `Database ready`. If the DB is unreachable it retries with backoff (1s to 30s) instead of crashing.
