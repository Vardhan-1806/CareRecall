-- Additional production foundations for reviewed Teach-Back responses,
-- reminder delivery tracking, and private source-document storage.
-- Apply only after reviewing the core migration in a disposable Supabase project.

alter table public.instruction_versions
  add column patient_display_name text not null default '';
alter table public.source_documents
  add column filename text not null default '',
  add column ocr_confidence numeric check (ocr_confidence is null or ocr_confidence between 0 and 1),
  add column extraction_draft jsonb;
alter table public.caregiver_grants
  add column token_hash text unique check (token_hash is null or token_hash ~ '^[a-f0-9]{64}$');
alter table public.reminder_preferences
  alter column patient_opt_in_at drop not null;
create unique index reminder_patient_version_unique_idx
  on public.reminder_preferences(patient_id, instruction_version_id);

create table public.teachback_responses (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  instruction_id uuid not null references public.instructions(id) on delete cascade,
  share_id uuid references public.patient_shares(id) on delete set null,
  response_text text not null check (length(response_text) between 1 and 2000),
  input_method text not null default 'typed' check (input_method in ('typed','voice')),
  status text not null default 'open' check (status in ('open','reviewed','closed')),
  clinician_response text check (clinician_response is null or length(clinician_response) <= 2000),
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade,
  foreign key (instruction_id, clinic_id) references public.instructions(id, clinic_id) on delete cascade,
  foreign key (share_id, clinic_id) references public.patient_shares(id, clinic_id) on delete set null (share_id)
);

create index teachback_clinic_status_idx on public.teachback_responses(clinic_id, status, created_at desc);
alter table public.teachback_responses enable row level security;
create policy teachback_read on public.teachback_responses
  for select to authenticated using (public.is_clinic_member(clinic_id));
create policy teachback_create on public.teachback_responses
  for insert to authenticated with check (public.has_clinic_role(clinic_id, array['owner','clinician','staff']::public.clinic_role[]));
create policy teachback_review on public.teachback_responses
  for update to authenticated
  using (public.has_clinic_role(clinic_id, array['owner','clinician','staff']::public.clinic_role[]))
  with check (public.has_clinic_role(clinic_id, array['owner','clinician','staff']::public.clinic_role[]));

create table public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  reminder_preference_id uuid not null references public.reminder_preferences(id) on delete cascade,
  delivery_key text not null unique,
  channel text not null check (channel in ('web_push','email','sms')),
  scheduled_at timestamptz not null,
  status text not null default 'queued' check (status in ('queued','sending','sent','retry','failed','cancelled')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  next_attempt_at timestamptz,
  sent_at timestamptz,
  provider_reference text,
  failure_code text check (failure_code is null or length(failure_code) <= 80),
  created_at timestamptz not null default now()
);

create index notification_due_idx on public.notification_deliveries(status, next_attempt_at, scheduled_at)
  where status in ('queued','retry');
create index notification_clinic_recent_idx on public.notification_deliveries(clinic_id, created_at desc);
alter table public.notification_deliveries enable row level security;
create policy notification_read on public.notification_deliveries
  for select to authenticated using (public.is_clinic_member(clinic_id));
-- Queue writes are reserved for trusted server/worker credentials. No direct
-- browser insert/update/delete policy is created.

-- Explicit grants keep API access limited to signed-in users; row policies
-- above remain the tenant and role boundary.
revoke all on public.clinics, public.clinic_memberships, public.patients,
  public.instructions, public.instruction_versions, public.instruction_approvals,
  public.source_documents, public.patient_shares, public.caregiver_grants,
  public.reminder_preferences, public.clarification_requests, public.audit_events
  from anon, authenticated;
grant select, insert, update, delete on public.clinics, public.clinic_memberships,
  public.patients, public.instructions, public.instruction_versions,
  public.instruction_approvals, public.source_documents, public.patient_shares,
  public.caregiver_grants, public.reminder_preferences,
  public.clarification_requests, public.audit_events to authenticated;
revoke all on public.teachback_responses, public.notification_deliveries from anon, authenticated;
grant select, insert, update on public.teachback_responses to authenticated;
grant select on public.notification_deliveries to authenticated;

