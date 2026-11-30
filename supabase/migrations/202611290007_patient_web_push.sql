-- Patient-consented Web Push subscriptions and safe reminder queue helpers.
-- Apply after 001–006. Delivery remains disabled until the Edge Function is
-- deployed with VAPID secrets and a scheduled invocation is configured.

create table public.patient_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  instruction_version_id uuid not null references public.instruction_versions(id) on delete cascade,
  endpoint text not null check (endpoint like 'https://%'),
  p256dh text not null check (length(p256dh) between 20 and 200),
  auth_key text not null check (length(auth_key) between 10 and 100),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique(patient_id, instruction_version_id, endpoint),
  foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade,
  foreign key (instruction_version_id, clinic_id) references public.instruction_versions(id, clinic_id) on delete cascade
);
alter table public.patient_push_subscriptions enable row level security;
revoke all on public.patient_push_subscriptions from anon, authenticated;
alter table public.notification_deliveries add column processing_started_at timestamptz;

create or replace function public.set_care_recall_push_subscription(
  p_token text, p_subscription jsonb, p_enabled boolean
) returns boolean
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_share public.patient_shares%rowtype;
  v_patient_id uuid;
  v_version_id uuid;
  v_clinic_id uuid;
  v_endpoint text;
  v_p256dh text;
  v_auth text;
begin
  select s.* into v_share
  from public.patient_shares s
  where s.token_hash = encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'), 'hex')
    and s.revoked_at is null and s.expires_at > now();
  if not found then return false; end if;
  select i.patient_id, v.id, i.clinic_id into v_patient_id, v_version_id, v_clinic_id
  from public.instructions i
  join public.instruction_versions v on v.instruction_id=i.id and v.version=i.current_version
  join public.instruction_approvals a on a.version_id=v.id and a.instruction_id=i.id
  where i.id=v_share.instruction_id and i.clinic_id=v_share.clinic_id and v.id=v_share.version_id
    and i.status='approved';
  if not found then return false; end if;

  if not coalesce(p_enabled, false) then
    delete from public.patient_push_subscriptions
    where patient_id=v_patient_id and instruction_version_id=v_version_id;
    return true;
  end if;
  if jsonb_typeof(p_subscription) <> 'object' then return false; end if;
  v_endpoint := p_subscription->>'endpoint';
  v_p256dh := p_subscription#>>'{keys,p256dh}';
  v_auth := p_subscription#>>'{keys,auth}';
  if v_endpoint is null or v_endpoint !~ '^https://[^[:space:]]{10,2000}$'
     or v_p256dh is null or length(v_p256dh) not between 20 and 200
     or v_auth is null or length(v_auth) not between 10 and 100 then return false; end if;
  insert into public.patient_push_subscriptions(clinic_id,patient_id,instruction_version_id,endpoint,p256dh,auth_key)
  values(v_clinic_id,v_patient_id,v_version_id,v_endpoint,v_p256dh,v_auth)
  on conflict(patient_id,instruction_version_id,endpoint)
  do update set p256dh=excluded.p256dh, auth_key=excluded.auth_key, last_seen_at=now();
  return true;
end;
$$;

revoke all on function public.set_care_recall_push_subscription(text,jsonb,boolean) from public;
grant execute on function public.set_care_recall_push_subscription(text,jsonb,boolean) to anon, authenticated;

-- Revoke browser subscriptions and queued jobs whenever a patient share is revoked.
create or replace function public.cleanup_revoked_patient_push() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.revoked_at is not null and old.revoked_at is null then
    delete from public.patient_push_subscriptions p
    where p.patient_id=(select patient_id from public.instructions where id=new.instruction_id)
      and p.instruction_version_id=new.version_id;
    update public.notification_deliveries
      set status='cancelled', next_attempt_at=null, failure_code='share_revoked'
      where reminder_preference_id in (
        select id from public.reminder_preferences
        where patient_id=(select patient_id from public.instructions where id=new.instruction_id)
          and instruction_version_id=new.version_id
      ) and status in ('queued','retry');
  end if;
  return new;
end;
$$;
drop trigger if exists patient_share_push_revoke on public.patient_shares;
create trigger patient_share_push_revoke after update of revoked_at on public.patient_shares
for each row execute function public.cleanup_revoked_patient_push();

create or replace function public.enqueue_due_patient_reminders(p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count integer;
begin
  insert into public.notification_deliveries(clinic_id,reminder_preference_id,delivery_key,channel,scheduled_at,status,next_attempt_at)
  select r.clinic_id, r.id,
    'web_push:'||r.id::text||':'||(p_now at time zone coalesce(r.schedule->>'timezone','UTC'))::date::text,
    'web_push',
    ((p_now at time zone coalesce(r.schedule->>'timezone','UTC'))::date + (r.schedule->>'time')::time) at time zone coalesce(r.schedule->>'timezone','UTC'),
    'queued', p_now
  from public.reminder_preferences r
  join public.instructions i on i.patient_id=r.patient_id and i.clinic_id=r.clinic_id and i.status='approved'
  join public.instruction_versions v on v.instruction_id=i.id and v.id=r.instruction_version_id and v.version=i.current_version
  join public.instruction_approvals a on a.instruction_id=i.id and a.version_id=v.id
  join public.patient_shares s on s.instruction_id=i.id and s.version_id=v.id and s.clinic_id=i.clinic_id
    and s.revoked_at is null and s.expires_at>p_now
  join pg_timezone_names tz on tz.name=coalesce(r.schedule->>'timezone','UTC')
  where r.patient_opt_in_at is not null and r.paused_at is null and r.revoked_at is null
    and exists (select 1 from public.patient_push_subscriptions p where p.patient_id=r.patient_id and p.instruction_version_id=v.id)
    and coalesce(r.schedule->>'time','') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    and date_trunc('minute', p_now at time zone tz.name)::time = (r.schedule->>'time')::time
  on conflict(delivery_key) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.enqueue_due_patient_reminders(timestamptz) from public, anon, authenticated;

