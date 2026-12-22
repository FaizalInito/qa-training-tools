# QA Training Tools (TRAINING)

Practice tools for QA intern test case writing and execution. Only made-up data.

- `visitor-pass/` Visitor Pass, the easy tool (requirements VP-01 to VP-15, hidden bugs E1 to E9).
- `lib/trainer.js` Trainer area at `/trainer`: dashboard with intern links, feature and bug switches, test data, reset, activity log with CSV download.
- `lib/common.js` Shared helpers, database tables and the activity log. Every page view, action, sign-in attempt and trainer change is logged; logs are never edited or deleted.

## Hosting

Vercel runs `api/index.js` for every address (see `vercel.json`). The database is Neon Postgres, read from `DATABASE_URL` (Vercel's Neon integration sets it). Set `TRAINER_PASSWORD` in Vercel's environment variables. Tables are created automatically on first use.

## Local testing

```
LOCAL_SQLITE=./local.db node server.js   # trainer password: trainer
```
