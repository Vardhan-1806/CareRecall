-- This helper is invoked by the patient_shares trigger only. It must not be
-- callable as a PostgREST RPC by browser roles.
revoke all on function public.cleanup_revoked_patient_push() from public, anon, authenticated;
