import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptClinicInvitation, createClinicInvitation, getClinicSession, signIn } from '../lib/supabase-auth.js';

const clinicId = '7f9bfe19-b1c4-4aa0-88a1-19f8b9ec2e74';
const ownerId = 'ec6eb2cc-c119-41e8-bf0e-3ea10a1232b1';
const inviteeId = 'b07bc723-40c9-4a8d-9801-621fc68365b9';
const inviteToken = 'A'.repeat(43);
const invitationToken = 'B'.repeat(43);

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

function resStub() {
  return {
    statusCode: 200,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    json(value) { this.body = value; return this; },
  };
}

function reqStub(body = {}, cookie = '') {
  return {
    body,
    protocol: 'http',
    headers: { cookie, origin: 'http://carerecall.test' },
    get(name) { return name.toLowerCase() === 'host' ? 'carerecall.test' : this.headers[name.toLowerCase()]; },
  };
}

function cookieFrom(res) {
  return String(res.headers['set-cookie'] || '').split(';')[0];
}

test('Supabase staff invitations are owner-created, single-use-link shaped, and accepted in the signed-in account', async (t) => {
  const originalFetch = globalThis.fetch;
  const oldEnv = Object.fromEntries(['AUTH_MODE', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SESSION_SECRET', 'APP_BASE_URL'].map((key) => [key, process.env[key]]));
  const authUsers = new Map([
    ['owner@example.test', { id: ownerId, email: 'owner@example.test', access: 'owner-access', refresh: 'owner-refresh' }],
    ['clinician@example.test', { id: inviteeId, email: 'clinician@example.test', access: 'invitee-access', refresh: 'invitee-refresh' }],
    ['wrong@example.test', { id: '52ddae0f-4185-49c1-acd3-2ccfc3b60d71', email: 'wrong@example.test', access: 'wrong-access', refresh: 'wrong-refresh' }],
  ]);
  let invitationAccepted = false;
  let invitationCreateCalls = 0;
  const usersByAccess = new Map([...authUsers.values()].map((user) => [user.access, user]));

  process.env.AUTH_MODE = 'supabase';
  process.env.SUPABASE_URL = 'https://carerecall-test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-publishable-key';
  process.env.SESSION_SECRET = 'test-session-secret-long-enough-for-hmac-sealing';
  process.env.APP_BASE_URL = 'http://carerecall.test';
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    const bearer = init.headers?.Authorization?.replace(/^Bearer\s+/i, '');
    if (url.pathname === '/auth/v1/token') {
      const user = authUsers.get(JSON.parse(init.body).email);
      return user ? response({ access_token: user.access, refresh_token: user.refresh, expires_in: 3600, user: { id: user.id, email: user.email } }) : response({}, 401);
    }
    if (url.pathname === '/auth/v1/user') {
      const user = usersByAccess.get(bearer);
      return user ? response({ id: user.id, email: user.email }) : response({}, 401);
    }
    if (url.pathname === '/rest/v1/clinic_memberships') {
      const user = usersByAccess.get(bearer);
      if (user?.id === ownerId) return response([{ clinic_id: clinicId, role: 'owner' }]);
      if (invitationAccepted && user?.id === inviteeId) return response([{ clinic_id: clinicId, role: 'clinician' }]);
      return response([]);
    }
    if (url.pathname === '/rest/v1/clinics') return response([{ id: clinicId, name: 'Demo Clinic' }]);
    if (url.pathname === '/rest/v1/rpc/create_care_recall_invitation') {
      invitationCreateCalls += 1;
      return response({ token: inviteToken, expires_at: '2026-12-06T00:00:00.000Z' });
    }
    if (url.pathname === '/rest/v1/rpc/accept_care_recall_invitation') {
      const { p_token } = JSON.parse(init.body);
      const user = usersByAccess.get(bearer);
      if (p_token !== inviteToken || user?.email !== 'clinician@example.test' || invitationAccepted) return response({ message: 'Invitation is invalid or belongs to another email.' }, 403);
      invitationAccepted = true;
      return response(clinicId);
    }
    throw new Error(`Unexpected Supabase request: ${url.pathname}`);
  };

  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  async function login(email) {
    const res = resStub();
    await signIn(reqStub({ email, password: 'fictional-password' }), res);
    assert.equal(res.statusCode, 200);
    return { res, cookie: cookieFrom(res) };
  }

  const owner = await login('owner@example.test');
  const created = resStub();
  await createClinicInvitation(reqStub({ email: 'clinician@example.test', role: 'clinician' }, owner.cookie), created);
  assert.equal(created.statusCode, 200);
  assert.equal(created.body.invitation.email, 'clinician@example.test');
  assert.equal(created.body.invitation.role, 'clinician');
  assert.match(created.body.invitation.url, /^\/join\/[A-Za-z0-9_-]{40,100}$/);
  assert.equal(created.headers['cache-control'], 'no-store');
  assert.equal(invitationCreateCalls, 1);

  const wrongAccount = await login('wrong@example.test');
  const denied = resStub();
  await acceptClinicInvitation(reqStub({ token: inviteToken }, wrongAccount.cookie), denied);
  assert.equal(denied.statusCode, 400);
  assert.equal(invitationAccepted, false);

  const invitee = await login('clinician@example.test');
  const accepted = resStub();
  await acceptClinicInvitation(reqStub({ token: inviteToken }, invitee.cookie), accepted);
  assert.equal(accepted.statusCode, 200);
  assert.deepEqual(accepted.body, { ok: true });

  const session = resStub();
  await getClinicSession(reqStub({}, cookieFrom(accepted)), session);
  assert.equal(session.statusCode, 200);
  assert.equal(session.body.user.clinicId, clinicId);
  assert.equal(session.body.user.role, 'clinician');

  const invalid = resStub();
  await acceptClinicInvitation(reqStub({ token: invitationToken }, invitee.cookie), invalid);
  assert.equal(invalid.statusCode, 400);
});

test('non-owner membership cannot create a staff invitation', async (t) => {
  const originalFetch = globalThis.fetch;
  const oldEnv = Object.fromEntries(['AUTH_MODE', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SESSION_SECRET', 'APP_BASE_URL'].map((key) => [key, process.env[key]]));
  const staffId = '29e2c2b1-23f3-4868-a9a7-a709480be519';
  let rpcCalled = false;
  process.env.AUTH_MODE = 'supabase';
  process.env.SUPABASE_URL = 'https://carerecall-test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-publishable-key';
  process.env.SESSION_SECRET = 'test-session-secret-long-enough-for-hmac-sealing';
  process.env.APP_BASE_URL = 'http://carerecall.test';
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/token') return response({ access_token: 'staff-access', refresh_token: 'staff-refresh', expires_in: 3600, user: { id: staffId, email: 'staff@example.test' } });
    if (url.pathname === '/auth/v1/user') return response({ id: staffId, email: 'staff@example.test' });
    if (url.pathname === '/rest/v1/clinic_memberships') return response([{ clinic_id: clinicId, role: 'staff' }]);
    if (url.pathname === '/rest/v1/clinics') return response([{ id: clinicId, name: 'Demo Clinic' }]);
    if (url.pathname === '/rest/v1/rpc/create_care_recall_invitation') rpcCalled = true;
    throw new Error(`Unexpected Supabase request: ${url.pathname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  const signedIn = resStub();
  await signIn(reqStub({ email: 'staff@example.test', password: 'fictional-password' }), signedIn);
  const result = resStub();
  await createClinicInvitation(reqStub({ email: 'another@example.test', role: 'staff' }, cookieFrom(signedIn)), result);
  assert.equal(result.statusCode, 403);
  assert.equal(rpcCalled, false);
});
