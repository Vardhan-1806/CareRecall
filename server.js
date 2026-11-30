import './lib/load-env.js';
import express from 'express';
import QRCode from 'qrcode';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessResponse } from './lib/assessment.js';
import { answerPatientQuestion, extractInstructionDraft, providerAvailability, recognizeDocument } from './lib/providers.js';
import { acceptClinicInvitation, authEnabled, clearAuthCookie, completePasswordRecovery, createClinic, createClinicInvitation, getClinicSession, requestPasswordRecovery, requireClinicMember, selectClinic, signIn, signUp, validateAuthConfiguration } from './lib/supabase-auth.js';
import { approveClinicInstruction, answerClinicClarification, createClinicInstruction, createPatientCaregiver, createPatientClarification, createPatientShare, createPatientTeachback, getClinicAuditEvents, getInstructionVersions, getPatientCaregivers, getPatientClarifications, getPatientReminder, getPatientTeachbacks, getSharedCaregiverInstruction, getSharedPatientInstruction, getSupabaseDocument, getSupabaseDocumentSignedUrl, listClinicData, listReminderDeliveries, listSupabaseDocuments, reviewClinicTeachback, reviseClinicInstruction, revokePatientCaregiver, revokePatientShares, saveClinicAuditEvent, setPatientReminder, setPatientPushSubscription, storeSupabaseDocument, supabaseDataEnabled, updateSupabaseDocument, validateSupabaseDataConfiguration } from './lib/supabase-rest.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
const dataFile = path.join(dataDir, 'demo-records.json');
const workflowFile = path.join(dataDir, 'demo-workflows.json');
const uploadDir = path.join(dataDir, 'uploads');
const app = express();
const requestContext = new AsyncLocalStorage();
const productionMode = process.env.NODE_ENV === 'production';
if (productionMode) {
  if (process.env.AUTH_MODE !== 'supabase' || process.env.CARE_RECALL_DATA_BACKEND !== 'supabase') {
    throw new Error('Production requires AUTH_MODE=supabase and CARE_RECALL_DATA_BACKEND=supabase; local demo storage is disabled.');
  }
  let publicUrl;
  try { publicUrl = new URL(process.env.APP_BASE_URL || ''); } catch { throw new Error('Production requires APP_BASE_URL set to the public HTTPS application URL.'); }
  if (publicUrl.protocol !== 'https:' || publicUrl.username || publicUrl.password) {
    throw new Error('Production APP_BASE_URL must be a public HTTPS URL without embedded credentials.');
  }
  if (['localhost', '127.0.0.1', '::1'].includes(publicUrl.hostname) || publicUrl.hostname.endsWith('.local')) {
    throw new Error('Production APP_BASE_URL must use a public hostname, not a local address.');
  }
  let databaseUrl;
  try { databaseUrl = new URL(process.env.SUPABASE_URL || ''); } catch { throw new Error('Production requires a valid SUPABASE_URL.'); }
  if (databaseUrl.protocol !== 'https:') throw new Error('Production requires SUPABASE_URL to use HTTPS.');
  if (process.env.COOKIE_SECURE !== 'true') throw new Error('Production requires COOKIE_SECURE=true.');
  if (!process.env.RATE_LIMIT_REDIS_REST_URL || !process.env.RATE_LIMIT_REDIS_REST_TOKEN) {
    throw new Error('Production requires RATE_LIMIT_REDIS_REST_URL and RATE_LIMIT_REDIS_REST_TOKEN for shared rate limiting.');
  }
  let limiterUrl;
  try { limiterUrl = new URL(process.env.RATE_LIMIT_REDIS_REST_URL); } catch { throw new Error('RATE_LIMIT_REDIS_REST_URL must be a valid HTTPS URL.'); }
  if (limiterUrl.protocol !== 'https:' || limiterUrl.username || limiterUrl.password) throw new Error('RATE_LIMIT_REDIS_REST_URL must use HTTPS without embedded credentials.');
}
validateAuthConfiguration();
validateSupabaseDataConfiguration();
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port number.');
const host = process.env.HOST || (productionMode ? '0.0.0.0' : '127.0.0.1');
if (productionMode && ['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Production HOST cannot be a loopback address; use 0.0.0.0 or the container interface.');
app.disable('x-powered-by');
app.use((req, res, next) => {
  req.requestId = crypto.randomUUID();
  res.set('X-Request-ID', req.requestId);
  next();
});
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(self), geolocation=(), microphone=(self)',
    ...(productionMode ? {
      'Strict-Transport-Security': 'max-age=15552000',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    } : {}),
  });
  next();
});
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use((req, _res, next) => requestContext.run(req, next));

const seed = [
  { id: 'demo-understood', name: 'Lakshmi Rao', language: 'en-IN', languageName: 'English', date: '2026-11-28', instruction: 'Take the prescribed medicine after breakfast.', status: 'confirmed', clinician: 'Demo clinician', confirmedAt: '2026-11-28T08:00:00.000Z', token: 'cR8tKp2nV6xQ9mL4sF1aD7wB3hJ5zY0u', scenario: 'understood' },
  { id: 'demo-clarify', name: 'Ravi Kumar', language: 'en-IN', languageName: 'English', date: '2026-11-28', instruction: 'Take the prescribed medicine after breakfast.', status: 'confirmed', clinician: 'Demo clinician', confirmedAt: '2026-11-28T08:15:00.000Z', token: 'pM4qX9bA2kT7nR1cF8vD5wJ3sH6yL0uZ', scenario: 'clarify' },
  { id: 'demo-unclear', name: 'Savitri Devi', language: 'en-IN', languageName: 'English', date: '2026-11-28', instruction: 'Take the prescribed medicine after breakfast.', status: 'confirmed', clinician: 'Demo clinician', confirmedAt: '2026-11-28T08:30:00.000Z', token: 'vD3mQ7hN1xK5pR8cB2tL9aF4wJ6sY0uE', scenario: 'unclear' },
];

