-- Owner-issued, single-use staff invitations. Only token hashes are stored.
create table public.clinic_invitations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  email text not null check (email = lower(trim(email)) and length(email) between 3 and 254),
  role public.clinic_role not null check (role in ('clinician', 'staff')),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id)
);

create index clinic_invitations_pending_email_idx
  on public.clinic_invitations (clinic_id, email, expires_at)
  where accepted_at is null;

alter table public.clinic_invitations enable row level security;
revoke all on public.clinic_invitations from public, anon, authenticated;

create function public.create_care_recall_invitation(p_clinic_id uuid, p_email text, p_role public.clinic_role)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email text := lower(trim(coalesce(p_email, '')));
  v_token text;
  v_expires_at timestamptz := now() + interval '7 days';
  v_invitation_id uuid;
begin
  if v_user_id is null then
    raise exception 'Sign in is required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.clinic_memberships m
    where m.clinic_id = p_clinic_id and m.user_id = v_user_id
      and m.active and m.role = 'owner'
  ) then
    raise exception 'Clinic owner access is required' using errcode = '42501';
  end if;
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(v_email) > 254 then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;
  if p_role not in ('clinician', 'staff') then
    raise exception 'Invitation role must be clinician or staff' using errcode = '22023';
  end if;
  if exists (
    select 1 from auth.users u
    join public.clinic_memberships m on m.user_id = u.id
    where m.clinic_id = p_clinic_id and m.active and lower(u.email) = v_email
  ) then
    raise exception 'This person is already an active clinic member' using errcode = '23505';
  end if;

  update public.clinic_invitations
    set expires_at = now()
    where clinic_id = p_clinic_id and email = v_email
      and accepted_at is null and expires_at > now();

  v_token := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  insert into public.clinic_invitations (clinic_id, email, role, token_hash, expires_at, created_by)
    values (p_clinic_id, v_email, p_role,
      encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex'),
      v_expires_at, v_user_id)
    returning id into v_invitation_id;

  insert into public.audit_events (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (p_clinic_id, v_user_id, 'staff.invited', 'clinic_invitation', v_invitation_id::text,
      jsonb_build_object('email', v_email, 'role', p_role));
  return jsonb_build_object('token', v_token, 'expires_at', v_expires_at);
end;
$$;

revoke all on function public.create_care_recall_invitation(uuid, text, public.clinic_role) from public, anon;
grant execute on function public.create_care_recall_invitation(uuid, text, public.clinic_role) to authenticated;

create function public.accept_care_recall_invitation(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email text;
  v_invitation public.clinic_invitations%rowtype;
begin
  if v_user_id is null then
    raise exception 'Sign in is required' using errcode = '42501';
  end if;
  select lower(u.email) into v_email from auth.users u
    where u.id = v_user_id and u.email_confirmed_at is not null;
  if v_email is null then
    raise exception 'Confirm your email before accepting an invitation' using errcode = '42501';
  end if;
  if p_token is null or length(p_token) < 40 or length(p_token) > 100 then
    raise exception 'Invitation is invalid or expired' using errcode = '22023';
  end if;

  select * into v_invitation
    from public.clinic_invitations i
    where i.token_hash = encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex')
    for update;
  if not found or v_invitation.accepted_at is not null or v_invitation.expires_at <= now()
      or v_invitation.email <> v_email then
    raise exception 'Invitation is invalid, expired, used, or belongs to another email' using errcode = '42501';
  end if;

  insert into public.clinic_memberships (clinic_id, user_id, role, active)
    values (v_invitation.clinic_id, v_user_id, v_invitation.role, true)
    on conflict (clinic_id, user_id) do update
      set role = excluded.role, active = true
      where public.clinic_memberships.active = false;
  if not found then
    raise exception 'This account is already an active clinic member' using errcode = '23505';
  end if;

  update public.clinic_invitations set accepted_at = now(), accepted_by = v_user_id
    where id = v_invitation.id;
  insert into public.audit_events (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (v_invitation.clinic_id, v_user_id, 'staff.invitation_accepted', 'clinic_invitation',
      v_invitation.id::text, jsonb_build_object('role', v_invitation.role));
  return v_invitation.clinic_id;
end;
$$;

revoke all on function public.accept_care_recall_invitation(text) from public, anon;
grant execute on function public.accept_care_recall_invitation(text) to authenticated;
