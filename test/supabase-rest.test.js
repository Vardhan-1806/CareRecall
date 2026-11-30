import test from 'node:test';
import assert from 'node:assert/strict';
import { getPatientReminder, getSharedPatientInstruction, setPatientPushSubscription, storeSupabaseDocument } from '../lib/supabase-rest.js';

test('public patient RPCs use the configured Supabase endpoint and normalize approved wording', async (t) => {
  const originalFetch = globalThis.fetch;
  const oldEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_ANON_KEY'].map((key) => [key, process.env[key]]));
  const requests = [];
  process.env.SUPABASE_URL = 'https://carerecall-test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-publishable-key';
  globalThis.fetch = async (input, init) => {
    requests.push({ url: new URL(input), init });
    if (new URL(input).pathname.endsWith('/get_care_recall_patient_instruction')) {
      return new Response(JSON.stringify([{ share_id: 'share-id', name: 'Fictional Patient', language: 'te-IN', wording: 'Follow the clinic handout.', approved_at: '2026-11-29T09:00:00Z' }]), { status: 200 });
    }
    if (new URL(input).pathname.endsWith('/get_care_recall_reminder')) {
      return new Response(JSON.stringify([{ enabled: true, reminder_time: '08:30' }]), { status: 200 });
    }
    throw new Error('Unexpected RPC request');
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  const record = await getSharedPatientInstruction('fictional-patient-token');
  assert.deepEqual(record, {
    id: 'share-id', name: 'Fictional Patient', language: 'te-IN', languageName: 'Telugu',
    date: '2026-11-29', instruction: 'Follow the clinic handout.', status: 'confirmed',
  });
  assert.deepEqual(await getPatientReminder('fictional-patient-token'), { enabled: true, time: '08:30' });
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.url.origin, 'https://carerecall-test.supabase.co');
    assert.equal(request.init.headers.apikey, 'test-publishable-key');
    assert.equal(request.init.headers.Authorization, 'Bearer test-publishable-key');
    assert.equal(JSON.parse(request.init.body).p_token, 'fictional-patient-token');
  }
});

test('patient push consent is bound to the active token through a public RPC', async (t) => {
  const originalFetch = globalThis.fetch;
  const oldEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_ANON_KEY'].map((key) => [key, process.env[key]]));
  process.env.SUPABASE_URL = 'https://carerecall-test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-publishable-key';
  let request;
  globalThis.fetch = async (input, init) => {
    request = { url: new URL(input), init };
    return new Response('true', { status: 200 });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const subscription = { endpoint: 'https://push.example.test/subscription', keys: { p256dh: 'fictional-p256dh', auth: 'fictional-auth' } };
  assert.equal(await setPatientPushSubscription('fictional-patient-token', subscription, true), true);
  assert.equal(request.url.pathname, '/rest/v1/rpc/set_care_recall_push_subscription');
  assert.deepEqual(JSON.parse(request.init.body), { p_token: 'fictional-patient-token', p_subscription: subscription, p_enabled: true });
});

test('private document upload is clinic-scoped and rolls back the object if metadata persistence fails', async (t) => {
  const originalFetch = globalThis.fetch;
  const oldEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_ANON_KEY'].map((key) => [key, process.env[key]]));
  const clinicId = '188b30fc-9467-4f3b-bb35-4b1705d36440';
  const patientId = '5ee59134-b982-47a5-ae0f-ed36b433ec17';
  const instructionId = '89921ff0-7ea4-44c9-9cd3-4b17c23a5326';
  const documentId = 'b61bfc3e-f87b-4f2e-9e86-414dd6df31cb';
  const calls = [];
  let failMetadata = false;
  process.env.SUPABASE_URL = 'https://carerecall-test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-publishable-key';
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    calls.push({ url, init });
    if (url.pathname === '/rest/v1/instructions') return new Response(JSON.stringify([{ id: instructionId, patient_id: patientId, status: 'needs_review', current_version: 1 }]), { status: 200 });
    if (url.pathname === '/rest/v1/patients') return new Response(JSON.stringify([{ id: patientId, display_name: 'Fictional Patient', preferred_language: 'en-IN' }]), { status: 200 });
    if (url.pathname === '/rest/v1/instruction_versions') return new Response(JSON.stringify([{ id: '3eed6d6f-2969-4746-9a9c-91f66405b89a', instruction_id: instructionId, version: 1, patient_display_name: 'Fictional Patient', exact_wording: 'Follow the clinic handout.', language: 'en-IN' }]), { status: 200 });
    if (['instruction_approvals', 'patient_shares', 'clarification_requests', 'teachback_responses'].some((table) => url.pathname === `/rest/v1/${table}`)) return new Response('[]', { status: 200 });
    if (url.pathname.startsWith('/storage/v1/object/care-recall-private/') && init.method === 'DELETE') return new Response('{}', { status: 200 });
    if (url.pathname.startsWith('/storage/v1/object/care-recall-private/') && init.method === 'POST') return new Response('{}', { status: 200 });
    if (url.pathname === '/rest/v1/source_documents' && init.method === 'POST') {
      return failMetadata
        ? new Response(JSON.stringify({ message: 'metadata write failed' }), { status: 500 })
        : new Response(JSON.stringify([{ id: documentId, filename: 'fictional.pdf' }]), { status: 201 });
    }
    throw new Error(`Unexpected request ${init.method || 'GET'} ${url.pathname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  const req = { clinicUser: { clinicId, id: 'fictional-clinician-id' }, supabaseAccessToken: 'mock-session-token' };
  const document = { id: documentId, recordId: instructionId, filename: 'fictional.pdf', mediaType: 'application/pdf', byteSize: 12, sha256: 'a'.repeat(64), ocrStatus: 'unavailable', ocrConfidence: null, ocrText: '', extraction: null };
  const buffer = Buffer.from('%PDF-fictional');
  const stored = await storeSupabaseDocument(req, document, buffer);
  assert.equal(stored.id, documentId);
  const storage = calls.find((call) => call.url.pathname.startsWith('/storage/v1/object/'));
  assert.equal(storage.url.pathname, `/storage/v1/object/care-recall-private/${clinicId}/${patientId}/${documentId}.pdf`);
  assert.equal(storage.init.headers.Authorization, 'Bearer mock-session-token');
  assert.equal(storage.init.headers['x-upsert'], 'false');
  assert.deepEqual(Buffer.from(storage.init.body), buffer);
  const metadata = calls.find((call) => call.url.pathname === '/rest/v1/source_documents' && call.init.method === 'POST');
  assert.equal(metadata.init.headers.Authorization, 'Bearer mock-session-token');
  assert.equal(JSON.parse(metadata.init.body).storage_path, `${clinicId}/${patientId}/${documentId}.pdf`);

  calls.length = 0;
  failMetadata = true;
  await assert.rejects(storeSupabaseDocument(req, document, buffer), /metadata write failed/);
  assert.ok(calls.some((call) => call.url.pathname === `/storage/v1/object/care-recall-private/${clinicId}/${patientId}/${documentId}.pdf` && call.init.method === 'DELETE'));
});