async function loadRecords() {
  await fs.mkdir(dataDir, { recursive: true });
  try { return JSON.parse(await fs.readFile(dataFile, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.writeFile(dataFile, JSON.stringify(seed, null, 2));
    return structuredClone(seed);
  }
}
let records = productionMode ? [] : await loadRecords();
let workflows = { clarifications: [], caregiverGrants: [], documents: [], reminders: [], teachbacks: [], audit: [] };
if (!productionMode) {
  try { workflows = JSON.parse(await fs.readFile(workflowFile, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.writeFile(workflowFile, JSON.stringify(workflows, null, 2));
  }
}
workflows.clarifications ||= [];
workflows.caregiverGrants ||= [];
workflows.documents ||= [];
workflows.reminders ||= [];
workflows.teachbacks ||= [];
workflows.audit ||= [];
async function persist() { await fs.writeFile(dataFile, JSON.stringify(records, null, 2)); }
async function persistWorkflows() { await fs.writeFile(workflowFile, JSON.stringify(workflows, null, 2)); }
async function audit(action, entityId, details = {}) {
  const req = requestContext.getStore();
  if (supabaseDataEnabled() && req?.supabaseAccessToken && req.clinicUser) {
    await saveClinicAuditEvent(req, action, entityId, details);
    return;
  }
  workflows.audit.unshift({ id: crypto.randomUUID(), action, entityId, at: new Date().toISOString(), details });
  workflows.audit = workflows.audit.slice(0, 1000);
  await persistWorkflows();
}
const shareActive = (r) => r.token && !r.revokedAt && (!r.expiresAt || new Date(r.expiresAt).getTime() > Date.now());
const publicRecord = (r) => ({ id: r.id, name: r.name, language: r.language, languageName: r.languageName, date: r.date, instruction: r.instruction, status: r.status, clinician: r.clinician, confirmedAt: r.confirmedAt, accessUrl: shareActive(r) ? `/p/${r.token}` : null, expiresAt: r.expiresAt || null, revokedAt: r.revokedAt || null, scenario: r.scenario || null });
const clean = (s, max = 500) => typeof s === 'string' ? s.trim().slice(0, max) : '';
const validTimezone = (timezone) => { try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(); return true; } catch { return false; } };

const requestHits = new Map();
const redisRateLimitUrl = process.env.RATE_LIMIT_REDIS_REST_URL;
const redisRateLimitToken = process.env.RATE_LIMIT_REDIS_REST_TOKEN;
const distributedRateLimit = async (req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (productionMode) {
    try {
      const normalizedUrl = new URL(redisRateLimitUrl);
      if (normalizedUrl.protocol !== 'https:') throw new Error('Rate limiter endpoint must use HTTPS.');
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      const clientHash = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(clientIp).digest('hex');
      const key = `carerecall:write:${clientHash}`;
      const script = "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('PEXPIRE',KEYS[1],60000) end; return {n,redis.call('PTTL',KEYS[1])}";
      const command = await fetch(normalizedUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${redisRateLimitToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(['EVAL', script, '1', key]),
        signal: AbortSignal.timeout(2500),
      });
      if (!command.ok) throw new Error('Rate limiter request failed.');
      const payload = await command.json();
      const [count, ttl] = payload.result || [];
      if (!Number.isFinite(Number(count)) || Number(count) < 1) throw new Error('Rate limiter returned an invalid result.');
      if (Number(count) > 30) {
        res.set('Retry-After', String(Math.max(1, Math.ceil(Number(ttl || 60000) / 1000))));
        return res.status(429).json({ error: 'Too many requests. Please wait before trying again.' });
      }
      return next();
    } catch {
      return res.status(503).set('Retry-After', '30').json({ error: 'This service is temporarily unable to process changes. Please try again shortly.' });
    }
  }
  const now = Date.now();
  const key = req.ip;
  const hits = (requestHits.get(key) || []).filter((time) => now - time < 60_000);
  if (hits.length >= 30) return res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
  hits.push(now); requestHits.set(key, hits);
  if (requestHits.size > 2000) {
    for (const [ip, times] of requestHits) if (!times.some((time) => now - time < 60_000)) requestHits.delete(ip);
  }
  next();
};
app.use('/api', (req, res, next) => { void distributedRateLimit(req, res, next); });

app.get('/api/auth/session', getClinicSession);
app.post('/api/auth/login', signIn);
app.post('/api/auth/signup', signUp);
app.post('/api/auth/password-recovery', requestPasswordRecovery);
app.post('/api/auth/password-recovery/complete', completePasswordRecovery);
app.post('/api/auth/clinics', createClinic);
app.post('/api/auth/clinics/select', selectClinic);
app.post('/api/auth/invitations', createClinicInvitation);
app.post('/api/auth/invitations/accept', acceptClinicInvitation);
app.post('/api/auth/logout', (_req, res) => { clearAuthCookie(res); res.set('Cache-Control', 'no-store').json({ ok: true }); });
app.use(['/api/clinic', '/api/qr'], requireClinicMember);
app.get('/api/health', (_req, res) => res.set('Cache-Control', 'no-store').json({ ok: true, apiVersion: 6, mode: productionMode ? 'production' : supabaseDataEnabled() ? 'supabase-staging' : 'local-demo', dataBackend: supabaseDataEnabled() ? 'supabase' : 'local-demo', authRequired: authEnabled(), providers: providerAvailability() }));
app.get('/api/health/live', (_req, res) => res.set('Cache-Control', 'no-store').json({ ok: true }));
app.get('/api/health/ready', async (_req, res) => {
  const remoteRequired = authEnabled() || supabaseDataEnabled();
  if (!remoteRequired) return res.set('Cache-Control', 'no-store').json({ ok: true, checks: { app: 'ok', supabaseAuth: 'not_required' } });
  const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) return res.status(503).set('Cache-Control', 'no-store').json({ ok: false, checks: { app: 'ok', supabaseAuth: 'misconfigured' } });
  let supabaseAuth = 'ok';
  let sharedRateLimit = productionMode ? 'ok' : 'not_required';
  try {
    const response = await fetch(`${supabaseUrl}/auth/v1/settings`, {
      headers: { apikey: anonKey },
      signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) supabaseAuth = 'unavailable';
  } catch { supabaseAuth = 'unavailable'; }
  if (productionMode && supabaseAuth === 'ok') {
    try {
      const limiter = await fetch(redisRateLimitUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${redisRateLimitToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(['PING']),
        signal: AbortSignal.timeout(2500),
      });
      if (!limiter.ok) throw new Error('Shared rate limiter unavailable.');
      const result = await limiter.json();
      if (result.result !== 'PONG') throw new Error('Shared rate limiter returned an invalid health response.');
    } catch { sharedRateLimit = 'unavailable'; }
  }
  const ok = supabaseAuth === 'ok' && sharedRateLimit !== 'unavailable';
  return res.status(ok ? 200 : 503).set('Cache-Control', 'no-store').json({ ok, checks: { app: 'ok', supabaseAuth, sharedRateLimit } });
});
app.get('/api/clinic/records', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      const data = await listClinicData(req);
      return res.set('Cache-Control', 'no-store').json({ records: data.records.map(({ _approved, _patientId, _currentVersionId, ...record }) => record), clarifications: data.clarifications, teachbacks: data.teachbacks });
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Supabase records could not be loaded: ${error.message}` }); }
  }
  res.set('Cache-Control', 'no-store').json({ records: records.map(publicRecord), clarifications: workflows.clarifications, teachbacks: workflows.teachbacks });
});
app.get('/api/clinic/documents', async (req, res) => {
  if (supabaseDataEnabled()) {
    try { return res.set('Cache-Control', 'no-store').json({ documents: (await listSupabaseDocuments(req)).map(publicDocument) }); }
    catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Source documents could not be loaded: ${error.message}` }); }
  }
  res.set('Cache-Control', 'no-store').json({ documents: workflows.documents.map(publicDocument) });
});
app.get('/api/clinic/audit', async (req, res) => {
  if (supabaseDataEnabled()) {
    try { return res.set('Cache-Control', 'no-store').json({ events: await getClinicAuditEvents(req) }); }
    catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Clinic activity could not be loaded: ${error.message}` }); }
  }
  res.set('Cache-Control', 'no-store').json({ events: workflows.audit.slice(0, 100) });
});
app.get('/api/clinic/reminder-deliveries', async (req, res) => {
  if (!supabaseDataEnabled()) return res.set('Cache-Control', 'no-store').json({ deliveries: [] });
  try { return res.set('Cache-Control', 'no-store').json({ deliveries: await listReminderDeliveries(req) }); }
  catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Reminder delivery status could not be loaded: ${error.message}` }); }
});