drop policy audit_clinic_insert on public.audit_events;
create policy audit_clinic_insert on public.audit_events
  for insert to authenticated
  with check (public.is_clinic_member(clinic_id) and actor_id = (select auth.uid()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('care-recall-private', 'care-recall-private', false, 10485760, array['application/pdf','image/png','image/jpeg'])
on conflict (id) do update set
  name = excluded.name,
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create function public.can_access_care_recall_object(object_name text, allowed_roles public.clinic_role[])
returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  folders text[];
  target_clinic uuid;
  target_patient uuid;
begin
  folders := storage.foldername(object_name);
  if coalesce(array_length(folders, 1), 0) < 2
    or folders[1] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or folders[2] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    return false;
  end if;
  target_clinic := folders[1]::uuid;
  target_patient := folders[2]::uuid;
  return public.is_clinic_member(target_clinic)
    and public.has_clinic_role(target_clinic, allowed_roles)
    and exists (select 1 from public.patients p where p.id = target_patient and p.clinic_id = target_clinic);
end;
$$;
revoke all on function public.can_access_care_recall_object(text, public.clinic_role[]) from public;
grant execute on function public.can_access_care_recall_object(text, public.clinic_role[]) to authenticated;

create policy care_recall_documents_read on storage.objects
  for select to authenticated
  using (bucket_id = 'care-recall-private' and public.can_access_care_recall_object(name, array['owner','clinician','staff']::public.clinic_role[]));
create policy care_recall_documents_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'care-recall-private' and public.can_access_care_recall_object(name, array['owner','clinician','staff']::public.clinic_role[]));
create policy care_recall_documents_update on storage.objects
  for update to authenticated
  using (bucket_id = 'care-recall-private' and public.can_access_care_recall_object(name, array['owner','clinician']::public.clinic_role[]))
  with check (bucket_id = 'care-recall-private' and public.can_access_care_recall_object(name, array['owner','clinician']::public.clinic_role[]));
create policy care_recall_documents_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'care-recall-private' and public.can_access_care_recall_object(name, array['owner','clinician']::public.clinic_role[])
    or bucket_id = 'care-recall-private' and owner_id = (select auth.uid()::text)
      and public.can_access_care_recall_object(name, array['owner','clinician','staff']::public.clinic_role[]));

