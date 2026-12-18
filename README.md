# Nishka Careers Portal
Use a Node.js host (for example Render) with a hosted MySQL or MongoDB Atlas database, and set `NODE_ENV=production` plus the settings above as environment variables.
| `NISHKA_HR_API` | Address of the Nishka One backend. When set, the site lists the jobs HR publishes there and sends each application (with the CV) to HR. Leave out to use `jobs.json`. |
| `NISHKA_SYNC_KEY` | Shared key with the Nishka One backend (`CAREERS_SYNC_KEY` there). When set, each candidate sees the live status HR sets (Shortlisted, Invited, Interview, Offered, On hold, Not selected...) and a withdrawal here also withdraws the application in HR. Applications handled in HR cannot have their status changed in this admin panel. |
# Nishka Careers Portal

Candidate portal (register, login, profile, apply, withdraw) and admin panel (view candidates, download resumes, change application status, export CSV).

## Run locally

```
npm install
npm start
```

- Careers site: http://localhost:8080
- Candidate dashboard: http://localhost:8080/dashboard.html
- Admin panel: http://localhost:8080/admin.html

## Settings

Copy `.env.example` to `.env`, fill it in, and restart the server after any change.

| Setting | Meaning |
|---|---|
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Admin panel login |
| `HR_EMAIL` | Contact email shown in the footer |
| `DB_TYPE` | `mysql`, `mongodb`, or leave out for a local JSON file |
| `MYSQL_*` | MySQL connection (tables are created automatically) |

## Database

Currently MySQL, database `nishka_careers`, tables `users`, `applications`, `resumes`, `sessions`, `counters`.
Resumes are stored in the `resumes` table. Back up this database regularly.

## Editing jobs
With `NISHKA_HR_API` set, jobs come from HR: HR publishes them in Nishka One (HR → Jobs → Publish to careers) and they show here within a minute. CVs must be PDF or DOCX. Without the setting:

Edit `jobs.json`. Changes show immediately; no restart needed.

## Share publicly from this computer

1. `npm start`
2. In a second window: `& "C:\Program Files (x86)\cloudflared\cloudflared.exe" tunnel --url http://localhost:8080`
3. Share the `https://...trycloudflare.com` link it prints. The link changes every time and works only while this computer is on.

## Permanent hosting

Use a Node.js host (for example Render) with a hosted MySQL or MongoDB Atlas database, and set `NODE_ENV=production` plus the settings above as environment variables.