const supportedDocuments = new Map([
  ['application/pdf', '.pdf'],
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
]);
const hasValidMagic = (buffer, contentType) => {
  if (contentType === 'application/pdf') return buffer.subarray(0, 5).toString() === '%PDF-';
  if (contentType === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (contentType === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9;
  return false;
};
const publicDocument = ({ id, recordId, filename, mediaType, byteSize, sha256, ocrStatus, ocrConfidence, ocrText, extraction, createdAt }) => ({ id, recordId, filename, mediaType, byteSize, sha256, ocrStatus, ocrConfidence, ocrText, extraction, createdAt });

app.post('/api/clinic/documents', express.raw({ type: [...supportedDocuments.keys()], limit: '10mb' }), async (req, res) => {
  const contentType = String(req.headers['content-type'] || '').split(';')[0].toLowerCase();
  const extension = supportedDocuments.get(contentType);
  if (!extension || !Buffer.isBuffer(req.body) || req.body.length < 8 || !hasValidMagic(req.body, contentType)) {
    return res.status(400).json({ error: 'Upload a valid PDF, PNG or JPEG document (10 MB maximum).' });
  }
  const recordId = clean(req.headers['x-record-id'], 80);
  if (!supabaseDataEnabled() && !records.some((record) => record.id === recordId)) return res.status(400).json({ error: 'Choose the clinic instruction record this source document belongs to.' });
  const availability = providerAvailability();
  if (availability.ocr && req.headers['x-provider-consent'] !== 'true') {
    return res.status(400).json({ error: 'Confirm that you consent to send this file to the configured OCR provider.' });
  }
  const id = crypto.randomUUID();
  let suppliedFilename = String(req.headers['x-file-name'] || 'source-document');
  try { suppliedFilename = decodeURIComponent(suppliedFilename); } catch { /* Use the raw header if a browser sent malformed percent escapes. */ }
  const filename = clean(suppliedFilename, 100).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'source-document';
  const target = path.join(uploadDir, `${id}${extension}`);
  await fs.mkdir(uploadDir, { recursive: true });
  await fs.writeFile(target, req.body, { flag: 'wx' });
  const document = {
    id, recordId, filename, path: target, mediaType: contentType, byteSize: req.body.length,
    sha256: crypto.createHash('sha256').update(req.body).digest('hex'),
    ocrStatus: availability.ocr ? 'pending' : 'unavailable', ocrConfidence: null, ocrText: '', extraction: null,
    createdAt: new Date().toISOString(),
  };
  if (supabaseDataEnabled()) {
    try {
      await storeSupabaseDocument(req, document, req.body);
      if (availability.ocr) {
        try {
          const ocr = await recognizeDocument(req.body, contentType);
          Object.assign(document, { ocrStatus: ocr.status, ocrConfidence: ocr.confidence, ocrText: ocr.text });
        } catch (error) { document.ocrStatus = 'failed'; document.ocrError = clean(error.message, 240); }
        await updateSupabaseDocument(req, id, { ocr_status: document.ocrStatus, ocr_confidence: document.ocrConfidence, ocr_text: document.ocrText });
      }
      await audit('source_document.uploaded', id, { ocrStatus: document.ocrStatus, byteSize: document.byteSize, sha256: document.sha256 });
      return res.status(201).set('Cache-Control', 'no-store').json({ document: publicDocument(document), ocrError: document.ocrError || null });
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Private document upload failed: ${error.message}` }); }
  }
  if (availability.ocr) {
    try {
      const ocr = await recognizeDocument(req.body, contentType);
      Object.assign(document, { ocrStatus: ocr.status, ocrConfidence: ocr.confidence, ocrText: ocr.text });
    } catch (error) {
      document.ocrStatus = 'failed';
      document.ocrError = clean(error.message, 240);
    }
  }
  workflows.documents.unshift(document);
  await persistWorkflows();
  await audit('source_document.uploaded', id, { ocrStatus: document.ocrStatus, byteSize: document.byteSize, sha256: document.sha256 });
  res.status(201).set('Cache-Control', 'no-store').json({ document: publicDocument(document), ocrError: document.ocrError || null });
});

app.get('/api/clinic/documents/:id/source', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      const signedUrl = await getSupabaseDocumentSignedUrl(req, req.params.id);
      if (!signedUrl) return res.status(404).json({ error: 'Source document not found in this clinic.' });
      return res.set('Cache-Control', 'no-store').redirect(302, signedUrl);
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Source document could not be opened: ${error.message}` }); }
  }
  const document = workflows.documents.find((item) => item.id === req.params.id);
  if (!document?.path) return res.status(404).json({ error: 'Source document not found.' });
  res.set('Cache-Control', 'no-store').type(document.mediaType).sendFile(document.path);
});