-- Transactional clinic record operations. Each RPC checks the caller's
-- membership and writes through the caller's RLS-protected session.
create function public.create_care_recall_instruction(
  p_clinic_id uuid, p_patient_name text, p_language text, p_exact_wording text
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_patient_id uuid;
  v_instruction_id uuid;
begin
  if not public.has_clinic_role(p_clinic_id, array['owner','clinician','staff']::public.clinic_role[])
    or length(trim(p_patient_name)) not between 1 and 120
    or length(trim(p_exact_wording)) not between 1 and 4000
    or p_language not in ('en-IN','hi-IN','te-IN') then
    raise exception 'Invalid clinic instruction or access denied' using errcode = '42501';
  end if;
  insert into public.patients (clinic_id, display_name, preferred_language, created_by)
    values (p_clinic_id, trim(p_patient_name), p_language, (select auth.uid()))
    returning id into v_patient_id;
  insert into public.instructions (clinic_id, patient_id, status, current_version, created_by)
    values (p_clinic_id, v_patient_id, 'needs_review', 1, (select auth.uid()))
    returning id into v_instruction_id;
  insert into public.instruction_versions (instruction_id, clinic_id, version, patient_display_name, exact_wording, language, created_by)
    values (v_instruction_id, p_clinic_id, 1, trim(p_patient_name), trim(p_exact_wording), p_language, (select auth.uid()));
  return v_instruction_id;
end;
$$;

create function public.revise_care_recall_instruction(
  p_instruction_id uuid, p_patient_name text, p_language text, p_exact_wording text
) returns integer
language plpgsql security invoker set search_path = '' as $$
declare
  v_instruction public.instructions%rowtype;
  v_next_version integer;
begin
  select * into v_instruction from public.instructions where id = p_instruction_id for update;
  if not found or not public.has_clinic_role(v_instruction.clinic_id, array['owner','clinician']::public.clinic_role[])
    or length(trim(p_patient_name)) not between 1 and 120
    or length(trim(p_exact_wording)) not between 1 and 4000
    or p_language not in ('en-IN','hi-IN','te-IN') then
    raise exception 'Invalid revision or access denied' using errcode = '42501';
  end if;
  v_next_version := v_instruction.current_version + 1;
  update public.patients set display_name = trim(p_patient_name), preferred_language = p_language
    where id = v_instruction.patient_id and clinic_id = v_instruction.clinic_id;
  insert into public.instruction_versions (instruction_id, clinic_id, version, patient_display_name, exact_wording, language, created_by)
    values (p_instruction_id, v_instruction.clinic_id, v_next_version, trim(p_patient_name), trim(p_exact_wording), p_language, (select auth.uid()));
  update public.instructions set current_version = v_next_version, status = 'needs_review', updated_at = now()
    where id = p_instruction_id and clinic_id = v_instruction.clinic_id;
  update public.patient_shares set revoked_at = coalesce(revoked_at, now())
    where instruction_id = p_instruction_id and clinic_id = v_instruction.clinic_id;
  update public.caregiver_grants set revoked_at = coalesce(revoked_at, now())
    where share_id in (select id from public.patient_shares where instruction_id = p_instruction_id and clinic_id = v_instruction.clinic_id);
  update public.reminder_preferences set paused_at = coalesce(paused_at, now())
    where clinic_id = v_instruction.clinic_id and instruction_version_id in
      (select id from public.instruction_versions where instruction_id = p_instruction_id and clinic_id = v_instruction.clinic_id);
  return v_next_version;
end;
$$;

create function public.approve_care_recall_instruction(p_instruction_id uuid)
returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_clinic_id uuid;
  v_version_id uuid;
  v_wording text;
begin
  select i.clinic_id, v.id, v.exact_wording into v_clinic_id, v_version_id, v_wording
    from public.instructions i join public.instruction_versions v
      on v.instruction_id = i.id and v.clinic_id = i.clinic_id and v.version = i.current_version
    where i.id = p_instruction_id for update of i;
  if not found or not public.has_clinic_role(v_clinic_id, array['owner','clinician']::public.clinic_role[]) then
    raise exception 'Instruction not found or approval access denied' using errcode = '42501';
  end if;
  insert into public.instruction_approvals (instruction_id, version_id, clinic_id, clinician_id, wording_sha256)
    values (p_instruction_id, v_version_id, v_clinic_id, (select auth.uid()),
      encode(extensions.digest(convert_to(v_wording, 'UTF8'), 'sha256'), 'hex'))
    on conflict (version_id) do nothing;
  update public.instructions set status = 'approved', updated_at = now()
    where id = p_instruction_id and clinic_id = v_clinic_id;
  return v_version_id;
end;
$$;

create function public.create_care_recall_patient_share(p_instruction_id uuid, p_valid_days integer default 30)
returns table(token text, expires_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
declare
  v_clinic_id uuid;
  v_version_id uuid;
  v_token text;
  v_expires_at timestamptz;
begin
  select i.clinic_id, v.id into v_clinic_id, v_version_id
    from public.instructions i join public.instruction_versions v
      on v.instruction_id = i.id and v.clinic_id = i.clinic_id and v.version = i.current_version
    where i.id = p_instruction_id and i.status = 'approved'
      and exists (select 1 from public.instruction_approvals a where a.instruction_id = i.id and a.version_id = v.id)
    for update of i;
  if not found or not public.has_clinic_role(v_clinic_id, array['owner','clinician']::public.clinic_role[])
    or p_valid_days not between 1 and 30 then
    raise exception 'Only an approved current instruction can be shared' using errcode = '42501';
  end if;
  update public.patient_shares set revoked_at = coalesce(revoked_at, now())
    where instruction_id = p_instruction_id and clinic_id = v_clinic_id;
  v_token := translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
  v_expires_at := now() + make_interval(days => p_valid_days);
  insert into public.patient_shares (clinic_id, instruction_id, version_id, token_hash, expires_at, created_by)
    values (v_clinic_id, p_instruction_id, v_version_id,
      encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex'), v_expires_at, (select auth.uid()));
  return query select v_token, v_expires_at;
end;
$$;

create function public.revoke_care_recall_patient_shares(p_instruction_id uuid)
returns integer
language plpgsql security invoker set search_path = '' as $$
declare
  v_clinic_id uuid;
  v_count integer;
begin
  select clinic_id into v_clinic_id from public.instructions where id = p_instruction_id;
  if not found or not public.has_clinic_role(v_clinic_id, array['owner','clinician']::public.clinic_role[]) then
    raise exception 'Instruction not found or share revocation access denied' using errcode = '42501';
  end if;
  update public.patient_shares set revoked_at = coalesce(revoked_at, now())
    where instruction_id = p_instruction_id and clinic_id = v_clinic_id and revoked_at is null;
  get diagnostics v_count = row_count;
  update public.caregiver_grants set revoked_at = coalesce(revoked_at, now())
    where share_id in (select id from public.patient_shares where instruction_id = p_instruction_id and clinic_id = v_clinic_id);
  update public.reminder_preferences set paused_at = coalesce(paused_at, now())
    where clinic_id = v_clinic_id and instruction_version_id in
      (select id from public.instruction_versions where instruction_id = p_instruction_id and clinic_id = v_clinic_id);
  return v_count;
end;
$$;

-- A patient bearer link can read only the currently approved wording bound
-- to the same, active, unexpired share. Anonymous roles cannot query tables.
create function public.get_care_recall_patient_instruction(p_token text)
returns table(name text, language text, wording text, approved_at timestamptz, share_id uuid)
language sql stable security definer set search_path = '' as $$
  select v.patient_display_name, v.language, v.exact_wording, a.approved_at, s.id
  from public.patient_shares s
  join public.instructions i on i.id = s.instruction_id and i.clinic_id = s.clinic_id
  join public.instruction_versions v on v.id = s.version_id and v.instruction_id = i.id and v.clinic_id = s.clinic_id
  join public.instruction_approvals a on a.version_id = v.id and a.instruction_id = i.id and a.clinic_id = s.clinic_id
  where s.token_hash = encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex')
    and s.revoked_at is null and s.expires_at > now()
    and i.status = 'approved' and i.current_version = v.version;
$$;

create function public.create_care_recall_clarification(p_token text, p_question text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_share public.patient_shares%rowtype;
  v_patient_id uuid;
  v_id uuid;
begin
  select s.* into v_share from public.patient_shares s join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
    join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
    where s.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
      and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version;
  if not found or coalesce(length(trim(p_question)), 0) not between 3 and 2000 then
    raise exception 'Patient share is unavailable or question is invalid' using errcode = '42501';
  end if;
  select patient_id into v_patient_id from public.instructions where id=v_share.instruction_id and clinic_id=v_share.clinic_id;
  insert into public.clarification_requests (clinic_id, patient_id, instruction_id, share_id, question)
    values (v_share.clinic_id, v_patient_id, v_share.instruction_id, v_share.id, trim(p_question)) returning id into v_id;
  return v_id;
end;
$$;

create function public.get_care_recall_clarifications(p_token text)
returns table(id uuid, question text, status public.clarification_status, clinician_response text, created_at timestamptz, answered_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select c.id, c.question, c.status, c.clinician_response, c.created_at, c.answered_at
  from public.clarification_requests c
  join public.patient_shares s on s.id=c.share_id and s.clinic_id=c.clinic_id
  join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
  join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
  where s.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
    and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version
  order by c.created_at desc;
$$;

create function public.create_care_recall_teachback(p_token text, p_response text, p_input_method text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_share public.patient_shares%rowtype;
  v_patient_id uuid;
  v_id uuid;
begin
  select s.* into v_share from public.patient_shares s
    join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
    join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
    where s.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
      and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version;
  if not found or coalesce(length(trim(p_response)), 0) not between 1 and 2000 or coalesce(p_input_method, '') not in ('typed','voice') then
    raise exception 'Patient share is unavailable or response is invalid' using errcode = '42501';
  end if;
  select patient_id into v_patient_id from public.instructions where id=v_share.instruction_id and clinic_id=v_share.clinic_id;
  insert into public.teachback_responses (clinic_id, patient_id, instruction_id, share_id, response_text, input_method)
    values (v_share.clinic_id, v_patient_id, v_share.instruction_id, v_share.id, trim(p_response), p_input_method) returning id into v_id;
  return v_id;
end;
$$;

create function public.get_care_recall_teachbacks(p_token text)
returns table(id uuid, response_text text, status text, clinician_response text, created_at timestamptz, reviewed_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select t.id, t.response_text, t.status, t.clinician_response, t.created_at, t.reviewed_at
  from public.teachback_responses t
  join public.patient_shares s on s.id=t.share_id and s.clinic_id=t.clinic_id
  join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
  join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
  where s.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
    and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version
  order by t.created_at desc;
$$;

create function public.get_care_recall_reminder(p_token text)
returns table(enabled boolean, reminder_time text)
language sql stable security definer set search_path = '' as $$
  select coalesce(r.patient_opt_in_at is not null and r.paused_at is null and r.revoked_at is null, false), coalesce(r.schedule->>'time','09:00')
  from public.patient_shares s
  join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
  join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
  left join public.reminder_preferences r on r.patient_id=i.patient_id and r.instruction_version_id=v.id and r.clinic_id=s.clinic_id
  where s.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
    and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version;
$$;

create function public.set_care_recall_reminder(p_token text, p_enabled boolean, p_time text, p_timezone text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_share public.patient_shares%rowtype;
  v_patient_id uuid;
  v_schedule jsonb;
  v_opt_in timestamptz;
  v_paused timestamptz;
begin
  select s.* into v_share from public.patient_shares s join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
    join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
    where s.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
      and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version;
  if not found or coalesce(p_time, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or coalesce(length(p_timezone), 0) not between 1 and 80 then
    raise exception 'Patient share is unavailable or reminder time is invalid' using errcode = '42501';
  end if;
  select i.patient_id into v_patient_id from public.instructions i where i.id=v_share.instruction_id and i.clinic_id=v_share.clinic_id;
  v_schedule := jsonb_build_object('time',p_time,'timezone',p_timezone);
  insert into public.reminder_preferences (clinic_id, patient_id, instruction_version_id, schedule, patient_opt_in_at, paused_at)
    values (v_share.clinic_id, v_patient_id, v_share.version_id, v_schedule, case when p_enabled then now() else null end, case when p_enabled then null else now() end)
  on conflict (patient_id, instruction_version_id) do update set schedule=excluded.schedule,
    patient_opt_in_at=case when p_enabled then now() else public.reminder_preferences.patient_opt_in_at end,
    paused_at=case when p_enabled then null else now() end, revoked_at=null;
  return jsonb_build_object('enabled',p_enabled,'time',p_time,'delivery','browser-only');
end;
$$;

create function public.create_care_recall_caregiver_grant(p_token text, p_label text, p_consent boolean)
returns table(id uuid, label text, token text, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_share public.patient_shares%rowtype;
  v_patient_id uuid;
  v_token text;
begin
  select s.* into v_share from public.patient_shares s join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
    join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
    where s.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
      and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version;
  if not found or p_consent is distinct from true or coalesce(length(trim(p_label)), 0) not between 2 and 120 then
    raise exception 'Patient share is unavailable or caregiver consent is required' using errcode = '42501';
  end if;
  select patient_id into v_patient_id from public.instructions where id=v_share.instruction_id and clinic_id=v_share.clinic_id;
  v_token := translate(encode(extensions.gen_random_bytes(32),'base64'),'+/=','-_');
  return query insert into public.caregiver_grants (clinic_id, patient_id, caregiver_label, share_id, read_only, consented_at, expires_at, token_hash)
    values (v_share.clinic_id, v_patient_id, trim(p_label), v_share.id, true, now(), now()+interval '7 days',
      encode(extensions.digest(convert_to(v_token,'UTF8'),'sha256'),'hex'))
    returning caregiver_grants.id, caregiver_grants.caregiver_label, v_token, caregiver_grants.expires_at;
end;
$$;

create function public.get_care_recall_caregivers(p_token text)
returns table(id uuid, label text, expires_at timestamptz, revoked_at timestamptz, read_only boolean, active boolean)
language sql stable security definer set search_path = '' as $$
  select g.id, g.caregiver_label, g.expires_at, g.revoked_at, g.read_only,
    g.revoked_at is null and g.expires_at>now() and s.revoked_at is null and s.expires_at>now()
  from public.patient_shares s join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
  join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
  join public.caregiver_grants g on g.share_id=s.id and g.clinic_id=s.clinic_id
  where s.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
    and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version
  order by g.created_at desc;
$$;

create function public.revoke_care_recall_caregiver_grant(p_token text, p_grant_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_share_id uuid;
begin
  select s.id into v_share_id from public.patient_shares s join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
    join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
    where s.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
      and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version;
  if not found then return false; end if;
  update public.caregiver_grants set revoked_at=coalesce(revoked_at,now()) where id=p_grant_id and share_id=v_share_id;
  return found;
end;
$$;

create function public.get_care_recall_caregiver_instruction(p_token text)
returns table(name text, language text, wording text, approved_at timestamptz, label text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select v.patient_display_name, v.language, v.exact_wording, a.approved_at, g.caregiver_label, g.expires_at
  from public.caregiver_grants g join public.patient_shares s on s.id=g.share_id and s.clinic_id=g.clinic_id
  join public.instructions i on i.id=s.instruction_id and i.clinic_id=s.clinic_id
  join public.instruction_versions v on v.id=s.version_id and v.instruction_id=i.id
  join public.instruction_approvals a on a.version_id=v.id and a.instruction_id=i.id and a.clinic_id=s.clinic_id
  where g.token_hash=encode(extensions.digest(convert_to(p_token,'UTF8'),'sha256'),'hex')
    and g.revoked_at is null and g.expires_at>now() and g.read_only
    and s.revoked_at is null and s.expires_at>now() and i.status='approved' and i.current_version=v.version;
$$;

revoke all on function public.create_care_recall_instruction(uuid,text,text,text) from public;
revoke all on function public.revise_care_recall_instruction(uuid,text,text,text) from public;
revoke all on function public.approve_care_recall_instruction(uuid) from public;
revoke all on function public.create_care_recall_patient_share(uuid,integer) from public;
revoke all on function public.revoke_care_recall_patient_shares(uuid) from public;
revoke all on function public.get_care_recall_patient_instruction(text) from public;
grant execute on function public.create_care_recall_instruction(uuid,text,text,text) to authenticated;
grant execute on function public.revise_care_recall_instruction(uuid,text,text,text) to authenticated;
grant execute on function public.approve_care_recall_instruction(uuid) to authenticated;
grant execute on function public.create_care_recall_patient_share(uuid,integer) to authenticated;
grant execute on function public.revoke_care_recall_patient_shares(uuid) to authenticated;
grant execute on function public.get_care_recall_patient_instruction(text) to anon, authenticated;
revoke all on function public.create_care_recall_clarification(text,text) from public;
revoke all on function public.get_care_recall_clarifications(text) from public;
revoke all on function public.create_care_recall_teachback(text,text,text) from public;
revoke all on function public.get_care_recall_teachbacks(text) from public;
revoke all on function public.get_care_recall_reminder(text) from public;
revoke all on function public.set_care_recall_reminder(text,boolean,text,text) from public;
revoke all on function public.create_care_recall_caregiver_grant(text,text,boolean) from public;
revoke all on function public.get_care_recall_caregivers(text) from public;
revoke all on function public.revoke_care_recall_caregiver_grant(text,uuid) from public;
revoke all on function public.get_care_recall_caregiver_instruction(text) from public;
grant execute on function public.create_care_recall_clarification(text,text) to anon, authenticated;
grant execute on function public.get_care_recall_clarifications(text) to anon, authenticated;
grant execute on function public.create_care_recall_teachback(text,text,text) to anon, authenticated;
grant execute on function public.get_care_recall_teachbacks(text) to anon, authenticated;
grant execute on function public.get_care_recall_reminder(text) to anon, authenticated;
grant execute on function public.set_care_recall_reminder(text,boolean,text,text) to anon, authenticated;
grant execute on function public.create_care_recall_caregiver_grant(text,text,boolean) to anon, authenticated;
grant execute on function public.get_care_recall_caregivers(text) to anon, authenticated;
grant execute on function public.revoke_care_recall_caregiver_grant(text,uuid) to anon, authenticated;
grant execute on function public.get_care_recall_caregiver_instruction(text) to anon, authenticated;
