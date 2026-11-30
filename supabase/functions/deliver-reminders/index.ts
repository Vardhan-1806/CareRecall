import webPush from 'web-push';

const json = (status: number, value: unknown) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

function constantTimeEqual(a: string, b: string) {
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) difference |= (a.charCodeAt(i % Math.max(a.length, 1)) || 0) ^ (b.charCodeAt(i % Math.max(b.length, 1)) || 0);
  return difference === 0;
}

async function rest(path: string, method = 'GET', body?: unknown) {
  const base = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!base || !key) throw new Error('worker_database_config');
  const response = await fetch(`${base}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: key,
      authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      Prefer: 'return=representation',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`database_${response.status}`);
  return response.status === 204 ? [] : await response.json();
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const expected = Deno.env.get('REMINDER_WORKER_SECRET') || '';
  const supplied = request.headers.get('x-worker-secret') || '';
  if (!expected || !constantTimeEqual(expected, supplied)) return json(401, { error: 'unauthorized' });

  const publicKey = Deno.env.get('WEB_PUSH_VAPID_PUBLIC_KEY') || '';
  const privateKey = Deno.env.get('WEB_PUSH_VAPID_PRIVATE_KEY') || '';
  const subject = Deno.env.get('WEB_PUSH_VAPID_SUBJECT') || '';
  if (!publicKey || !privateKey || !subject) return json(503, { error: 'push_provider_not_configured' });

  try {
    webPush.setVapidDetails(subject, publicKey, privateKey);
    const stale = await rest(`notification_deliveries?select=id,attempt_count&status=eq.sending&processing_started_at=lt.${encodeURIComponent(new Date(Date.now() - 10 * 60_000).toISOString())}`);
    for (const delivery of stale) {
      const terminal = Number(delivery.attempt_count || 0) >= 5;
      await rest(`notification_deliveries?id=eq.${encodeURIComponent(delivery.id)}&status=eq.sending`, 'PATCH', terminal
        ? { status: 'failed', next_attempt_at: null, processing_started_at: null, failure_code: 'worker_timeout' }
        : { status: 'retry', next_attempt_at: new Date().toISOString(), processing_started_at: null, failure_code: 'worker_timeout' });
    }
    await rest('rpc/enqueue_due_patient_reminders', 'POST', {});
    const due = await rest('notification_deliveries?select=id,clinic_id,reminder_preference_id,attempt_count,reminder_preferences!inner(patient_id,instruction_version_id)&or=(status.eq.queued,status.eq.retry)&next_attempt_at=lte.now&scheduled_at=lte.now&order=scheduled_at.asc&limit=50');
    let sent = 0;
    let retried = 0;
    let failed = 0;

    for (const delivery of due) {
      const claimed = await rest(`notification_deliveries?id=eq.${encodeURIComponent(delivery.id)}&or=(status.eq.queued,status.eq.retry)`, 'PATCH', {
        status: 'sending', attempt_count: Number(delivery.attempt_count || 0) + 1, next_attempt_at: null, processing_started_at: new Date().toISOString(),
      });
      if (!claimed.length) continue;
      const preference = Array.isArray(delivery.reminder_preferences) ? delivery.reminder_preferences[0] : delivery.reminder_preferences;
      const subscriptions = await rest(`patient_push_subscriptions?select=id,endpoint,p256dh,auth_key&patient_id=eq.${encodeURIComponent(preference.patient_id)}&instruction_version_id=eq.${encodeURIComponent(preference.instruction_version_id)}`);
      let delivered = 0;
      let hadFailure = false;
      for (const subscription of subscriptions) {
        try {
          const hostname = new URL(subscription.endpoint).hostname.toLowerCase();
          const allowedPushHost = hostname === 'fcm.googleapis.com'
            || hostname === 'push.services.mozilla.com'
            || hostname.endsWith('.push.services.mozilla.com')
            || hostname === 'updates.push.services.mozilla.com'
            || hostname === 'web.push.apple.com'
            || hostname === 'notify.windows.com'
            || hostname.endsWith('.notify.windows.com');
          if (!allowedPushHost) throw Object.assign(new Error('unsupported_push_host'), { statusCode: 400 });
          await webPush.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth_key } }, JSON.stringify({
            title: 'CareRecall reminder',
            body: 'Open CareRecall to review your saved instructions.',
            tag: `care-recall-${delivery.id}`,
          }), { TTL: 3600, urgency: 'normal' });
          delivered += 1;
        } catch (error) {
          const statusCode = Number((error as { statusCode?: number }).statusCode || 0);
          if (statusCode === 400 || statusCode === 404 || statusCode === 410) {
            await rest(`patient_push_subscriptions?id=eq.${encodeURIComponent(subscription.id)}`, 'DELETE');
          } else hadFailure = true;
        }
      }

      if (delivered > 0 && !hadFailure) {
        await rest(`notification_deliveries?id=eq.${encodeURIComponent(delivery.id)}`, 'PATCH', { status: 'sent', sent_at: new Date().toISOString(), failure_code: null, processing_started_at: null });
        sent += 1;
      } else {
        const attempt = Number(delivery.attempt_count || 0) + 1;
        const terminal = attempt >= 5 || subscriptions.length === 0;
        const backoffMinutes = [1, 5, 15, 60][Math.min(attempt - 1, 3)];
        await rest(`notification_deliveries?id=eq.${encodeURIComponent(delivery.id)}`, 'PATCH', terminal
          ? { status: 'failed', next_attempt_at: null, failure_code: subscriptions.length === 0 ? 'no_subscription' : 'attempt_limit', processing_started_at: null }
          : { status: 'retry', next_attempt_at: new Date(Date.now() + backoffMinutes * 60_000).toISOString(), failure_code: 'provider_error', processing_started_at: null });
        if (terminal) failed += 1; else retried += 1;
      }
    }
    return json(200, { processed: due.length, sent, retried, failed });
  } catch {
    return json(500, { error: 'reminder_worker_failed' });
  }
});