app.post('/api/clinic/documents/:id/extract', async (req, res) => {
  if (supabaseDataEnabled()) {
    const document = await getSupabaseDocument(req, req.params.id).catch((error) => { res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Source document could not be loaded: ${error.message}` }); return null; });
    if (!document) return res.headersSent ? undefined : res.status(404).json({ error: 'Source document not found.' });
    if (document.ocr_status !== 'complete' || !document.ocr_text) return res.status(409).json({ error: 'Readable OCR text is required. Review the source image and enter wording manually.' });
    if (!providerAvailability().extraction) return res.status(503).json({ error: 'AI extraction is not configured. Review OCR text and enter wording manually.' });
    if (req.body?.consent !== true) return res.status(400).json({ error: 'Confirm that you consent to send OCR text to the configured extraction provider.' });
    try {
      const extraction = await extractInstructionDraft(document.ocr_text);
      await updateSupabaseDocument(req, document.id, { extraction_draft: extraction });
      await audit('source_document.extraction_drafted', document.id, { providerRequestId: extraction.providerRequestId });
      return res.set('Cache-Control', 'no-store').json({ extraction });
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: clean(error.message, 240) || 'AI extraction failed. Please enter the instruction manually.' }); }
  }
  const document = workflows.documents.find((item) => item.id === req.params.id);
  if (!document) return res.status(404).json({ error: 'Source document not found.' });
  if (document.ocrStatus !== 'complete' || !document.ocrText) return res.status(409).json({ error: 'Readable OCR text is required. Review the source image and enter the instruction manually.' });
  if (!providerAvailability().extraction) return res.status(503).json({ error: 'AI extraction is not configured. You can still review the OCR text and enter the instruction manually.' });
  if (req.body?.consent !== true) return res.status(400).json({ error: 'Confirm that you consent to send the OCR text to the configured extraction provider.' });
  try {
    document.extraction = await extractInstructionDraft(document.ocrText);
    await persistWorkflows();
    await audit('source_document.extraction_drafted', document.id, { providerRequestId: document.extraction.providerRequestId });
    res.set('Cache-Control', 'no-store').json({ extraction: document.extraction });
  } catch (error) { res.status(502).json({ error: clean(error.message, 240) || 'AI extraction failed. Please enter the instruction manually.' }); }
});

app.get('/api/patient/:token/reminders', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      const preference = await getPatientReminder(req.params.token);
      if (!preference) return res.status(404).json({ error: 'The confirmed instruction is unavailable.' });
      return res.set('Cache-Control', 'no-store').json({ preference, delivery: 'browser-only' });
    } catch { return res.status(503).json({ error: 'Reminder preferences could not be loaded. Please try again.' }); }
  }
  const record = records.find((item) => item.token === req.params.token && item.status === 'confirmed' && shareActive(item));
  if (!record) return res.status(404).json({ error: 'The confirmed instruction is unavailable.' });
  const preference = workflows.reminders.find((item) => item.recordId === record.id);
  res.set('Cache-Control', 'no-store').json({ preference: preference ? { enabled: preference.enabled, time: preference.time } : { enabled: false, time: '09:00' } });
});

app.get('/api/patient/push-config', (_req, res) => res.set('Cache-Control', 'no-store').json({
  available: supabaseDataEnabled() && process.env.WEB_PUSH_DELIVERY_READY === 'true' && Boolean(process.env.WEB_PUSH_VAPID_PUBLIC_KEY),
  publicKey: supabaseDataEnabled() && process.env.WEB_PUSH_DELIVERY_READY === 'true' ? process.env.WEB_PUSH_VAPID_PUBLIC_KEY || null : null,
}));

app.put('/api/patient/:token/reminders', async (req, res) => {
  if (supabaseDataEnabled()) {
    const enabled = req.body?.enabled === true;
    const time = clean(req.body?.time, 5);
    const timezone = clean(req.body?.timezone, 80) || 'UTC';
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return res.status(400).json({ error: 'Choose a valid reminder time.' });
    if (!validTimezone(timezone)) return res.status(400).json({ error: 'Choose a valid time zone.' });
    try {
      const preference = await setPatientReminder(req.params.token, enabled, time, timezone);
      if (!preference) return res.status(404).json({ error: 'The confirmed instruction is unavailable.' });
      return res.set('Cache-Control', 'no-store').json({ preference: { enabled, time }, delivery: 'browser-only' });
    } catch { return res.status(503).json({ error: 'Reminder preference could not be saved. Please try again.' }); }
  }
  const record = records.find((item) => item.token === req.params.token && item.status === 'confirmed' && shareActive(item));
  if (!record) return res.status(404).json({ error: 'The confirmed instruction is unavailable.' });
  const enabled = req.body?.enabled === true;
  const time = clean(req.body?.time, 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return res.status(400).json({ error: 'Choose a valid reminder time.' });
  const preference = { recordId: record.id, enabled, time, updatedAt: new Date().toISOString() };
  const index = workflows.reminders.findIndex((item) => item.recordId === record.id);
  if (index >= 0) workflows.reminders[index] = preference; else workflows.reminders.push(preference);
  await persistWorkflows();
  await audit(enabled ? 'reminder.opted_in' : 'reminder.opted_out', record.id);
  res.set('Cache-Control', 'no-store').json({ preference: { enabled, time }, delivery: 'browser-only' });
});

app.put('/api/patient/:token/push-subscription', async (req, res) => {
  if (!supabaseDataEnabled()) return res.status(503).set('Cache-Control', 'no-store').json({ error: 'Background reminders are not configured in local demo mode.' });
  const enabled = req.body?.enabled === true;
  if (enabled && (process.env.WEB_PUSH_DELIVERY_READY !== 'true' || !process.env.WEB_PUSH_VAPID_PUBLIC_KEY)) return res.status(503).set('Cache-Control', 'no-store').json({ error: 'Background reminders are not configured yet. Your saved time works only while this page stays open.' });
  const subscription = req.body?.subscription;
  if (enabled && (!subscription || typeof subscription !== 'object' || typeof subscription.endpoint !== 'string' || !subscription.keys || typeof subscription.keys.p256dh !== 'string' || typeof subscription.keys.auth !== 'string')) {
    return res.status(400).set('Cache-Control', 'no-store').json({ error: 'This browser did not provide a valid push subscription.' });
  }
  try {
    const saved = await setPatientPushSubscription(req.params.token, enabled ? subscription : null, enabled);
    if (!saved) return res.status(404).set('Cache-Control', 'no-store').json({ error: 'The confirmed instruction is unavailable or has expired.' });
    return res.set('Cache-Control', 'no-store').json({ enabled, delivery: enabled ? 'web-push-configured' : 'disabled' });
  } catch { return res.status(503).set('Cache-Control', 'no-store').json({ error: 'Background reminder settings could not be saved. Please try again.' }); }
});

app.post('/api/clinic/records', async (req, res) => {
  const name = clean(req.body?.name, 80);
  const instruction = clean(req.body?.instruction, 500);
  const language = clean(req.body?.language, 12);
  const languageNames = { 'en-IN': 'English', 'hi-IN': 'Hindi', 'te-IN': 'Telugu' };
  if (!name || !instruction || !languageNames[language]) return res.status(400).json({ error: 'Add a patient name, instruction and supported language.' });
  if (supabaseDataEnabled()) {
    try {
      const id = await createClinicInstruction(req, { name, language, instruction });
      const record = { id, name, instruction, language, languageName: languageNames[language], date: new Date().toISOString().slice(0, 10), status: 'entered', clinician: null, confirmedAt: null, accessUrl: null, expiresAt: null, revokedAt: null };
      await audit('instruction.created', id);
      return res.status(201).set('Cache-Control', 'no-store').json({ record });
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Instruction could not be saved to Supabase: ${error.message}` }); }
  }
  const record = { id: crypto.randomUUID(), name, instruction, language, languageName: languageNames[language], date: new Date().toISOString().slice(0, 10), status: 'entered', clinician: null, confirmedAt: null, token: null };
  records.unshift(record);
  await persist();
  await audit('instruction.created', record.id);
  res.status(201).json({ record: publicRecord(record) });
});

