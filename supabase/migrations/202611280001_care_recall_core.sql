-- CareRecall 2.0 core schema. Apply to a fresh Supabase project only after
-- reviewing the policies and configuring the clinic membership bootstrap.
create extension if not exists pgcrypto with schema extensions;

create type public.clinic_role as enum ('owner', 'clinician', 'staff');
create type public.instruction_status as enum ('draft', 'needs_review', 'approved', 'revoked');
create type public.clarification_status as enum ('open', 'in_progress', 'answered', 'closed');

create table public.clinics (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  created_at timestamptz not null default now()
);

create table public.clinic_memberships (
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.clinic_role not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (clinic_id, user_id)
);

create table public.patients (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  display_name text not null check (length(display_name) between 1 and 120),
  preferred_language text not null default 'en-IN',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (id, clinic_id)
);

create table public.instructions (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  status public.instruction_status not null default 'draft',
  current_version integer not null default 1 check (current_version > 0),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, clinic_id),
  foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade
);

create table public.instruction_versions (
  id uuid primary key default gen_random_uuid(),
  instruction_id uuid not null,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  version integer not null check (version > 0),
  exact_wording text not null check (length(exact_wording) between 1 and 4000),
  language text not null,
  source_document_id uuid,
  extraction_draft jsonb,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (instruction_id, version),
  unique (id, clinic_id),
  foreign key (instruction_id, clinic_id) references public.instructions(id, clinic_id) on delete cascade
);

create table public.instruction_approvals (
  id uuid primary key default gen_random_uuid(),
  instruction_id uuid not null references public.instructions(id) on delete cascade,
  version_id uuid not null references public.instruction_versions(id) on delete cascade,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  clinician_id uuid not null references auth.users(id),
  approved_at timestamptz not null default now(),
  wording_sha256 text not null check (wording_sha256 ~ '^[a-f0-9]{64}$'),
  unique (version_id),
  foreign key (instruction_id, clinic_id) references public.instructions(id, clinic_id) on delete cascade,
  foreign key (version_id, clinic_id) references public.instruction_versions(id, clinic_id) on delete cascade
);

create table public.source_documents (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  storage_path text not null unique,
  media_type text not null,
  byte_size bigint not null check (byte_size between 1 and 10485760),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  ocr_status text not null default 'pending' check (ocr_status in ('pending','complete','failed','unavailable')),
  ocr_text text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, clinic_id),
  foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade
);
alter table public.instruction_versions add constraint instruction_versions_source_document_fk
  foreign key (source_document_id, clinic_id) references public.source_documents(id, clinic_id) on delete restrict;

