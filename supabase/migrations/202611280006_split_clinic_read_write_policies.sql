-- Avoid overlapping permissive SELECT policies. All clinic members may read
-- these resources; only owners and clinicians may change them.
drop policy caregiver_manage on public.caregiver_grants;
create policy caregiver_insert on public.caregiver_grants
  for insert to authenticated
  with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy caregiver_update on public.caregiver_grants
  for update to authenticated
  using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]))
  with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy caregiver_delete on public.caregiver_grants
  for delete to authenticated
  using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));

drop policy shares_manage on public.patient_shares;
create policy shares_insert on public.patient_shares
  for insert to authenticated
  with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy shares_update on public.patient_shares
  for update to authenticated
  using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]))
  with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy shares_delete on public.patient_shares
  for delete to authenticated
  using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));

drop policy reminders_manage on public.reminder_preferences;
create policy reminders_insert on public.reminder_preferences
  for insert to authenticated
  with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy reminders_update on public.reminder_preferences
  for update to authenticated
  using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]))
  with check (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
create policy reminders_delete on public.reminder_preferences
  for delete to authenticated
  using (public.has_clinic_role(clinic_id, array['owner','clinician']::public.clinic_role[]));