app.get('/api/clinic/records/:id/versions', (req, res) => {
  if (supabaseDataEnabled()) {
    getInstructionVersions(req, req.params.id).then((versions) => versions ? res.set('Cache-Control', 'no-store').json({ versions }) : res.status(404).json({ error: 'Instruction record not found in this clinic.' }))
      .catch((error) => res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Version history could not be loaded: ${error.message}` }));
    return;
  }
  const record = records.find((item) => item.id === req.params.id);
  if (!record) return res.status(404).json({ error: 'Instruction record not found.' });
  const versions = [...(record.versions || [])];
  if (record.status === 'confirmed' && record.confirmedAt && !versions.some((version) => version.approvedAt === record.confirmedAt)) {
    versions.push({ version: versions.length + 1, name: record.name, instruction: record.instruction, language: record.language, status: 'approved', clinician: record.clinician, approvedAt: record.confirmedAt });
  }
  res.set('Cache-Control', 'no-store').json({ versions: versions.sort((a, b) => a.version - b.version) });
});

app.patch('/api/clinic/records/:id', async (req, res) => {
  if (supabaseDataEnabled()) {
    const name = clean(req.body?.name, 120);
    const instruction = clean(req.body?.instruction, 4000);
    const language = clean(req.body?.language, 12);
    const languageNames = { 'en-IN': 'English', 'hi-IN': 'Hindi', 'te-IN': 'Telugu' };
    if (!name || !instruction || !languageNames[language]) return res.status(400).json({ error: 'Add a patient name, exact instruction and supported language.' });
    try {
      const version = await reviseClinicInstruction(req, req.params.id, { name, language, instruction });
      await audit('instruction.revised', req.params.id, { version });
      const data = await listClinicData(req);
      const record = data.records.find((item) => item.id === req.params.id);
      if (!record) return res.status(404).json({ error: 'Instruction record not found in this clinic.' });
      return res.set('Cache-Control', 'no-store').json({ record, revision: version, requiresApproval: true, priorShareRevoked: true, caregiverGrantsRevoked: true });
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Instruction revision could not be saved: ${error.message}` }); }
  }
  const record = records.find((item) => item.id === req.params.id);
  if (!record) return res.status(404).json({ error: 'Instruction record not found.' });
  const name = clean(req.body?.name, 80);
  const instruction = clean(req.body?.instruction, 500);
  const language = clean(req.body?.language, 12);
  const languageNames = { 'en-IN': 'English', 'hi-IN': 'Hindi', 'te-IN': 'Telugu' };
  if (!name || !instruction || !languageNames[language]) return res.status(400).json({ error: 'Add a patient name, exact instruction and supported language.' });
  if (name === record.name && instruction === record.instruction && language === record.language) return res.status(400).json({ error: 'Make at least one change before saving this revision.' });
  const hadActiveShare = Boolean(record.token && shareActive(record));
  record.versions ||= [];
  if (record.status === 'confirmed' && record.confirmedAt && !record.versions.some((version) => version.status === 'approved' && version.approvedAt === record.confirmedAt)) {
    record.versions.push({ version: record.versions.length + 1, name: record.name, instruction: record.instruction, language: record.language, status: 'approved', clinician: record.clinician, approvedAt: record.confirmedAt });
  }
  const revision = record.versions.length + 1;
  const createdAt = new Date().toISOString();
  const caregiverGrantsRevoked = workflows.caregiverGrants.filter((grant) => grant.recordId === record.id && !grant.revokedAt).length;
  workflows.caregiverGrants.filter((grant) => grant.recordId === record.id && !grant.revokedAt).forEach((grant) => { grant.revokedAt = createdAt; });
  record.name = name;
  record.instruction = instruction;
  record.language = language;
  record.languageName = languageNames[language];
  record.status = 'entered';
  record.clinician = null;
  record.confirmedAt = null;
  record.token = null;
  record.expiresAt = null;
  record.revokedAt = hadActiveShare ? createdAt : record.revokedAt || null;
  record.versions.push({ version: revision, name, instruction, language, status: 'draft', createdAt });
  const reminder = workflows.reminders.find((item) => item.recordId === record.id && item.enabled);
  if (reminder) { reminder.enabled = false; reminder.updatedAt = createdAt; }
  await persist();
  if (reminder || caregiverGrantsRevoked) await persistWorkflows();
  await audit('instruction.revised', record.id, { version: revision, priorShareRevoked: hadActiveShare, caregiverGrantsRevoked, reminderPaused: Boolean(reminder) });
  res.set('Cache-Control', 'no-store').json({ record: publicRecord(record), revision, requiresApproval: true, priorShareRevoked: hadActiveShare, caregiverGrantsRevoked });
});

