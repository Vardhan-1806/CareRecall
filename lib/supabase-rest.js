import crypto from 'node:crypto';

function settings(req = null) {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, '');
  const key = process.env.SUPABASE_ANON_KEY;
  const clinicId = req?.clinicUser?.clinicId;
  if (!url || !key) throw new Error('Supabase database configuration is incomplete.');
  if (req && !clinicId) throw new Error('The signed-in user has not selected an active clinic.');
  return { url, key, clinicId };
}

export function supabaseDataEnabled() {
  return process.env.CARE_RECALL_DATA_BACKEND === 'supabase';
}

export function validateSupabaseDataConfiguration() {
  if (supabaseDataEnabled() && process.env.AUTH_MODE !== 'supabase') {
    throw new Error('CARE_RECALL_DATA_BACKEND=supabase requires AUTH_MODE=supabase.');
  }
  if (supabaseDataEnabled()) settings();
}

async function request(req, resource, { method = 'GET', body, prefer = 'return=representation' } = {}) {
  const config = settings(req);
  if (!req.supabaseAccessToken) throw new Error('A verified clinic session is required.');
  const url = new URL(`${config.url}/rest/v1/${resource}`);
  const response = await fetch(url, {
    method,
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${req.supabaseAccessToken}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof payload?.message === 'string' ? payload.message : 'Supabase rejected the database request.';
    const error = new Error(message.slice(0, 280));
    error.status = response.status;
    throw error;
  }
  return payload;
}

async function rpc(req, functionName, args) {
  return request(req, `rpc/${functionName}`, { method: 'POST', body: args });
}

async function publicRpc(functionName, args) {
  const config = settings();
  const response = await fetch(`${config.url}/rest/v1/rpc/${functionName}`, {
    method: 'POST',
    headers: { apikey: config.key, Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof payload?.message === 'string' ? payload.message.slice(0, 280) : 'Supabase could not load this patient share.');
  return payload;
}

const uuidList = (values) => `(${values.map((value) => String(value).replace(/[^0-9a-f-]/gi, '')).join(',')})`;

function asList(rows, fallback = []) { return Array.isArray(rows) ? rows : fallback; }

export async function listClinicData(req) {
  const config = settings(req);
  const clinic = `eq.${config.clinicId}`;
  const instructions = asList(await request(req, `instructions?select=id,patient_id,status,current_version,created_at,updated_at&clinic_id=${encodeURIComponent(clinic)}&order=created_at.desc`));
  if (!instructions.length) return { records: [], clarifications: [], teachbacks: [] };
  const instructionIds = instructions.map((row) => row.id);
  const patientIds = [...new Set(instructions.map((row) => row.patient_id))];
  const instructionFilter = encodeURIComponent(`in.${uuidList(instructionIds)}`);
  const patientFilter = encodeURIComponent(`in.${uuidList(patientIds)}`);
  const [patients, versions, approvals, shares, clarifications, teachbacks] = await Promise.all([
    request(req, `patients?select=id,display_name,preferred_language,created_at&clinic_id=${encodeURIComponent(clinic)}&id=${patientFilter}`),
    request(req, `instruction_versions?select=id,instruction_id,version,patient_display_name,exact_wording,language,created_at&clinic_id=${encodeURIComponent(clinic)}&instruction_id=${instructionFilter}&order=version.asc`),
    request(req, `instruction_approvals?select=instruction_id,version_id,clinician_id,approved_at&clinic_id=${encodeURIComponent(clinic)}&instruction_id=${instructionFilter}`),
    request(req, `patient_shares?select=id,instruction_id,version_id,expires_at,revoked_at&clinic_id=${encodeURIComponent(clinic)}&instruction_id=${instructionFilter}&order=created_at.desc`),
    request(req, `clarification_requests?select=id,patient_id,instruction_id,question,status,clinician_response,created_at,answered_at&clinic_id=${encodeURIComponent(clinic)}&instruction_id=${instructionFilter}&order=created_at.desc`),
    request(req, `teachback_responses?select=id,patient_id,instruction_id,response_text,status,clinician_response,created_at,reviewed_at&clinic_id=${encodeURIComponent(clinic)}&instruction_id=${instructionFilter}&order=created_at.desc`),
  ]);
  const patientMap = new Map(asList(patients).map((item) => [item.id, item]));
  const versionsByInstruction = new Map();
  for (const version of asList(versions)) versionsByInstruction.set(version.instruction_id, [...(versionsByInstruction.get(version.instruction_id) || []), version]);
  const approvalsByVersion = new Map(asList(approvals).map((item) => [item.version_id, item]));
  const shareByInstruction = new Map();
  for (const share of asList(shares)) if (!shareByInstruction.has(share.instruction_id)) shareByInstruction.set(share.instruction_id, share);
  const records = instructions.map((instruction) => {
    const patient = patientMap.get(instruction.patient_id) || {};
    const history = versionsByInstruction.get(instruction.id) || [];
    const current = history.find((version) => version.version === instruction.current_version);
    const approval = current && approvalsByVersion.get(current.id);
    const share = shareByInstruction.get(instruction.id);
    const confirmed = instruction.status === 'approved' && Boolean(approval);
    const currentName = current?.patient_display_name || patient.display_name || '';
    return {
      id: instruction.id,
      name: currentName,
      instruction: current?.exact_wording || '',
      language: current?.language || patient.preferred_language || 'en-IN',
      languageName: ({ 'en-IN': 'English', 'hi-IN': 'Hindi', 'te-IN': 'Telugu' })[current?.language || patient.preferred_language] || 'English',
      date: String(instruction.created_at || '').slice(0, 10),
      status: confirmed ? 'confirmed' : instruction.status === 'revoked' ? 'entered' : 'entered',
      clinician: approval?.clinician_id || null,
      confirmedAt: approval?.approved_at || null,
      accessUrl: null,
      expiresAt: share?.expires_at || null,
      revokedAt: share?.revoked_at || null,
      _approved: confirmed,
      _patientId: instruction.patient_id,
      _currentVersionId: current?.id || null,
      versions: history.map((version) => {
        const versionApproval = approvalsByVersion.get(version.id);
        return { version: version.version, name: version.patient_display_name || currentName, instruction: version.exact_wording, language: version.language, status: versionApproval ? 'approved' : 'draft', clinician: versionApproval?.clinician_id || null, approvedAt: versionApproval?.approved_at || null, createdAt: version.created_at };
      }),
    };
  });
  const labelByPatient = new Map(asList(patients).map((item) => [item.id, item.display_name]));
  const mappedClarifications = asList(clarifications).map((item) => ({ id: item.id, recordId: item.instruction_id, patientLabel: labelByPatient.get(item.patient_id) || 'Patient', question: item.question, status: ['answered', 'closed'].includes(item.status) ? 'answered' : 'open', response: item.clinician_response, createdAt: item.created_at, answeredAt: item.answered_at }));
  const mappedTeachbacks = asList(teachbacks).map((item) => ({ id: item.id, recordId: item.instruction_id, patientLabel: labelByPatient.get(item.patient_id) || 'Patient', answer: item.response_text, status: item.status === 'reviewed' ? 'answered' : 'open', response: item.clinician_response, createdAt: item.created_at, answeredAt: item.reviewed_at }));
  return { records, clarifications: mappedClarifications, teachbacks: mappedTeachbacks };
}

export async function createClinicInstruction(req, values) {
  const { clinicId } = settings(req);
  return rpc(req, 'create_care_recall_instruction', { p_clinic_id: clinicId, p_patient_name: values.name, p_language: values.language, p_exact_wording: values.instruction });
}

export async function reviseClinicInstruction(req, id, values) {
  return rpc(req, 'revise_care_recall_instruction', { p_instruction_id: id, p_patient_name: values.name, p_language: values.language, p_exact_wording: values.instruction });
}

export async function approveClinicInstruction(req, id) {
  return rpc(req, 'approve_care_recall_instruction', { p_instruction_id: id });
}

export async function createPatientShare(req, id) {
  const result = await rpc(req, 'create_care_recall_patient_share', { p_instruction_id: id, p_valid_days: 30 });
  const item = Array.isArray(result) ? result[0] : result;
  if (!item?.token || !item?.expires_at) throw new Error('The database did not return a patient share token.');
  const base = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
  const url = new URL(`/p/${item.token}`, base).toString();
  const QRCode = (await import('qrcode')).default;
  return { url, expiresAt: item.expires_at, qr: await QRCode.toDataURL(url, { width: 240, margin: 1, color: { dark: '#173d37', light: '#ffffff' } }) };
}

export async function getSharedPatientInstruction(token) {
  const result = await publicRpc('get_care_recall_patient_instruction', { p_token: token });
  const row = Array.isArray(result) ? result[0] : null;
  if (!row) return null;
  return { id: row.share_id, name: row.name, language: row.language, languageName: ({ 'en-IN': 'English', 'hi-IN': 'Hindi', 'te-IN': 'Telugu' })[row.language] || 'English', date: String(row.approved_at || '').slice(0, 10), instruction: row.wording, status: 'confirmed' };
}

export async function createPatientClarification(token, question) {
  return publicRpc('create_care_recall_clarification', { p_token: token, p_question: question });
}

async function requireActivePatientShare(token) {
  if (!await getSharedPatientInstruction(token)) throw new Error('Patient share is unavailable.');
}

export async function getPatientClarifications(token) {
  await requireActivePatientShare(token);
  return asList(await publicRpc('get_care_recall_clarifications', { p_token: token }));
}

export async function createPatientTeachback(token, responseText, inputMethod = 'typed') {
  return publicRpc('create_care_recall_teachback', { p_token: token, p_response: responseText, p_input_method: inputMethod });
}

export async function getPatientTeachbacks(token) {
  await requireActivePatientShare(token);
  return asList(await publicRpc('get_care_recall_teachbacks', { p_token: token }));
}

export async function getPatientReminder(token) {
  const rows = asList(await publicRpc('get_care_recall_reminder', { p_token: token }));
  return rows[0] ? { enabled: rows[0].enabled, time: rows[0].reminder_time } : null;
}

export async function setPatientReminder(token, enabled, time, timezone) {
  return publicRpc('set_care_recall_reminder', { p_token: token, p_enabled: enabled, p_time: time, p_timezone: timezone });
}

export async function setPatientPushSubscription(token, subscription, enabled) {
  return publicRpc('set_care_recall_push_subscription', {
    p_token: token,
    p_subscription: subscription || null,
    p_enabled: enabled,
  });
}

export async function createPatientCaregiver(token, label, consent) {
  const result = await publicRpc('create_care_recall_caregiver_grant', { p_token: token, p_label: label, p_consent: consent });
  return Array.isArray(result) ? result[0] || null : result;
}

export async function getPatientCaregivers(token) {
  await requireActivePatientShare(token);
  return asList(await publicRpc('get_care_recall_caregivers', { p_token: token }));
}

export async function revokePatientCaregiver(token, grantId) {
  return publicRpc('revoke_care_recall_caregiver_grant', { p_token: token, p_grant_id: grantId });
}

export async function getSharedCaregiverInstruction(token) {
  const result = await publicRpc('get_care_recall_caregiver_instruction', { p_token: token });
  const row = Array.isArray(result) ? result[0] : null;
  if (!row) return null;
  return { record: { name: row.name, language: row.language, languageName: ({ 'en-IN': 'English', 'hi-IN': 'Hindi', 'te-IN': 'Telugu' })[row.language] || 'English', date: String(row.approved_at || '').slice(0, 10), instruction: row.wording }, grant: { label: row.label, expiresAt: row.expires_at, readOnly: true } };
}

export async function revokePatientShares(req, id) {
  return rpc(req, 'revoke_care_recall_patient_shares', { p_instruction_id: id });
}

export async function getInstructionVersions(req, id) {
  const data = await listClinicData(req);
  const record = data.records.find((item) => item.id === id);
  if (!record) return null;
  return record.versions;
}

export async function getClinicAuditEvents(req, limit = 100) {
  const { clinicId } = settings(req);
  const rows = asList(await request(req, `audit_events?select=id,action,entity_type,entity_id,metadata,created_at&clinic_id=eq.${encodeURIComponent(clinicId)}&order=created_at.desc&limit=${Math.min(Math.max(Number(limit) || 100, 1), 100)}`));
  return rows.map((row) => ({ id: row.id, action: row.action, entityId: row.entity_id, at: row.created_at, details: row.metadata || {} }));
}

export async function listReminderDeliveries(req, limit = 100) {
  const { clinicId } = settings(req);
  const rows = asList(await request(req, `notification_deliveries?select=id,channel,scheduled_at,status,attempt_count,next_attempt_at,sent_at,failure_code,created_at&clinic_id=eq.${encodeURIComponent(clinicId)}&order=created_at.desc&limit=${Math.min(Math.max(Number(limit) || 100, 1), 100)}`));
  return rows.map((row) => ({ id: row.id, channel: row.channel, scheduledAt: row.scheduled_at, status: row.status, attempts: row.attempt_count, nextAttemptAt: row.next_attempt_at, sentAt: row.sent_at, failureCode: row.failure_code, createdAt: row.created_at }));
}

export async function saveClinicAuditEvent(req, action, entityId, details = {}) {
  const { clinicId } = settings(req);
  const entityType = String(action).split('.')[0].slice(0, 80) || 'unknown';
  await request(req, 'audit_events', { method: 'POST', body: { clinic_id: clinicId, actor_id: req.clinicUser?.id || null, action: String(action).slice(0, 100), entity_type: entityType, entity_id: String(entityId).slice(0, 120), metadata: details } });
}

export async function answerClinicClarification(req, id, responseText) {
  const { clinicId } = settings(req);
  const rows = await request(req, `clarification_requests?id=eq.${encodeURIComponent(id)}&clinic_id=eq.${encodeURIComponent(clinicId)}`, { method: 'PATCH', body: { status: 'answered', clinician_response: responseText, answered_at: new Date().toISOString() } });
  if (!Array.isArray(rows) || !rows.length) throw new Error('Clarification request was not found in this clinic.');
  return rows[0];
}

export async function reviewClinicTeachback(req, id, responseText) {
  const { clinicId } = settings(req);
  const rows = await request(req, `teachback_responses?id=eq.${encodeURIComponent(id)}&clinic_id=eq.${encodeURIComponent(clinicId)}`, { method: 'PATCH', body: { status: 'reviewed', clinician_response: responseText, reviewed_by: req.clinicUser?.id || null, reviewed_at: new Date().toISOString() } });
  if (!Array.isArray(rows) || !rows.length) throw new Error('Teach-Back response was not found in this clinic.');
  return rows[0];
}

export async function getSupabaseRecordForDocument(req, id) {
  const data = await listClinicData(req);
  return data.records.find((item) => item.id === id) || null;
}

export async function listSupabaseDocuments(req) {
  const { clinicId } = settings(req);
  const rows = asList(await request(req, `source_documents?select=id,patient_id,filename,media_type,byte_size,sha256,ocr_status,ocr_confidence,ocr_text,extraction_draft,created_at&clinic_id=eq.${encodeURIComponent(clinicId)}&deleted_at=is.null&order=created_at.desc`));
  return rows.map((row) => ({ id: row.id, recordId: row.patient_id, filename: row.filename || 'source document', mediaType: row.media_type, byteSize: row.byte_size, sha256: row.sha256, ocrStatus: row.ocr_status, ocrConfidence: row.ocr_confidence, ocrText: row.ocr_text || '', extraction: row.extraction_draft, createdAt: row.created_at }));
}

async function storageRequest(req, method, objectPath, body, contentType, signed = false) {
  const config = settings(req);
  if (!req.supabaseAccessToken) throw new Error('A verified clinic session is required.');
  const suffix = objectPath.split('/').map(encodeURIComponent).join('/');
  const route = signed ? 'object/sign' : 'object';
  const url = new URL(`${config.url}/storage/v1/${route}/care-recall-private/${suffix}`);
  const response = await fetch(url, {
    method,
    headers: { apikey: config.key, Authorization: `Bearer ${req.supabaseAccessToken}`, ...(contentType ? { 'Content-Type': contentType } : { 'Content-Type': 'application/json' }), ...(method === 'POST' && contentType ? { 'x-upsert': 'false' } : {}) },
    ...(body !== undefined ? { body } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(typeof payload?.message === 'string' ? payload.message.slice(0, 280) : 'Supabase Storage rejected the request.');
    error.status = response.status;
    throw error;
  }
  return payload;
}

export async function storeSupabaseDocument(req, document, buffer) {
  const config = settings(req);
  const record = await getSupabaseRecordForDocument(req, document.recordId);
  if (!record?._patientId) throw new Error('Choose an instruction record in this clinic.');
  const extension = ({ 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' })[document.mediaType];
  if (!extension) throw new Error('Unsupported source document type.');
  const objectPath = `${config.clinicId}/${record._patientId}/${document.id}.${extension}`;
  await storageRequest(req, 'POST', objectPath, buffer, document.mediaType);
  try {
    const rows = await request(req, 'source_documents', { method: 'POST', body: {
      id: document.id, clinic_id: config.clinicId, patient_id: record._patientId, filename: document.filename,
      storage_path: objectPath, media_type: document.mediaType, byte_size: document.byteSize,
      sha256: document.sha256, ocr_status: document.ocrStatus, ocr_confidence: document.ocrConfidence,
      ocr_text: document.ocrText, extraction_draft: document.extraction, created_by: req.clinicUser.id,
    } });
    return Array.isArray(rows) ? rows[0] : rows;
  } catch (error) {
    try { await storageRequest(req, 'DELETE', objectPath); } catch { /* The private object remains inaccessible outside this clinic. */ }
    throw error;
  }
}

export async function updateSupabaseDocument(req, id, values) {
  const { clinicId } = settings(req);
  const rows = await request(req, `source_documents?id=eq.${encodeURIComponent(id)}&clinic_id=eq.${encodeURIComponent(clinicId)}&deleted_at=is.null`, { method: 'PATCH', body: values });
  if (!Array.isArray(rows) || !rows.length) throw new Error('Source document was not found in this clinic.');
  return rows[0];
}

export async function getSupabaseDocument(req, id) {
  const { clinicId } = settings(req);
  const rows = asList(await request(req, `source_documents?select=id,storage_path,media_type,ocr_status,ocr_text,extraction_draft&clinic_id=eq.${encodeURIComponent(clinicId)}&id=eq.${encodeURIComponent(id)}&deleted_at=is.null`));
  return rows[0] || null;
}

export async function getSupabaseDocumentSignedUrl(req, id) {
  const document = await getSupabaseDocument(req, id);
  if (!document) return null;
  const result = await storageRequest(req, 'POST', document.storage_path, JSON.stringify({ expiresIn: 60 }), 'application/json', true);
  const signed = result?.signedURL || result?.signedUrl;
  if (!signed) return null;
  if (/^https?:\/\//i.test(signed)) return signed;
  const normalized = signed.startsWith('/storage/v1/') ? signed : signed.startsWith('/') ? `/storage/v1${signed}` : `/storage/v1/${signed}`;
  return new URL(normalized, settings(req).url).toString();
}

export function hashAccessToken(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
