-- Self-service clinic onboarding: authenticated users can create a clinic and
-- become its first owner. Clinic data remains isolated by the existing RLS.
create function public.create_care_recall_clinic(p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid;
  v_name text := trim(coalesce(p_name, ''));
begin
  if v_user_id is null then
    raise exception 'Sign in is required to create a clinic' using errcode = '42501';
  end if;
  if length(v_name) not between 2 and 120 then
    raise exception 'Clinic name must be between 2 and 120 characters' using errcode = '22023';
  end if;
  insert into public.clinics (name) values (v_name) returning id into v_clinic_id;
  insert into public.clinic_memberships (clinic_id, user_id, role, active)
    values (v_clinic_id, v_user_id, 'owner', true);
  insert into public.audit_events (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (v_clinic_id, v_user_id, 'clinic.created', 'clinic', v_clinic_id::text, '{}'::jsonb);
  return v_clinic_id;
end;
$$;

revoke all on function public.create_care_recall_clinic(text) from public, anon;
grant execute on function public.create_care_recall_clinic(text) to authenticated;