app.post('/api/clinic/records/:id/confirm', async (req, res) => {
  if (supabaseDataEnabled()) {
    if (!clean(req.body?.clinician, 80)) return res.status(400).json({ error: 'Enter the reviewing clinician name.' });
    try {
      const versionId = await approveClinicInstruction(req, req.params.id);
      await audit('instruction.approved', req.params.id, { versionId });
      const data = await listClinicData(req);
      const record = data.records.find((item) => item.id === req.params.id);
      return record ? res.set('Cache-Control', 'no-store').json({ record }) : res.status(404).json({ error: 'Instruction record not found in this clinic.' });
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Instruction approval could not be saved: ${error.message}` }); }
  }
  const record = records.find((r) => r.id === req.params.id);
  if (!record) return res.status(404).json({ error: 'Instruction record not found.' });
  if (record.status === 'clarification-required') return res.status(409).json({ error: 'This instruction needs clarification before it can be confirmed.' });
  if (!clean(req.body?.clinician, 80)) return res.status(400).json({ error: 'Enter the reviewing clinician name.' });
  record.status = 'confirmed';
  record.clinician = clean(req.body.clinician, 80);
  record.confirmedAt = new Date().toISOString();
  record.token ||= crypto.randomBytes(24).toString('base64url');
  record.expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  record.revokedAt = null;
  record.versions ||= [];
  const draftVersion = [...record.versions].reverse().find((version) => version.status === 'draft');
  if (draftVersion) Object.assign(draftVersion, { status: 'approved', name: record.name, instruction: record.instruction, language: record.language, clinician: record.clinician, approvedAt: record.confirmedAt });
  else record.versions.push({ version: record.versions.length + 1, name: record.name, instruction: record.instruction, language: record.language, status: 'approved', clinician: record.clinician, approvedAt: record.confirmedAt });
  await persist();
  await audit('instruction.approved', record.id, { version: record.versions.length });
  res.json({ record: publicRecord(record) });
});

app.post('/api/clinic/records/:id/revoke', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      const revokedShares = await revokePatientShares(req, req.params.id);
      await audit('patient_share.revoked', req.params.id, { revokedShares });
      return res.set('Cache-Control', 'no-store').json({ ok: true, revokedShares });
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Patient access could not be revoked: ${error.message}` }); }
  }
  const record = records.find((r) => r.id === req.params.id);
  if (!record || !record.token) return res.status(404).json({ error: 'There is no active patient share for this instruction.' });
  record.revokedAt = new Date().toISOString();
  await persist();
  await audit('patient_share.revoked', record.id);
  res.json({ record: publicRecord(record) });
});

app.post('/api/clinic/records/:id/share', async (req, res) => {
  if (!supabaseDataEnabled()) return res.status(404).json({ error: 'This share endpoint is only used with Supabase clinic data.' });
  try {
    const share = await createPatientShare(req, req.params.id);
    await audit('patient_share.created', req.params.id, { expiresAt: share.expiresAt });
    res.status(201).set('Cache-Control', 'no-store').json(share);
  } catch (error) { res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Patient link could not be created: ${error.message}` }); }
});

app.get('/api/patient/:token', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      const record = await getSharedPatientInstruction(req.params.token);
      if (!record) return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked. Please contact your clinic.' });
      return res.set('Cache-Control', 'no-store').json({ record });
    } catch { return res.status(503).json({ error: 'Patient instructions could not be loaded. Please try again or contact your clinic.' }); }
  }
  const record = records.find((r) => r.token === req.params.token);
  if (!record || !shareActive(record)) return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked. Please contact your clinic.' });
  if (record.status !== 'confirmed') return res.status(403).json({ error: 'These instructions are not confirmed yet. Please contact your clinic.' });
  res.set('Cache-Control', 'no-store');
  res.json({ record: { id: record.id, name: record.name, language: record.language, languageName: record.languageName, date: record.date, instruction: record.instruction, status: record.status, scenario: record.scenario || null } });
});

app.post('/api/patient/:token/voice-answer', async (req, res) => {
  const question = clean(req.body?.question, 600);
  if (question.length < 3) return res.status(400).set('Cache-Control', 'no-store').json({ error: 'Say or type a short question first.' });
  if (req.body?.consent !== true) return res.status(400).set('Cache-Control', 'no-store').json({ error: 'Consent is required before sending your question and clinic instruction to the configured AI provider.' });
  let record;
  if (supabaseDataEnabled()) {
    try { record = await getSharedPatientInstruction(req.params.token); }
    catch { return res.status(404).set('Cache-Control', 'no-store').json({ error: 'This patient link is invalid, expired, or revoked.' }); }
  } else {
    const localRecord = records.find((item) => item.token === req.params.token && item.status === 'confirmed' && shareActive(item));
    if (localRecord) record = { instruction: localRecord.instruction };
  }
  if (!record?.instruction) return res.status(404).set('Cache-Control', 'no-store').json({ error: 'This patient link is invalid, expired, or revoked.' });
  if (!providerAvailability().extraction) return res.status(503).set('Cache-Control', 'no-store').json({ error: 'The voice AI is not configured yet. You can send this question to your clinic instead.' });
  try {
    const result = await answerPatientQuestion(question, record.instruction);
    if (result.status !== 'answered') return res.set('Cache-Control', 'no-store').json({ status: 'needs-clinic', message: 'I could not find an exact answer in the clinic-approved instruction. Please ask your clinic.' });
    return res.set('Cache-Control', 'no-store').json({ status: 'answered', answer: result.quote, sourceQuote: result.quote });
  } catch {
    return res.status(502).set('Cache-Control', 'no-store').json({ error: 'The AI service is temporarily unavailable. No answer was generated. Please retry later or ask your clinic.' });
  }
});

app.get('/api/qr/:id', async (req, res) => {
  if (supabaseDataEnabled()) return res.status(404).json({ error: 'Create the patient link through the clinic share action.' });
  const record = records.find((r) => r.id === req.params.id);
  if (!record || record.status !== 'confirmed' || !shareActive(record)) return res.status(404).json({ error: 'Confirm this instruction and create an active patient share before creating a QR code.' });
  const base = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
  const url = new URL(`/p/${record.token}`, base).toString();
  try { res.set('Cache-Control', 'no-store').json({ url, qr: await QRCode.toDataURL(url, { width: 240, margin: 1, color: { dark: '#173d37', light: '#ffffff' } }) }); }
  catch { res.status(500).json({ error: 'The QR code could not be created.' }); }
});

app.post('/api/patient/:token/teach-back', async (req, res) => {
  if (supabaseDataEnabled()) {
    const answer = clean(req.body?.answer, 500);
    if (!answer) return res.status(400).json({ error: 'Say or type what you understood before sending it to your clinic.' });
    try {
      await createPatientTeachback(req.params.token, answer, req.body?.inputMethod === 'voice' ? 'voice' : 'typed');
      return res.status(201).set('Cache-Control', 'no-store').json({ outcome: 'sent-for-review', message: 'Your explanation was sent to your clinic for a person to review. CareRecall has not judged it as right or wrong.' });
    } catch { return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' }); }
  }
  const record = records.find((r) => r.token === req.params.token && r.status === 'confirmed' && shareActive(r));
  if (!record) return res.status(404).json({ error: 'The confirmed instruction is unavailable. Please contact your clinic.' });
  const answer = clean(req.body?.answer, 500);
  if (!answer) return res.status(400).json({ error: 'Say or type what you understood before sending it to your clinic.' });
  if (!['understood', 'clarify', 'unclear'].includes(record.scenario)) {
    const item = { id: crypto.randomUUID(), recordId: record.id, patientLabel: record.name, answer, status: 'open', response: null, createdAt: new Date().toISOString(), answeredAt: null };
    workflows.teachbacks.unshift(item);
    await persistWorkflows();
    await audit('teachback.submitted', item.id, { recordId: record.id });
    return res.status(201).json({ outcome: 'sent-for-review', message: 'Your explanation was sent to your clinic for a person to review. CareRecall has not judged it as right or wrong.' });
  }
  const outcome = assessResponse(record.instruction, answer);
  res.json({ outcome, instruction: record.instruction, method: 'rule-based-demo', message: outcome === 'understood' ? 'Your answer appears consistent with the confirmed instruction.' : outcome === 'needs-clarification' ? 'Your answer may differ from the confirmed instruction. Listen again, then ask your clinic if you are unsure.' : 'I could not clearly check that answer. Please try again, or contact your clinic.' });
});

app.get('/api/patient/:token/teach-backs', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      const rows = await getPatientTeachbacks(req.params.token);
      return res.set('Cache-Control', 'no-store').json({ responses: rows.map((item) => ({ id: item.id, status: item.status === 'reviewed' ? 'answered' : 'open', response: item.clinician_response, createdAt: item.created_at, answeredAt: item.reviewed_at })) });
    } catch { return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' }); }
  }
  const record = records.find((r) => r.token === req.params.token && r.status === 'confirmed' && shareActive(r));
  if (!record) return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' });
  res.set('Cache-Control', 'no-store').json({ responses: workflows.teachbacks.filter((item) => item.recordId === record.id).map(({ id, status, response, createdAt, answeredAt }) => ({ id, status, response, createdAt, answeredAt })) });
});

app.patch('/api/clinic/teach-backs/:id', async (req, res) => {
  if (supabaseDataEnabled()) {
    const response = clean(req.body?.response, 1200);
    if (response.length < 3) return res.status(400).json({ error: 'Enter a response approved by the clinic.' });
    try {
      const saved = await reviewClinicTeachback(req, req.params.id, response);
      await audit('teachback.reviewed', req.params.id);
      return res.set('Cache-Control', 'no-store').json({ response: { status: saved.status, answeredAt: saved.reviewed_at } });
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Teach-Back review could not be saved: ${error.message}` }); }
  }
  const item = workflows.teachbacks.find((entry) => entry.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Teach-back response not found.' });
  const response = clean(req.body?.response, 1200);
  if (response.length < 3) return res.status(400).json({ error: 'Enter a response approved by the clinic.' });
  item.response = response; item.status = 'answered'; item.answeredAt = new Date().toISOString();
  await persistWorkflows(); await audit('teachback.reviewed', item.id);
  res.json({ response: { status: item.status, answeredAt: item.answeredAt } });
});

