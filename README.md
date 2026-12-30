# LinkedIn Profile Tracker

A shared browser-based workspace for tracking LinkedIn profiles, countries, and outcomes.

## Run

```powershell
npm start
```

Open `http://127.0.0.1:8000`.

## Data

When running locally with `npm start`, the server stores profiles in `data/linkedin-profiles.json` and keeps `data/linkedin-profiles.csv` synchronized. Set `DATA_DIR` or `PROFILE_DB_FILE` to change storage locations. To use MySQL locally instead, set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME` in your environment before starting the server. `DATABASE_URL` is also supported and takes precedence when set. Local MySQL connections do not use TLS by default; set `MYSQL_SSL=true` if your database requires it.

## Deploy to Vercel for collaboration

Vercel's serverless filesystem is temporary, so the deployed app uses a managed MySQL database instead of the local JSON file.

1. Create a MySQL database that accepts TLS connections from Vercel. It must have a hostname reachable from Vercel's serverless functions; `localhost` refers to the Vercel function itself, not your computer.
2. In the Vercel project settings, add these environment variables for Production (and Preview if needed):
   - `DATABASE_URL`: `mysql://USER:PASSWORD@HOST:3306/DATABASE`. URL-encode special characters in the username or password. Alternatively, configure `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME` separately.
   - `APP_PASSWORD`: a strong password that you and your colleague will share.
   - `SESSION_SECRET`: a private random value with at least 32 characters. Generate one with `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`.
   - `MYSQL_SSL=false`: optional, for local MySQL only. Leave it unset for Vercel so TLS certificate validation stays enabled.
3. Deploy the project. The Vercel API creates its tables and imports the initial profile rows from `SpiderMan - Company Targets.csv` once, then stores inserts, edits, and deletes in MySQL.
4. Share the deployed URL and `APP_PASSWORD` with your colleague. Both of you will see the same rows; sign-in sessions are stored in secure HTTP-only cookies and expire after seven days.

The local JSON database is excluded from Git, so it is not uploaded to Vercel. The initial committed CSV seeds the hosted database. To preserve your current local sheet values as well, run this once from your workspace after setting `DATABASE_URL` in PowerShell; it merges local rows into MySQL without deleting rows:

```powershell
$env:DATABASE_URL = "mysql://USER:PASSWORD@HOST:3306/DATABASE"
npm run db:import-local
Remove-Item Env:DATABASE_URL
```

Keep `DATABASE_URL`, `DB_PASSWORD`, `APP_PASSWORD`, and `SESSION_SECRET` only in Vercel's environment settings or your local environment; never commit them.

Profiles can be added from the side panel or imported from CSV. Click a profile URL in the sheet to copy it. Duplicate LinkedIn profile URLs are blocked.
