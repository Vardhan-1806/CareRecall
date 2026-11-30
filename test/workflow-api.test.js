import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const patientToken = 'cR8tKp2nV6xQ9mL4sF1aD7wB3hJ5zY0u';
const caregiverPatientToken = 'pM4qX9bA2kT7nR1cF8vD5wJ3sH6yL0uZ';
let child;
let baseUrl;
let tempData;
let output = '';

before(async () => {
  tempData = await mkdtemp(path.join(os.tmpdir(), 'carerecall-api-test-'));
  const port = await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const selected = probe.address().port;
      probe.close(() => resolve(selected));
    });
  });
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    // Keep this suite isolated from a developer's local .env, which may enable
    // Supabase auth/data mode and change the API behavior under test.
    env: { ...process.env, AUTH_MODE: 'local-demo', CARE_RECALL_DATA_BACKEND: 'local-demo', AI_EXTRACTION_ENDPOINT: '', AI_EXTRACTION_API_KEY: '', AI_EXTRACTION_MODEL: '', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: tempData },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const deadline = Date.now() + 8000;
  while (!output.includes('CareRecall local demo is ready')) {
    if (child.exitCode !== null) throw new Error(`Test server exited early: ${output}`);
    if (Date.now() > deadline) throw new Error(`Test server did not start: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
});

after(async () => {
  if (child && child.exitCode === null) child.kill();
  if (tempData) await rm(tempData, { recursive: true, force: true });
});

test('patient can submit a clinic question and read the clinic reply; revoked link is denied', async () => {
  const patient = await fetch(`${baseUrl}/api/patient/${patientToken}`);
  assert.equal(patient.status, 200);
  assert.equal(patient.headers.get('cache-control'), 'no-store');
  assert.equal(patient.headers.get('x-content-type-options'), 'nosniff');

  const submitted = await fetch(`${baseUrl}/api/patient/${patientToken}/clarifications`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'Should I ask the clinic to explain this again?' }),
  });
  assert.equal(submitted.status, 201);
  const { request } = await submitted.json();
  assert.equal(request.status, 'open');

  const clinic = await fetch(`${baseUrl}/api/clinic/records`);
  const data = await clinic.json();
  assert.equal(data.clarifications.length, 1);
  assert.equal(data.clarifications[0].question, 'Should I ask the clinic to explain this again?');

  const replied = await fetch(`${baseUrl}/api/clinic/clarifications/${request.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ response: 'Please call the clinic so a clinician can clarify it.' }),
  });
  assert.equal(replied.status, 200);

  const patientInbox = await fetch(`${baseUrl}/api/patient/${patientToken}/clarifications`);
  const { requests } = await patientInbox.json();
  assert.equal(requests[0].status, 'answered');
  assert.match(requests[0].response, /call the clinic/);

  const badQuestion = await fetch(`${baseUrl}/api/patient/${patientToken}/clarifications`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: '??' }),
  });
  assert.equal(badQuestion.status, 400);

  const revoked = await fetch(`${baseUrl}/api/clinic/records/demo-understood/revoke`, { method: 'POST' });
  assert.equal(revoked.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/patient/${patientToken}`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/patient/${patientToken}/clarifications`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'Can I submit?' }) })).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/qr/demo-understood`)).status, 404);
});

test('patient voice helper requires explicit consent and an active QR share before provider use', async () => {
  const noConsent = await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/voice-answer`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'When should I take it?', consent: false }),
  });
  assert.equal(noConsent.status, 400);

  const inactive = await fetch(`${baseUrl}/api/patient/invalid-voice-token/voice-answer`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'When should I take it?', consent: true }),
  });
  assert.equal(inactive.status, 404);

  const unavailable = await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/voice-answer`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'When should I take it?', consent: true }),
  });
  assert.equal(unavailable.status, 503);
  assert.match((await unavailable.json()).error, /not configured yet/);
});

test('clinic reply endpoint returns not found for an unknown request', async () => {
  const badReply = await fetch(`${baseUrl}/api/clinic/clarifications/missing`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ response: 'ok' }),
  });
  assert.equal(badReply.status, 404);
});

test('unknown API paths return JSON instead of the website fallback page', async () => {
  const response = await fetch(`${baseUrl}/api/not-a-route`);
  assert.equal(response.status, 404);
  assert.match(response.headers.get('content-type'), /application\/json/);
  assert.match((await response.json()).error, /Restart it from the current CareRecall folder/);
  const health = await (await fetch(`${baseUrl}/api/health`)).json();
  assert.equal(health.apiVersion, 6);
});

test('patient consent creates a read-only caregiver link that can be revoked', async () => {
  const noConsent = await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/caregivers`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'My daughter', consent: false }),
  });
  assert.equal(noConsent.status, 400);

  const created = await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/caregivers`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'My daughter', consent: true }),
  });
  assert.equal(created.status, 201);
  const { grant } = await created.json();
  assert.match(grant.accessUrl, /^\/c\/[A-Za-z0-9_-]{43}$/);
  const accessToken = grant.accessUrl.slice(3);
  const caregiver = await fetch(`${baseUrl}/api/caregiver/${accessToken}`);
  assert.equal(caregiver.status, 200);
  const shared = await caregiver.json();
  assert.equal(shared.grant.readOnly, true);
  assert.equal(shared.record.instruction, 'Take the prescribed medicine after breakfast.');
  assert.equal('token' in shared.record, false);

  const revoked = await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/caregivers/${grant.id}/revoke`, { method: 'POST' });
  assert.equal(revoked.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/caregiver/${accessToken}`)).status, 404);
});

test('document uploads validate content and remain an unverified manual-review draft without providers', async () => {
  const invalid = await fetch(`${baseUrl}/api/clinic/documents`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: Buffer.from('not a PDF') });
  assert.equal(invalid.status, 400);
  const unlinked = await fetch(`${baseUrl}/api/clinic/documents`, { method: 'POST', headers: { 'content-type': 'application/pdf', 'x-file-name': 'demo.pdf', 'x-record-id': 'missing' }, body: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF') });
  assert.equal(unlinked.status, 400);
  const uploaded = await fetch(`${baseUrl}/api/clinic/documents`, { method: 'POST', headers: { 'content-type': 'application/pdf', 'x-file-name': 'demo.pdf', 'x-record-id': 'demo-understood' }, body: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF') });
  assert.equal(uploaded.status, 201);
  const { document } = await uploaded.json();
  assert.equal(document.ocrStatus, 'unavailable');
  assert.equal(document.recordId, 'demo-understood');
  assert.equal('path' in document, false);
  assert.equal((await fetch(`${baseUrl}/api/clinic/documents/${document.id}/extract`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ consent: true }) })).status, 409);
  const listed = await (await fetch(`${baseUrl}/api/clinic/documents`)).json();
  assert.equal(listed.documents.length, 1);
});

test('reminder preferences require a valid time and active confirmed patient link', async () => {
  const invalid = await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/reminders`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, time: '25:90' }) });
  assert.equal(invalid.status, 400);
  const saved = await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/reminders`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, time: '08:30' }) });
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).preference, { enabled: true, time: '08:30' });
  assert.deepEqual((await (await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/reminders`)).json()).preference, { enabled: true, time: '08:30' });
  assert.equal((await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/reminders`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false, time: '08:30' }) })).status, 200);
});

test('background push remains explicitly unavailable in the local demo', async () => {
  const config = await (await fetch(`${baseUrl}/api/patient/push-config`)).json();
  assert.deepEqual(config, { available: false, publicKey: null });
  const response = await fetch(`${baseUrl}/api/patient/${caregiverPatientToken}/push-subscription`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, subscription: { endpoint: 'https://fcm.googleapis.com/fictional', keys: { p256dh: 'fictional-p256dh', auth: 'fictional-auth' } } }),
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /not configured in local demo mode/);
});

test('general Teach-Back responses go to clinician review without automated grading', async () => {
  const created = await fetch(`${baseUrl}/api/clinic/records`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Demo patient', language: 'te-IN', instruction: 'Use the instructions printed by your clinic.' }) });
  assert.equal(created.status, 201);
  const draft = (await created.json()).record;
  const approved = await fetch(`${baseUrl}/api/clinic/records/${draft.id}/confirm`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clinician: 'Demo clinician' }) });
  assert.equal(approved.status, 200);
  const patientLink = (await approved.json()).record.accessUrl;
  const token = patientLink.split('/').at(-1);

  const submitted = await fetch(`${baseUrl}/api/patient/${token}/teach-back`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answer: 'I will follow what the clinic wrote down.' }) });
  assert.equal(submitted.status, 201);
  assert.equal((await submitted.json()).outcome, 'sent-for-review');
  const clinicData = await (await fetch(`${baseUrl}/api/clinic/records`)).json();
  const item = clinicData.teachbacks[0];
  assert.equal(item.answer, 'I will follow what the clinic wrote down.');
  const reply = await fetch(`${baseUrl}/api/clinic/teach-backs/${item.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ response: 'Thank you. Please call us if you need more help.' }) });
  assert.equal(reply.status, 200);
  const patientHistory = await (await fetch(`${baseUrl}/api/patient/${token}/teach-backs`)).json();
  assert.match(patientHistory.responses[0].response, /Please call us/);
});
