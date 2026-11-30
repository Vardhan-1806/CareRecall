# Background reminder delivery setup

This adds opt-in Web Push reminders. Notifications contain only a generic prompt and never include patient names, medicines, doses, or instruction wording. Delivery is **not active** until every setup step below has been completed and tested on HTTPS with a real phone/browser.

## Code and database

1. Apply `supabase/migrations/202611290007_patient_web_push.sql` and `202611290008_reminder_worker_exec.sql` after migrations 001–006.
2. Deploy `supabase/functions/deliver-reminders/index.ts` as `deliver-reminders` with JWT verification disabled. The function authenticates each request with its own `x-worker-secret` header.
3. Configure these Supabase Edge Function secrets: `REMINDER_WORKER_SECRET` (random, at least 32 bytes), `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, and `WEB_PUSH_VAPID_SUBJECT` (a `mailto:` contact or HTTPS origin). The function also needs the project's standard `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` function secrets.
4. Set `WEB_PUSH_VAPID_PUBLIC_KEY` on the CareRecall web server too. Keep `WEB_PUSH_DELIVERY_READY` unset/false until the Edge Function and cron pass the phone checks below. The private key must never be placed in this app server's environment or sent to browsers.

Generate one VAPID key pair with a trusted `web-push` installation (`npx web-push generate-vapid-keys`) and keep the private key in the Supabase secret manager. Use the same public key in the app and Edge Function. Do not paste keys into chat, source control, SQL history, or a public issue.

## Schedule the worker

Enable `pg_cron` and `pg_net` in the Supabase project. Store the Supabase project URL and the worker secret in Vault, with secret names `carerecall_project_url` and `carerecall_worker_secret`. Then schedule a one-minute invocation from the SQL editor:

```sql
select cron.schedule(
  'carerecall-reminder-delivery',
  '* * * * *',
  $$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'carerecall_project_url') || '/functions/v1/deliver-reminders',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'carerecall_worker_secret')
      ),
      body := '{}'::jsonb
    );
  $$
);
```

Review the Cron run history and Edge Function logs. The worker claims deliveries to prevent overlapping sends, retries provider failures with backoff, caps attempts at five, drops expired browser endpoints, and recovers jobs left in `sending` after a worker timeout. Queue keys are unique per patient preference and local date. Delivery is at-least-once; a provider timeout can still cause a duplicate notification, so the browser notification uses a stable tag.

## Verify before claiming it works

- Deploy the app to HTTPS; browser push is unavailable on an ordinary LAN HTTP origin.
- Use a fictional record and an actual phone. Save an opted-in reminder, allow notifications, close the page, and verify one generic notification arrives at the selected local time.
- Verify opt-out stops future deliveries, revoking the patient link cancels queued jobs and removes the subscription, a failed endpoint is retried then marked failed, and the clinic can inspect delivery status.
- Check browser permission denial, expired endpoints, daylight-saving time changes, and duplicate schedule invocation.
- Keep reminder language as a review prompt; it must not repeat unverified OCR content or give clinical advice.

Until those checks pass, use the app's explicit browser-only message. Current staging has no VAPID keys, no deployed worker, and no phone-based delivery evidence.