app.post('/api/patient/:token/clarifications', async (req, res) => {
  if (supabaseDataEnabled()) {
    const question = clean(req.body?.question, 1200);
    if (question.length < 3) return res.status(400).json({ error: 'Please enter a question for your clinic.' });
    try {
      const result = await createPatientClarification(req.params.token, question);
      return res.status(201).set('Cache-Control', 'no-store').json({ request: { id: result, status: 'open', createdAt: new Date().toISOString() } });
    } catch { return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' }); }
  }
  const record = records.find((r) => r.token === req.params.token && r.status === 'confirmed' && shareActive(r));
  if (!record) return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' });
  const question = clean(req.body?.question, 1200);
  if (question.length < 3) return res.status(400).json({ error: 'Please enter a question for your clinic.' });
  const item = { id: crypto.randomUUID(), recordId: record.id, patientLabel: record.name, question, status: 'open', response: null, createdAt: new Date().toISOString(), answeredAt: null };
  workflows.clarifications.unshift(item);
  await persistWorkflows();
  await audit('clarification.created', item.id, { recordId: record.id });
  res.status(201).json({ request: { id: item.id, status: item.status, createdAt: item.createdAt } });
});

app.patch('/api/clinic/clarifications/:id', async (req, res) => {
  if (supabaseDataEnabled()) {
    const response = clean(req.body?.response, 1200);
    if (response.length < 3) return res.status(400).json({ error: 'Enter a response from the clinic.' });
    try {
      const saved = await answerClinicClarification(req, req.params.id, response);
      await audit('clarification.answered', req.params.id);
      return res.set('Cache-Control', 'no-store').json({ request: { id: saved.id, status: saved.status, answeredAt: saved.answered_at } });
    } catch (error) { return res.status(error.status && error.status < 500 ? error.status : 502).json({ error: `Clinic reply could not be saved: ${error.message}` }); }
  }
  const item = workflows.clarifications.find((entry) => entry.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Clarification request not found.' });
  const response = clean(req.body?.response, 1200);
  if (response.length < 3) return res.status(400).json({ error: 'Enter a response from the clinic.' });
  item.response = response;
  item.status = 'answered';
  item.answeredAt = new Date().toISOString();
  await persistWorkflows();
  await audit('clarification.answered', item.id);
  res.json({ request: item });
});

app.get('/api/patient/:token/clarifications', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      const rows = await getPatientClarifications(req.params.token);
      return res.set('Cache-Control', 'no-store').json({ requests: rows.map((item) => ({ id: item.id, question: item.question, status: ['answered', 'closed'].includes(item.status) ? 'answered' : 'open', response: item.clinician_response, createdAt: item.created_at, answeredAt: item.answered_at })) });
    } catch { return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' }); }
  }
  const record = records.find((r) => r.token === req.params.token && r.status === 'confirmed' && shareActive(r));
  if (!record) return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' });
  res.set('Cache-Control', 'no-store');
  res.json({ requests: workflows.clarifications.filter((item) => item.recordId === record.id).map(({ id, question, status, response, createdAt, answeredAt }) => ({ id, question, status, response, createdAt, answeredAt })) });
});

