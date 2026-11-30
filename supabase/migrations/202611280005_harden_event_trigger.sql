-- Event-trigger functions are invoked by PostgreSQL's DDL event trigger and
-- do not need to be callable through PostgREST by anon or authenticated users.
revoke all on function public.rls_auto_enable() from public, anon, authenticated;
