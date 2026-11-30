import '../lib/load-env.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const required = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SESSION_SECRET'];
const missing = required.filter((name) => !process.env[name]);
const report = (ok, message) => console.log(`${ok ? 'PASS' : 'CHECK'}  ${message}`);
let failed = false;
const fail = (message) => { failed = true; report(false, message); };

report(process.env.AUTH_MODE === 'supabase' && process.env.CARE_RECALL_DATA_BACKEND === 'supabase', 'Supabase auth and data modes are enabled');
if (process.env.AUTH_MODE !== 'supabase' || process.env.CARE_RECALL_DATA_BACKEND !== 'supabase') {
  fail('Set AUTH_MODE=supabase and CARE_RECALL_DATA_BACKEND=supabase in the project .env before staging validation.');
}

if (missing.length) {
  for (const name of missing) fail(`${name} is not configured (the value is never printed).`);
}
if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length < 32) fail('SESSION_SECRET must be at least 32 characters.');
for (const migration of ['202611280001_care_recall_core.sql', '202611280002_workflows_private_storage.sql', '202611280003_multi_clinic_onboarding.sql', '202611280004_staff_invitations.sql', '202611280005_harden_event_trigger.sql', '202611280006_split_clinic_read_write_policies.sql', '202611290007_patient_web_push.sql', '202611290008_reminder_worker_exec.sql', '202611290009_restrict_push_cleanup_function.sql']) {
  try {
    const file = path.join(projectRoot, 'supabase', 'migrations', migration);
    const info = await fs.stat(file);
    if (!info.isFile() || info.size === 0) fail(`${migration} is empty or is not a file.`);
    else report(true, `${migration} exists in the repository`);
  } catch { fail(`${migration} is missing from the repository.`); }
}

let supabaseUrl;
try { supabaseUrl = new URL(process.env.SUPABASE_URL || ''); }
catch { supabaseUrl = null; }
if (!supabaseUrl || !['https:', 'http:'].includes(supabaseUrl.protocol)) fail('SUPABASE_URL must be a valid HTTP(S) URL.');
if (supabaseUrl && process.env.SUPABASE_ANON_KEY && missing.length === 0) {
  const base = supabaseUrl.toString().replace(/\/$/, '');
  const headers = { apikey: process.env.SUPABASE_ANON_KEY, Authorization: `Bearer ${process.env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' };
  const postRpc = async (name, args) => fetch(`${base}/rest/v1/rpc/${name}`, {
    method: 'POST', headers, body: JSON.stringify(args), signal: AbortSignal.timeout(8000),
  });

  try {
    const authResponse = await fetch(`${base}/auth/v1/user`, { headers, signal: AbortSignal.timeout(8000) });
    if (authResponse.status === 401 || authResponse.status === 403) report(true, 'Supabase Auth endpoint is reachable (no user token was supplied)');
    else if (authResponse.ok) report(true, 'Supabase Auth endpoint is reachable');
    else fail(`Supabase Auth endpoint returned HTTP ${authResponse.status}.`);
  } catch (error) { fail(`Supabase Auth endpoint could not be reached (${error.name}).`); }

  const token = 'care-recall-preflight-invalid-token';
  const safeReads = [
    ['get_care_recall_patient_instruction', { p_token: token }],
    ['get_care_recall_clarifications', { p_token: token }],
    ['get_care_recall_teachbacks', { p_token: token }],
    ['get_care_recall_reminder', { p_token: token }],
    ['get_care_recall_caregivers', { p_token: token }],
    ['get_care_recall_caregiver_instruction', { p_token: token }],
  ];
  for (const [name, args] of safeReads) {
    try {
      const response = await postRpc(name, args);
      if (response.ok) report(true, `RPC ${name} is installed and callable`);
      else if (response.status === 404) fail(`RPC ${name} was not found; apply the workflow migrations.`);
      else fail(`RPC ${name} returned HTTP ${response.status}; review migration grants and Supabase API logs.`);
    } catch (error) { fail(`RPC ${name} could not be checked (${error.name}).`); }
  }

  const safeRejections = [
    ['create_care_recall_clinic', { p_name: 'Preflight must not create a clinic' }],
    ['create_care_recall_invitation', { p_clinic_id: '00000000-0000-0000-0000-000000000000', p_email: 'preflight@example.invalid', p_role: 'staff' }],
    ['accept_care_recall_invitation', { p_token: token }],
    ['create_care_recall_clarification', { p_token: token, p_question: 'Preflight only; invalid share.' }],
    ['create_care_recall_teachback', { p_token: token, p_response: 'Preflight only.', p_input_method: 'typed' }],
    ['set_care_recall_reminder', { p_token: token, p_enabled: true, p_time: '09:00', p_timezone: 'UTC' }],
    ['create_care_recall_caregiver_grant', { p_token: token, p_label: 'Preflight only', p_consent: true }],
  ];
  for (const [name, args] of safeRejections) {
    try {
      const response = await postRpc(name, args);
      if (response.status === 403 || response.status === 401) report(true, `RPC ${name} rejects this unauthenticated request`);
      else if (response.status === 404) fail(`RPC ${name} was not found; apply the workflow migrations.`);
      else fail(`RPC ${name} returned HTTP ${response.status} for an invalid token; review its token checks.`);
    } catch (error) { fail(`RPC ${name} could not be checked (${error.name}).`); }
  }
}

if (!failed) console.log('\nPreflight checks passed. This does not validate user sign-in, clinic membership, cross-clinic RLS, Storage policies, or deployment security.');
else console.log('\nPreflight needs attention. It never prints configured secrets and does not create or modify patient records.');
process.exitCode = failed ? 1 : 0;
