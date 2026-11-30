import crypto from 'node:crypto';

const COOKIE_NAME = 'carerecall_session';
const COOKIE_TTL_SECONDS = 60 * 60 * 8;

function config() {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const sessionSecret = process.env.SESSION_SECRET;
  if (!url || !anonKey || !sessionSecret) return null;
  if (sessionSecret.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters.');
  return { url, anonKey, key: crypto.createHash('sha256').update(sessionSecret).digest() };
}

export function authEnabled() { return process.env.AUTH_MODE === 'supabase'; }
export function validateAuthConfiguration() {
  if (authEnabled() && !config()) throw new Error('Supabase auth mode requires SUPABASE_URL, SUPABASE_ANON_KEY and SESSION_SECRET.');
}

function cookieOptions() {
  const secure = process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production';
  return `Path=/api; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_TTL_SECONDS}${secure ? '; Secure' : ''}`;
}
function expectedOrigin(req) {
  try { return process.env.APP_BASE_URL ? new URL(process.env.APP_BASE_URL).origin : `${req.protocol}://${req.get('host')}`; }
  catch { return `${req.protocol}://${req.get('host')}`; }
}
function seal(payload, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}
function unseal(value, key) {
  try {
    const data = Buffer.from(value, 'base64url');
    if (data.length < 29) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString());
  } catch { return null; }
}
function readCookie(req) {
  const pair = String(req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`));
  return pair ? decodeURIComponent(pair.slice(COOKIE_NAME.length + 1)) : null;
}
function writeCookie(res, session, key) { res.setHeader('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(seal(session, key))}; ${cookieOptions()}`); }
export function clearAuthCookie(res) {
  const secure = process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production';
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/api; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`);
}

async function authRequest(url, method, key, accessToken, body) {
  const response = await fetch(url, { method, headers: { apikey: key, ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(8000) });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}
function setSession(res, settings, authPayload, userId, selectedClinicId = null) {
  const expiresIn = Math.min(Number(authPayload.expires_in) || 3600, COOKIE_TTL_SECONDS);
  writeCookie(res, { accessToken: authPayload.access_token, refreshToken: authPayload.refresh_token, expiresAt: Date.now() + expiresIn * 1000, userId, selectedClinicId }, settings.key);
}
function validOrigin(req) { const origin = req.get('origin'); return !origin || origin === expectedOrigin(req); }

export async function signUp(req, res) {
  const settings = config();
  if (!settings) return res.status(503).json({ error: 'Supabase authentication is not configured.' });
  if (!validOrigin(req)) return res.status(403).json({ error: 'Cross-origin sign-up requests are not allowed.' });
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10 || password.length > 1024) return res.status(400).json({ error: 'Enter a valid email and a password with at least 10 characters.' });
  try {
    const { response, payload } = await authRequest(`${settings.url}/auth/v1/signup`, 'POST', settings.anonKey, null, { email, password });
    if (!response.ok) return res.status(response.status === 422 ? 409 : 400).json({ error: 'Could not create this account. Check the email and password or try signing in.' });
    if (payload.access_token && payload.refresh_token && payload.user?.id) {
      setSession(res, settings, payload, payload.user.id);
      return res.set('Cache-Control', 'no-store').json({ user: { id: payload.user.id, email: payload.user.email }, needsClinic: true });
    }
    return res.set('Cache-Control', 'no-store').json({ needsEmailConfirmation: true });
  } catch (error) { return res.status(502).json({ error: error.name === 'TimeoutError' ? 'Authentication service timed out. Try again.' : 'Could not reach the authentication service.' }); }
}

export async function signIn(req, res) {
  const settings = config();
  if (!settings) return res.status(503).json({ error: 'Supabase authentication is not configured.' });
  if (!validOrigin(req)) return res.status(403).json({ error: 'Cross-origin sign-in requests are not allowed.' });
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password || password.length > 1024) return res.status(400).json({ error: 'Enter your email and password.' });
  try {
    const { response, payload } = await authRequest(`${settings.url}/auth/v1/token?grant_type=password`, 'POST', settings.anonKey, null, { email, password });
    if (!response.ok || !payload.access_token || !payload.refresh_token || !payload.user?.id) return res.status(401).json({ error: 'Sign-in failed. Check your email and password.' });
    const { memberships, error } = await loadMemberships(settings, payload.access_token);
    if (error) return res.status(502).json({ error: 'Clinic memberships could not be loaded. Try again.' });
    setSession(res, settings, payload, payload.user.id, memberships[0]?.clinicId || null);
    res.set('Cache-Control', 'no-store').json({ user: { id: payload.user.id, email: payload.user.email, role: memberships[0]?.role || null, clinicId: memberships[0]?.clinicId || null }, clinics: memberships.map(({ clinicId, name, role }) => ({ id: clinicId, name, role })) });
  } catch (error) { res.status(502).json({ error: error.name === 'TimeoutError' ? 'Authentication service timed out. Try again.' : 'Could not reach the authentication service.' }); }
}

export async function requestPasswordRecovery(req, res) {
  const settings = config();
  if (!settings) return res.status(503).json({ error: 'Supabase authentication is not configured.' });
  if (!validOrigin(req)) return res.status(403).json({ error: 'Cross-origin password recovery requests are not allowed.' });
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter the email address for your account.' });
  try {
    // An explicit marker keeps password recovery distinct from normal email
    // confirmation even when the Auth callback arrives without a `type` value.
    const redirectTo = `${expectedOrigin(req)}/?auth=recovery`;
    const url = new URL(`${settings.url}/auth/v1/recover`);
    url.searchParams.set('redirect_to', redirectTo);
    const { response } = await authRequest(url.toString(), 'POST', settings.anonKey, null, { email });
    // Keep the response the same for known and unknown accounts.
    if (response.ok || response.status === 429) return res.set('Cache-Control', 'no-store').json({ ok: true });
    return res.status(502).json({ error: 'Could not request a password reset. Check the Supabase Auth redirect settings and try again.' });
  } catch (error) {
    return res.status(502).json({ error: error.name === 'TimeoutError' ? 'Password reset request timed out. Try again.' : 'Could not reach the authentication service.' });
  }
}

export async function completePasswordRecovery(req, res) {
  const settings = config();
  if (!settings) return res.status(503).json({ error: 'Supabase authentication is not configured.' });
  if (!validOrigin(req)) return res.status(403).json({ error: 'Cross-origin password changes are not allowed.' });
  const accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[A-Za-z0-9._~-]{40,4096}$/.test(accessToken) || password.length < 10 || password.length > 1024) {
    return res.status(400).json({ error: 'Use the password reset link from your email and enter a new password with at least 10 characters.' });
  }
  try {
    const { response } = await authRequest(`${settings.url}/auth/v1/user`, 'PUT', settings.anonKey, accessToken, { password });
    if (!response.ok) return res.status(400).json({ error: 'That password reset link is invalid or expired. Request a new one and try again.' });
    return res.set('Cache-Control', 'no-store').json({ ok: true });
  } catch (error) {
    return res.status(502).json({ error: error.name === 'TimeoutError' ? 'Password update timed out. Request a new reset link if it keeps failing.' : 'Could not reach the authentication service.' });
  }
}

async function loadMemberships(settings, token) {
  const membershipsUrl = new URL(`${settings.url}/rest/v1/clinic_memberships`);
  membershipsUrl.search = new URLSearchParams({ select: 'clinic_id,role', active: 'eq.true', order: 'created_at.asc' }).toString();
  const membership = await authRequest(membershipsUrl, 'GET', settings.anonKey, token);
  if (!membership.response.ok || !Array.isArray(membership.payload)) return { memberships: [], error: true };
  if (!membership.payload.length) return { memberships: [], error: false };
  const ids = membership.payload.map((row) => row.clinic_id);
  const clinicsUrl = new URL(`${settings.url}/rest/v1/clinics`);
  clinicsUrl.search = new URLSearchParams({ select: 'id,name', id: `in.(${ids.join(',')})` }).toString();
  const clinics = await authRequest(clinicsUrl, 'GET', settings.anonKey, token);
  if (!clinics.response.ok || !Array.isArray(clinics.payload)) return { memberships: [], error: true };
  const byId = new Map(clinics.payload.map((row) => [row.id, row.name]));
  return { memberships: membership.payload.filter((row) => byId.has(row.clinic_id)).map((row) => ({ clinicId: row.clinic_id, role: row.role, name: byId.get(row.clinic_id) })), error: false };
}

export async function createClinic(req, res) {
  const settings = config();
  if (!settings) return res.status(503).json({ error: 'Supabase authentication is not configured.' });
  if (!validOrigin(req)) return res.status(403).json({ error: 'Cross-origin clinic creation is not allowed.' });
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
  if (name.length < 2) return res.status(400).json({ error: 'Enter a clinic name with at least 2 characters.' });
  try {
    const session = await authenticatedSession(req, res, settings);
    if (!session) return res.status(401).json({ error: 'Sign in before creating a clinic.' });
    // The clinic insert may have succeeded even if the browser lost the response.
    // Reuse the existing membership on retry instead of creating duplicate workspaces.
    if (session.user?.clinicId) {
      session.session.selectedClinicId = session.user.clinicId;
      writeCookie(res, session.session, settings.key);
      return res.set('Cache-Control', 'no-store').json({ clinic: { id: session.user.clinicId, name: session.user.name, role: session.user.role } });
    }
    const result = await authRequest(`${settings.url}/rest/v1/rpc/create_care_recall_clinic`, 'POST', settings.anonKey, session.accessToken, { p_name: name });
    if (!result.response.ok) return res.status(result.response.status >= 500 ? 502 : result.response.status).json({ error: result.response.status === 404 ? 'Clinic onboarding migration is not installed yet.' : 'Could not create this clinic. Try again.' });
    const clinicId = typeof result.payload === 'string' ? result.payload.replaceAll('"', '') : result.payload?.clinic_id || result.payload?.id || result.payload?.[0]?.create_care_recall_clinic;
    if (!clinicId) return res.status(502).json({ error: 'Clinic was created but its identifier was not returned.' });
    session.session.selectedClinicId = clinicId;
    writeCookie(res, session.session, settings.key);
    return res.set('Cache-Control', 'no-store').json({ clinic: { id: clinicId, name, role: 'owner' } });
  } catch { return res.status(502).json({ error: 'Could not verify the session or create the clinic.' }); }
}

export async function selectClinic(req, res) {
  const settings = config();
  if (!settings) return res.status(503).json({ error: 'Supabase authentication is not configured.' });
  if (!validOrigin(req)) return res.status(403).json({ error: 'Cross-origin clinic changes are not allowed.' });
  try {
    const result = await authenticatedSession(req, res, settings);
    if (!result) return res.status(401).json({ error: 'Sign in before changing clinics.' });
    const clinicId = typeof req.body?.clinicId === 'string' ? req.body.clinicId : '';
    const clinic = result.clinics.find((item) => item.clinicId === clinicId);
    if (!clinic) return res.status(403).json({ error: 'You are not an active member of that clinic.' });
    result.session.selectedClinicId = clinic.clinicId;
    writeCookie(res, result.session, settings.key);
    return res.set('Cache-Control', 'no-store').json({ clinic: { id: clinic.clinicId, name: clinic.name, role: clinic.role } });
  } catch { return res.status(503).json({ error: 'Clinic membership could not be verified.' }); }
}

export async function createClinicInvitation(req, res) {
  const settings = config();
  if (!settings) return res.status(503).json({ error: 'Supabase authentication is not configured.' });
  if (!validOrigin(req)) return res.status(403).json({ error: 'Cross-origin invitation requests are not allowed.' });
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '';
  const role = req.body?.role === 'clinician' ? 'clinician' : req.body?.role === 'staff' ? 'staff' : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid staff email address.' });
  if (!role) return res.status(400).json({ error: 'Choose a clinician or staff role.' });
  try {
    const session = await authenticatedSession(req, res, settings);
    if (!session?.user) return res.status(401).json({ error: 'Sign in to a clinic before inviting staff.' });
    if (session.user.role !== 'owner') return res.status(403).json({ error: 'Only a clinic owner can invite staff.' });
    const response = await authRequest(`${settings.url}/rest/v1/rpc/create_care_recall_invitation`, 'POST', settings.anonKey, session.accessToken, { p_clinic_id: session.user.clinicId, p_email: email, p_role: role });
    if (!response.response.ok) return res.status(response.response.status === 404 ? 503 : response.response.status >= 500 ? 502 : response.response.status).json({ error: response.response.status === 404 ? 'The staff invitation migration is not installed yet.' : 'Could not create this invitation. Check that the email is not already a clinic member.' });
    const invitation = Array.isArray(response.payload) ? response.payload[0] : response.payload;
    const token = invitation?.token;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,100}$/.test(token)) return res.status(502).json({ error: 'The invitation was created but no valid invite token was returned.' });
    return res.set('Cache-Control', 'no-store').json({ invitation: { email, role, expiresAt: invitation.expires_at, url: `/join/${encodeURIComponent(token)}` } });
  } catch { return res.status(503).json({ error: 'Clinic access could not be verified. Try again.' }); }
}

export async function acceptClinicInvitation(req, res) {
  const settings = config();
  if (!settings) return res.status(503).json({ error: 'Supabase authentication is not configured.' });
  if (!validOrigin(req)) return res.status(403).json({ error: 'Cross-origin invitation requests are not allowed.' });
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!/^[A-Za-z0-9_-]{40,100}$/.test(token)) return res.status(400).json({ error: 'This invitation link is invalid or incomplete.' });
  try {
    const session = await authenticatedSession(req, res, settings);
    if (!session?.account) return res.status(401).json({ error: 'Sign in with the invited email address to accept this invitation.' });
    const response = await authRequest(`${settings.url}/rest/v1/rpc/accept_care_recall_invitation`, 'POST', settings.anonKey, session.accessToken, { p_token: token });
    if (!response.response.ok) return res.status(response.response.status === 404 ? 503 : response.response.status === 401 ? 403 : response.response.status >= 500 ? 502 : 400).json({ error: response.response.status === 404 ? 'The staff invitation migration is not installed yet.' : 'This invitation is expired, already used, or belongs to a different email address.' });
    const clinicId = typeof response.payload === 'string' ? response.payload.replaceAll('"', '') : '';
    if (!/^[0-9a-f-]{36}$/i.test(clinicId)) return res.status(502).json({ error: 'Invitation was accepted, but the clinic identifier was not returned.' });
    session.session.selectedClinicId = clinicId;
    writeCookie(res, session.session, settings.key);
    return res.set('Cache-Control', 'no-store').json({ ok: true });
  } catch { return res.status(503).json({ error: 'Clinic access could not be verified. Try again.' }); }
}

async function authenticatedSession(req, res, settings = config()) {
  if (!settings) return null;
  let session = unseal(readCookie(req) || '', settings.key);
  if (!session?.accessToken || !session?.refreshToken || !session?.userId) return null;
  if (!Number.isFinite(session.expiresAt) || session.expiresAt < Date.now() + 60_000) {
    const refreshed = await authRequest(`${settings.url}/auth/v1/token?grant_type=refresh_token`, 'POST', settings.anonKey, null, { refresh_token: session.refreshToken });
    if (!refreshed.response.ok || !refreshed.payload.access_token || !refreshed.payload.refresh_token) { clearAuthCookie(res); return null; }
    session = { ...session, accessToken: refreshed.payload.access_token, refreshToken: refreshed.payload.refresh_token, expiresAt: Date.now() + Math.min(Number(refreshed.payload.expires_in) || 3600, COOKIE_TTL_SECONDS) * 1000 };
    writeCookie(res, session, settings.key);
  }
  const user = await authRequest(`${settings.url}/auth/v1/user`, 'GET', settings.anonKey, session.accessToken);
  if (!user.response.ok || user.payload.id !== session.userId) { clearAuthCookie(res); return null; }
  const { memberships, error } = await loadMemberships(settings, session.accessToken);
  if (error) throw new Error('Membership lookup failed');
  let active = memberships.find((item) => item.clinicId === session.selectedClinicId) || memberships[0] || null;
  if (active && session.selectedClinicId !== active.clinicId) {
    session = { ...session, selectedClinicId: active.clinicId };
    writeCookie(res, session, settings.key);
  }
  active = active ? { ...active, id: user.payload.id, email: user.payload.email } : null;
  return { user: active, account: { id: user.payload.id, email: user.payload.email, clinicId: active?.clinicId || null, role: active?.role || null }, clinics: memberships, accessToken: session.accessToken, session };
}

export async function getClinicSession(req, res) {
  if (!authEnabled()) return res.set('Cache-Control', 'no-store').json({ enabled: false, user: null });
  try {
    const result = await authenticatedSession(req, res);
    if (!result) return res.set('Cache-Control', 'no-store').json({ enabled: true, user: null });
    res.set('Cache-Control', 'no-store').json({ enabled: true, user: result.account, clinic: result.user ? { id: result.user.clinicId, name: result.user.name, role: result.user.role } : null, clinics: result.clinics.map(({ clinicId, name, role }) => ({ id: clinicId, name, role })) });
  } catch { res.status(503).set('Cache-Control', 'no-store').json({ error: 'Clinic session could not be verified. Try again.' }); }
}

export async function requireClinicMember(req, res, next) {
  if (!authEnabled()) return next();
  try {
    res.set('Cache-Control', 'no-store');
    const result = await authenticatedSession(req, res);
    if (!result) return res.status(401).set('Cache-Control', 'no-store').json({ error: 'Sign in with your clinic account to continue.' });
    if (!result.user) return res.status(403).json({ error: 'Create or join a clinic before opening its workspace.' });
    req.clinicUser = result.user;
    req.supabaseAccessToken = result.accessToken;
    if (req.method !== 'GET' && req.method !== 'HEAD' && !validOrigin(req)) return res.status(403).json({ error: 'Cross-origin clinic requests are not allowed.' });
    const restricted = req.method === 'PATCH' && /^\/records\/[^/]+$/.test(req.path) || req.path.endsWith('/confirm') || req.path.endsWith('/revoke') || req.path.endsWith('/extract') || req.path.includes('/caregivers/') && req.path.endsWith('/revoke') || req.method === 'POST' && req.path === '/documents';
    if (restricted && !['owner', 'clinician'].includes(result.user.role)) return res.status(403).json({ error: 'This action requires an owner or clinician role.' });
    next();
  } catch { res.status(503).json({ error: 'Clinic access could not be verified. Try again.' }); }
}
