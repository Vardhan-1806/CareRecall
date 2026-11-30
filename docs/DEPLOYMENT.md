# CareRecall deployment preparation

CareRecall can be built as a Docker image for a container host. This repository does not select or configure a hosting provider or domain. Keep the deployment in staging and use fictional records until privacy, security, and clinical review is complete.

## Required environment variables

Set these in the hosting provider's secret/configuration panel, never in the Dockerfile, image, or source control:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `HOST` | `0.0.0.0` |
| `PORT` | Use the port assigned by the host; the app defaults to `3000` |
| `APP_BASE_URL` | The public HTTPS URL, such as `https://care.example.org` |
| `AUTH_MODE` | `supabase` |
| `CARE_RECALL_DATA_BACKEND` | `supabase` |
| `SUPABASE_URL` | The project's HTTPS URL |
| `SUPABASE_ANON_KEY` | The project's publishable/anon key |
| `SESSION_SECRET` | A unique random value of at least 32 characters |
| `COOKIE_SECURE` | `true` |
| `RATE_LIMIT_REDIS_REST_URL` | HTTPS REST URL for a dedicated Redis compatible rate-limit database |
| `RATE_LIMIT_REDIS_REST_TOKEN` | Secret token for that REST database |

OCR and extraction variables (`OCR_ENDPOINT`, `OCR_API_KEY`, `AI_EXTRACTION_ENDPOINT`, `AI_EXTRACTION_API_KEY`, and `AI_EXTRACTION_MODEL`) are optional. Add them only when the corresponding service is configured, and store keys in the host's secret manager.

Background reminder delivery additionally requires the Web Push variables and setup in [REMINDER_DELIVERY_SETUP.md](REMINDER_DELIVERY_SETUP.md). Until its migration, Edge Function, VAPID secrets, and scheduled invocation have all been verified, the product must describe reminders as browser-only.

## Build and run locally

```powershell
docker build -t carerecall:staging .
docker run --rm -p 3000:3000 `
  -e NODE_ENV=production `
  -e HOST=0.0.0.0 `
  -e PORT=3000 `
  -e APP_BASE_URL=https://care.example.org `
  -e AUTH_MODE=supabase `
  -e CARE_RECALL_DATA_BACKEND=supabase `
  -e SUPABASE_URL=https://your-project.supabase.co `
  -e SUPABASE_ANON_KEY=replace-with-publishable-key `
  -e SESSION_SECRET=replace-with-a-random-secret-of-32-characters-or-more `
  -e COOKIE_SECURE=true `
  -e RATE_LIMIT_REDIS_REST_URL=https://your-database.upstash.io `
  -e RATE_LIMIT_REDIS_REST_TOKEN=replace-with-a-secret-token `
  carerecall:staging
```

Do not use the example values as production credentials. The container health check calls `/api/health/ready`; configure the hosting platform to use this endpoint for readiness and `/api/health/live` for liveness if it supports separate probes.

## Supabase Auth URL configuration

After deciding the final HTTPS domain, configure the Supabase Auth Site URL and allowed redirect URLs to use that exact origin. Ensure signup confirmation emails redirect to the deployed app. Do not include wildcards broader than the required staging and production origins.

## Before opening a deployment to users

- Apply and verify all repository migrations on the intended Supabase project.
- Enable Supabase Auth leaked-password protection and use a private SMTP provider with tested delivery and redirect URLs.
- Test owner, clinician, and staff permissions, invite acceptance, and cross-clinic access using separate real test accounts.
- Verify patient links, revocation, and private document uploads with fictional documents.
- Configure OCR/AI and reminder delivery providers only after their consent, retention, retry, and failure behavior is reviewed.
- Configure the shared write limiter before starting production. The app requires it and fails closed with HTTP 503 if the limiter is unavailable; write APIs use a hashed client address, a 30-request/60-second window, and do not store raw IPs in Redis.
- Configure backup retention and perform a restore drill; add application and provider monitoring and an incident-response contact.
- Have qualified reviewers assess applicable privacy, security, and clinical-language requirements.

The application includes the opt-in browser subscription, service worker, queue migrations, and scheduled Edge Function for Web Push. Migrations 007–008 and worker v1 are deployed to staging. Delivery remains disabled until secrets are configured, cron is scheduled, and phone tests pass. Do not describe it as working in the background before then.
