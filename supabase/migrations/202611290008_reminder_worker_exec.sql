-- Only trusted service workers may enqueue notification rows.
grant execute on function public.enqueue_due_patient_reminders(timestamptz) to service_role;