create table public.patient_shares (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  instruction_id uuid not null references public.instructions(id) on delete cascade,
  version_id uuid not null references public.instruction_versions(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  consented_at timestamptz,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (id, clinic_id),
  foreign key (instruction_id, clinic_id) references public.instructions(id, clinic_id) on delete cascade,
  foreign key (version_id, clinic_id) references public.instruction_versions(id, clinic_id) on delete cascade
);

create table public.caregiver_grants (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  caregiver_user_id uuid references auth.users(id),
  caregiver_label text not null check (length(caregiver_label) between 1 and 120),
  share_id uuid not null references public.patient_shares(id) on delete cascade,
  read_only boolean not null default true check (read_only),
  consented_at timestamptz not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade,
  foreign key (share_id, clinic_id) references public.patient_shares(id, clinic_id) on delete cascade
);

create table public.reminder_preferences (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  instruction_version_id uuid not null references public.instruction_versions(id) on delete cascade,
  schedule jsonb not null,
  patient_opt_in_at timestamptz not null,
  paused_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (jsonb_typeof(schedule) = 'object'),
  foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade,
  foreign key (instruction_version_id, clinic_id) references public.instruction_versions(id, clinic_id) on delete cascade
);

create table public.clarification_requests (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  instruction_id uuid not null references public.instructions(id) on delete cascade,
  share_id uuid references public.patient_shares(id) on delete set null,
  question text not null check (length(question) between 1 and 2000),
  status public.clarification_status not null default 'open',
  clinician_response text check (clinician_response is null or length(clinician_response) <= 2000),
  assigned_to uuid references auth.users(id),
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  foreign key (patient_id, clinic_id) references public.patients(id, clinic_id) on delete cascade,
  foreign key (instruction_id, clinic_id) references public.instructions(id, clinic_id) on delete cascade,
  foreign key (share_id, clinic_id) references public.patient_shares(id, clinic_id) on delete set null (share_id)
);

create table public.audit_events (
  id bigint generated always as identity primary key,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  actor_id uuid references auth.users(id),
  action text not null check (length(action) between 1 and 100),
  entity_type text not null check (length(entity_type) between 1 and 80),
  entity_id text not null check (length(entity_id) <= 120),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index patients_clinic_id_idx on public.patients(clinic_id);
create index instructions_clinic_status_idx on public.instructions(clinic_id, status);
create index clarifications_clinic_status_idx on public.clarification_requests(clinic_id, status, created_at desc);
create index audit_events_clinic_created_idx on public.audit_events(clinic_id, created_at desc);

create function public.is_clinic_member(target_clinic uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.clinic_memberships m
    where m.clinic_id = target_clinic and m.user_id = (select auth.uid()) and m.active
  );
$$;
create function public.has_clinic_role(target_clinic uuid, allowed_roles public.clinic_role[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.clinic_memberships m
    where m.clinic_id = target_clinic and m.user_id = (select auth.uid())
      and m.active and m.role = any(allowed_roles)
  );
$$;
revoke all on function public.is_clinic_member(uuid) from public;
revoke all on function public.has_clinic_role(uuid, public.clinic_role[]) from public;
grant execute on function public.is_clinic_member(uuid) to authenticated;
grant execute on function public.has_clinic_role(uuid, public.clinic_role[]) to authenticated;

alter table public.clinics enable row level security;
alter table public.clinic_memberships enable row level security;
alter table public.patients enable row level security;
alter table public.instructions enable row level security;
alter table public.instruction_versions enable row level security;
alter table public.instruction_approvals enable row level security;
alter table public.source_documents enable row level security;
alter table public.patient_shares enable row level security;
alter table public.caregiver_grants enable row level security;
alter table public.reminder_preferences enable row level security;
alter table public.clarification_requests enable row level security;
alter table public.audit_events enable row level security;

create policy clinic_members_read on public.clinics for select to authenticated using (public.is_clinic_member(id));
create policy membership_read on public.clinic_memberships for select to authenticated using (public.is_clinic_member(clinic_id));
create policy patients_read on public.patients for select to authenticated using (public.is_clinic_member(clinic_id));
create policy patients_insert on public.patients for insert to authenticated with check (public.has_clinic_role(clinic_id, array['owner','clinician','staff']::public.clinic_role[]));
create policy patients_update on public.patients for update to authenticated using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[])) with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy patients_delete on public.patients for delete to authenticated using (public.has_clinic_role(clinic_id, array['owner']::public.clinic_role[]));
create policy instructions_read on public.instructions for select to authenticated using (public.is_clinic_member(clinic_id));
create policy instructions_insert on public.instructions for insert to authenticated with check (public.has_clinic_role(clinic_id, array['owner','clinician','staff']::public.clinic_role[]));
create policy instructions_update on public.instructions for update to authenticated using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[])) with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy instructions_delete on public.instructions for delete to authenticated using (public.has_clinic_role(clinic_id, array['owner']::public.clinic_role[]));
create policy versions_read on public.instruction_versions for select to authenticated using (public.is_clinic_member(clinic_id));
create policy versions_insert on public.instruction_versions for insert to authenticated with check (public.has_clinic_role(clinic_id, array['owner','clinician','staff']::public.clinic_role[]));
create policy versions_update on public.instruction_versions for update to authenticated using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[])) with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy approvals_read on public.instruction_approvals for select to authenticated using (public.is_clinic_member(clinic_id));
create policy approvals_insert on public.instruction_approvals for insert to authenticated with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy documents_read on public.source_documents for select to authenticated using (public.is_clinic_member(clinic_id));
create policy documents_insert on public.source_documents for insert to authenticated with check (public.has_clinic_role(clinic_id, array['owner','clinician','staff']::public.clinic_role[]));
create policy documents_update on public.source_documents for update to authenticated using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[])) with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy shares_read on public.patient_shares for select to authenticated using (public.is_clinic_member(clinic_id));
create policy shares_manage on public.patient_shares for all to authenticated using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[])) with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy caregiver_read on public.caregiver_grants for select to authenticated using (public.is_clinic_member(clinic_id));
create policy caregiver_manage on public.caregiver_grants for all to authenticated using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[])) with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy reminders_read on public.reminder_preferences for select to authenticated using (public.is_clinic_member(clinic_id));
create policy reminders_manage on public.reminder_preferences for all to authenticated using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[])) with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy clarifications_read on public.clarification_requests for select to authenticated using (public.is_clinic_member(clinic_id));
create policy clarifications_reply on public.clarification_requests for update to authenticated using (public.has_clinic_role(clinic_id, array['owner','clinician','staff']::public.clinic_role[])) with check (public.has_clinic_role(clinic_id, array['owner','clinician','staff']::public.clinic_role[]));
create policy audit_clinic_read on public.audit_events for select to authenticated using (public.is_clinic_member(clinic_id));
create policy audit_clinic_insert on public.audit_events for insert to authenticated with check (public.is_clinic_member(clinic_id));

-- Patient and caregiver access must go through server endpoints that hash and
-- validate expiring/revocable bearer tokens. No anonymous table policies exist.
