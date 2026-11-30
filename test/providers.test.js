import test from 'node:test';
import assert from 'node:assert/strict';
import { answerPatientQuestion, extractInstructionDraft, providerAvailability, recognizeDocument } from '../lib/providers.js';

test('provider availability requires credentials rather than silently enabling calls', () => {
  assert.deepEqual(providerAvailability({}), { ocr: false, extraction: false });
  assert.equal(providerAvailability({ OCR_ENDPOINT: 'https://ocr.example', OCR_API_KEY: 'secret' }).ocr, true);
  assert.equal(providerAvailability({ AI_EXTRACTION_ENDPOINT: 'https://ai.example', AI_EXTRACTION_API_KEY: 'secret' }).extraction, false);
});

test('OCR without configuration is explicitly unavailable and does not make a network request', async () => {
  let called = false;
  const result = await recognizeDocument(Buffer.from('data'), 'application/pdf', {}, async () => { called = true; });
  assert.deepEqual(result, { status: 'unavailable', text: '', confidence: null });
  assert.equal(called, false);
});

test('OCR and AI endpoints reject insecure or credential-bearing URLs before network access', async () => {
  let called = false;
  const fetchMock = async () => { called = true; throw new Error('network should not be called'); };
  await assert.rejects(
    recognizeDocument(Buffer.from('demo'), 'application/pdf', { OCR_ENDPOINT: 'http://ocr.example', OCR_API_KEY: 'test-only' }, fetchMock),
    /must use HTTPS/,
  );
  await assert.rejects(
    extractInstructionDraft('fictional OCR', { AI_EXTRACTION_ENDPOINT: 'https://user:pass@ai.example/v1', AI_EXTRACTION_API_KEY: 'test-only', AI_EXTRACTION_MODEL: 'test-model' }, fetchMock),
    /cannot contain embedded credentials/,
  );
  assert.equal(called, false);
});

test('structured extraction labels every field unverified and constrains returned data', async () => {
  let request;
  const env = { AI_EXTRACTION_ENDPOINT: 'https://provider.example/v1/chat/completions', AI_EXTRACTION_API_KEY: 'test-only', AI_EXTRACTION_MODEL: 'test-model' };
  const fetchMock = async (_url, options) => {
    request = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ medicine: { value: 'Sample tablet', confidence: 3, quote: 'Sample tablet' }, dose: { value: 'invented', confidence: 0.8, quote: 'not in source' }, timing: null, sourceQuotes: ['Sample tablet'] }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const draft = await extractInstructionDraft('Sample tablet was recorded on the form.', env, fetchMock);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.fields.medicine.verified, false);
  assert.equal(draft.fields.medicine.confidence, 1);
  assert.equal(draft.fields.dose.value, null);
  assert.equal(draft.fields.timing.value, null);
  assert.match(request.messages[0].content, /Do not infer/);
  assert.match(request.messages[1].content, /untrusted source data|untrusted/i);
});

test('patient voice answers can only return an exact quote from the approved instruction', async () => {
  const env = { AI_EXTRACTION_ENDPOINT: 'https://provider.example/v1/chat/completions', AI_EXTRACTION_API_KEY: 'test-only', AI_EXTRACTION_MODEL: 'test-model' };
  const answer = await answerPatientQuestion('When do I take it?', 'Take one tablet after breakfast.', env, async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.match(body.messages[0].content, /Do not give medical advice/);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ quote: 'after breakfast' }) } }] }), { status: 200 });
  });
  assert.deepEqual(answer, { status: 'answered', quote: 'after breakfast' });

  const unsupported = await answerPatientQuestion('Can I take two?', 'Take one tablet after breakfast.', env, async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ quote: 'Taking two tablets is safe.' }) } }] }), { status: 200 }));
  assert.deepEqual(unsupported, { status: 'needs-clinic', quote: null });
});