const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');
const grantActive = (grant) => !grant.revokedAt && new Date(grant.expiresAt).getTime() > Date.now();

app.post('/api/patient/:token/caregivers', async (req, res) => {
  if (supabaseDataEnabled()) {
    const label = clean(req.body?.label, 80);
    if (req.body?.consent !== true || label.length < 2) return res.status(400).json({ error: 'Confirm consent and enter the caregiver’s name or relationship.' });
    try {
      const row = await createPatientCaregiver(req.params.token, label, true);
      if (!row?.token) return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' });
      return res.status(201).set('Cache-Control', 'no-store').json({ grant: { id: row.id, label: row.label, expiresAt: row.expires_at, accessUrl: `/c/${row.token}` } });
    } catch { return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' }); }
  }
  const record = records.find((r) => r.token === req.params.token && r.status === 'confirmed' && shareActive(r));
  if (!record) return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' });
  const label = clean(req.body?.label, 80);
  if (req.body?.consent !== true || label.length < 2) return res.status(400).json({ error: 'Confirm consent and enter the caregiver’s name or relationship.' });
  const accessToken = crypto.randomBytes(32).toString('base64url');
  const grant = { id: crypto.randomUUID(), recordId: record.id, label, tokenHash: tokenHash(accessToken), expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(), revokedAt: null, consentedAt: new Date().toISOString(), createdAt: new Date().toISOString(), readOnly: true };
  workflows.caregiverGrants.unshift(grant);
  await persistWorkflows();
  await audit('caregiver.grant.created', grant.id, { recordId: record.id });
  res.status(201).json({ grant: { id: grant.id, label: grant.label, expiresAt: grant.expiresAt, accessUrl: `/c/${accessToken}` } });
});

app.get('/api/patient/:token/caregivers', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      const rows = await getPatientCaregivers(req.params.token);
      return res.set('Cache-Control', 'no-store').json({ grants: rows.map((item) => ({ id: item.id, label: item.label, expiresAt: item.expires_at, revokedAt: item.revoked_at, readOnly: item.read_only, active: item.active })) });
    } catch { return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' }); }
  }
  const record = records.find((r) => r.token === req.params.token && r.status === 'confirmed' && shareActive(r));
  if (!record) return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' });
  res.set('Cache-Control', 'no-store');
  res.json({ grants: workflows.caregiverGrants.filter((grant) => grant.recordId === record.id).map(({ id, label, expiresAt, revokedAt, readOnly }) => ({ id, label, expiresAt, revokedAt, readOnly, active: grantActive({ expiresAt, revokedAt }) })) });
});

app.post('/api/patient/:token/caregivers/:grantId/revoke', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      if (!await revokePatientCaregiver(req.params.token, req.params.grantId)) return res.status(404).json({ error: 'Caregiver access not found.' });
      return res.set('Cache-Control', 'no-store').json({ ok: true });
    } catch { return res.status(404).json({ error: 'Caregiver access was not found or this patient link is unavailable.' }); }
  }
  const record = records.find((r) => r.token === req.params.token && r.status === 'confirmed' && shareActive(r));
  if (!record) return res.status(404).json({ error: 'This patient link is invalid, expired, or revoked.' });
  const grant = workflows.caregiverGrants.find((item) => item.id === req.params.grantId && item.recordId === record.id);
  if (!grant) return res.status(404).json({ error: 'Caregiver access not found.' });
  grant.revokedAt = new Date().toISOString();
  await persistWorkflows();
  await audit('caregiver.grant.revoked', grant.id, { recordId: record.id });
  res.json({ ok: true });
});

app.get('/api/caregiver/:token', async (req, res) => {
  if (supabaseDataEnabled()) {
    try {
      const shared = await getSharedCaregiverInstruction(req.params.token);
      if (!shared) return res.status(404).json({ error: 'Caregiver link is invalid, expired, or revoked.' });
      return res.set('Cache-Control', 'no-store').json(shared);
    } catch { return res.status(404).json({ error: 'Caregiver link is invalid, expired, or revoked.' }); }
  }
  const presentedHash = tokenHash(req.params.token);
  const grant = workflows.caregiverGrants.find((item) => item.tokenHash === presentedHash && grantActive(item));
  if (!grant) return res.status(404).json({ error: 'Caregiver link is invalid, expired, or revoked.' });
  const record = records.find((item) => item.id === grant.recordId && item.status === 'confirmed' && shareActive(item));
  if (!record) return res.status(404).json({ error: 'The clinic instructions are unavailable. Please contact the patient or clinic.' });
  res.set('Cache-Control', 'no-store');
  res.json({ record: { name: record.name, language: record.language, languageName: record.languageName, date: record.date, instruction: record.instruction }, grant: { label: grant.label, expiresAt: grant.expiresAt, readOnly: true } });
});

// Unknown API paths must return JSON, not the SPA fallback HTML. This makes stale
// front-end/back-end combinations diagnosable and prevents opaque JSON parse failures.
app.use('/api', (req, res) => res.status(404).json({ error: `This CareRecall server does not provide ${req.method} ${req.path}. Restart it from the current CareRecall folder.` }));

app.get('/p/:token', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/c/:token', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/scan', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('*splat', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
const server = app.listen(port, host, () => {
  const address = server.address();
  const activePort = address && typeof address === 'object' ? address.port : port;
  console.log(`CareRecall ${productionMode ? 'server' : 'local demo'} is ready on ${host}:${activePort}`);
});
server.on('error', (error) => {
  console.error(`CareRecall could not listen on ${host}:${port}: ${error.message}`);
  process.exitCode = 1;
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`CareRecall received ${signal}; closing the server gracefully.`);
  const forceClose = setTimeout(() => server.closeAllConnections(), 10_000);
  forceClose.unref();
  server.close((error) => {
    clearTimeout(forceClose);
    if (error) {
      console.error(`CareRecall shutdown completed with an error (${error.code || 'unknown'}).`);
      process.exitCode = 1;
    }
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
