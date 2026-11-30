const root = document.querySelector('#app');
const authQuery = new URLSearchParams(location.search);
const authHash = new URLSearchParams(location.hash.replace(/^#/, ''));
const passwordRecoveryIntent = authQuery.get('auth') === 'recovery' || authQuery.get('type') === 'recovery' || authHash.get('type') === 'recovery';
let passwordRecoveryToken = passwordRecoveryIntent ? (authHash.get('access_token') || authQuery.get('access_token') || '') : '';
const passwordRecoveryError = authHash.get('error_description') || authQuery.get('error_description') || '';
// Supabase email confirmation can redirect with bearer tokens in the URL hash.
// The app uses its own server-side sign-in, so remove those credentials from
// the address bar and browser history as soon as this document starts.
if ((location.hash && /(?:^#|[&#])(?:access_token|refresh_token|error|error_description)=/i.test(location.hash)) || authQuery.has('access_token') || authQuery.has('refresh_token') || authQuery.has('code')) {
  history.replaceState(null, '', location.pathname);
}
const esc = (value = '') => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icons = { people: '♧', list: '▤', check: '✓', alert: '!', plus: '+', user: '◉', clock: '◷', sound: '◖))', mic: '●', chevron: '↗', lock: '⌑', spark: '✳', copy: '▣' };
const toast = (message, error = false) => { const host = document.querySelector('.toast-wrap') || document.body.appendChild(Object.assign(document.createElement('div'), { className: 'toast-wrap' })); const item = document.createElement('div'); item.className = `toast${error ? ' error' : ''}`; item.textContent = message; host.append(item); setTimeout(() => item.remove(), 3400); };
const isPatient = location.pathname.startsWith('/p/');
const isCaregiver = location.pathname.startsWith('/c/');
const isScanner = location.pathname === '/scan';
const invitationToken = location.pathname.match(/^\/join\/([A-Za-z0-9_-]{40,100})\/?$/)?.[1] || '';
const langNames = { 'en-IN': 'English', 'hi-IN': 'Hindi', 'te-IN': 'Telugu' };
let records = [];
let clarifications = [];
let documents = [];
let teachbacks = [];
let auditEvents = [];
let reminderDeliveries = [];
let pushDeliveryAvailable = false;
let documentApiWarning = '';
let activeRecord = null;
let recognition = null;
let speechBusy = false;
let answerInputMethod = 'typed';
let currentUser = null;
let authEnabledUi = false;
let providerStatus = { ocr: false, extraction: false };
let dataBackend = 'local-demo';

function shell(content, patient = false) {
  root.innerHTML = patient
    ? `<div class="patient-shell"><header class="patient-header"><a class="brand" href="/"><span class="brand-logo"><img class="brand-mark-image" src="/care-recall-mark.svg" alt="" /></span><span class="brand-name">Care<span>Recall</span></span></a><div class="demo-pill"><span class="dot"></span>${isScanner ? 'QR scanner' : 'Private patient view'}</div></header>${content}<footer class="footer">CareRecall · Your clinic's instructions, made easier to remember</footer></div>`
    : `<div class="shell"><header class="topbar"><a class="brand" href="/"><span class="brand-logo"><img class="brand-mark-image" src="/care-recall-mark.svg" alt="" /></span><span class="brand-name">Care<span>Recall</span></span></a><div class="top-right">${currentUser ? `<span class="demo-pill"><span class="dot"></span>${esc(currentUser.name || 'Clinic workspace')}</span>${(currentUser.clinics || []).length > 1 ? `<label class="sr-only" for="clinic-switch">Active clinic</label><select class="clinic-switch" id="clinic-switch" aria-label="Switch clinic">${currentUser.clinics.map((clinic) => `<option value="${esc(clinic.id)}" ${clinic.id === currentUser.clinicId ? 'selected' : ''}>${esc(clinic.name)} · ${esc(clinic.role)}</option>`).join('')}</select>` : ''}<span class="user-label">${esc(currentUser.email)} · ${esc(currentUser.role)}</span><button class="mini-action" id="sign-out">Sign out</button>` : authEnabledUi ? '<span class="demo-pill">Sign-in required</span>' : '<div class="demo-pill"><span class="dot"></span>Local demo mode</div><span class="user-label">Clinic workspace · Demo clinician</span>'}</div></header>${content}<div class="toast-wrap"></div></div>`;
  if (!isScanner && !patient) root.insertAdjacentHTML('beforeend', '<a class="scan-fab" href="/scan" aria-label="Scan a clinic QR code"><span class="scan-fab-icon" aria-hidden="true">▦</span><span>Scan QR</span></a>');
}

function stat(icon, label, value, tone = '') { return `<div class="stat"><div class="stat-icon ${tone}">${icon}</div><div><div class="stat-label">${label}</div><div class="stat-value"><span class="count-number" data-count-to="${Number(value) || 0}">${Number(value) || 0}</span></div></div></div>`; }
function statusPill(status) { const labels = { confirmed: '✓ Confirmed', entered: '◷ Needs review', 'clarification-required': '! Clarify first' }; return `<span class="status ${status}">${labels[status] || esc(status)}</span>`; }

async function clinic() {
  try {
    const session = await api('/api/auth/session');
    authEnabledUi = session.enabled === true;
    if (session.enabled && !session.user) { currentUser = null; renderSignIn(invitationToken ? 'You have a clinic invitation. Sign in or create an account with the invited email address to continue.' : ''); return; }
    const memberships = session.clinics || [];
    const activeMembership = memberships.find((item) => item.id === session.user?.clinicId);
    currentUser = session.user ? { ...session.user, role: activeMembership?.role || session.user.role, name: session.clinic?.name || '', clinics: memberships } : null;
    if (session.enabled && currentUser && invitationToken) { renderJoinInvitation(); return; }
    if (session.enabled && currentUser && !currentUser.clinicId) { renderClinicSetup(); return; }
  } catch { /* The normal clinic loader below reports API errors. */ }
  shell('<main class="page"><div class="loader"><span class="brand-mark">c</span><p>Loading clinic workspace…</p></div></main>');
  try {
    const data = await api('/api/clinic/records');
    const [docResult, healthResult, auditResult, reminderResult, pushConfigResult] = await Promise.allSettled([api('/api/clinic/documents'), api('/api/health'), api('/api/clinic/audit'), api('/api/clinic/reminder-deliveries'), api('/api/patient/push-config')]);
    providerStatus = healthResult.status === 'fulfilled' ? healthResult.value.providers || providerStatus : providerStatus;
    dataBackend = healthResult.status === 'fulfilled' ? healthResult.value.dataBackend || 'local-demo' : 'local-demo';
    records = data.records; clarifications = data.clarifications || []; teachbacks = data.teachbacks || [];
    documents = docResult.status === 'fulfilled' ? docResult.value.documents || [] : [];
    auditEvents = auditResult.status === 'fulfilled' ? auditResult.value.events || [] : [];
    reminderDeliveries = reminderResult.status === 'fulfilled' ? reminderResult.value.deliveries || [] : [];
    pushDeliveryAvailable = pushConfigResult.status === 'fulfilled' && pushConfigResult.value.available === true;
    documentApiWarning = docResult.status === 'rejected' ? `Document review needs the latest server. ${docResult.reason.message}` : healthResult.status === 'fulfilled' && healthResult.value.apiVersion !== 6 ? `This page needs CareRecall API v6, but the server on this address reports v${healthResult.value.apiVersion ?? 'unknown'}. Stop the old server with Ctrl+C, then run npm.cmd start from C:\\Users\\dell\\OneDrive\\Desktop\\CareRecall. After it says the local demo is ready, hard-refresh this page with Ctrl+Shift+R.` : '';
    renderClinic();
  }
  catch (error) { shell(`<main class="page"><div class="alert">CareRecall could not load its local demo data. ${esc(error.message)}</div></main>`); }
}

function renderSignIn(message = '', mode = 'login') {
  const signup = mode === 'signup';
  shell(`<main class="auth-page"><section class="auth-card"><div class="auth-mark"><img src="/care-recall-mark.svg" alt="CareRecall" /></div><div class="eyebrow">SECURE CLINIC ACCESS</div><h1>${signup ? 'Create your CareRecall account' : 'Sign in to CareRecall'}</h1><p class="sub">${signup ? 'Create an account, then set up a clinic workspace with any name.' : 'Sign in to a clinic workspace or create one for your team.'}</p>${message ? `<div class="alert" role="alert">${esc(message)}</div>` : ''}<form id="clinic-auth"><label for="login-email">Email</label><input id="login-email" name="email" type="email" autocomplete="username" maxlength="254" required /><label for="login-password">Password</label><input id="login-password" name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" minlength="${signup ? 10 : 1}" maxlength="1024" required /><button class="primary" type="submit">${signup ? 'Create account' : 'Sign in securely'} <span>→</span></button><p class="helper">${signup ? 'Use at least 10 characters. If email confirmation is enabled, confirm your email before signing in.' : 'After signing in, choose a clinic workspace or create one for your team.'}</p></form>${!signup ? '<button class="ghost auth-switch" id="password-recovery-link" type="button">Forgot your password?</button>' : ''}<button class="ghost auth-switch" id="auth-switch" type="button">${signup ? 'Already have an account? Sign in' : 'New to CareRecall? Create an account'}</button></section></main>`);
  document.querySelector('#auth-switch').addEventListener('click', () => renderSignIn('', signup ? 'login' : 'signup'));
  document.querySelector('#password-recovery-link')?.addEventListener('click', () => renderPasswordRecovery());
  const form = document.querySelector('#clinic-auth');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]'); button.disabled = true; button.textContent = signup ? 'Creating account…' : 'Signing in…';
    try {
      const body = Object.fromEntries(new FormData(form));
      const result = await api(signup ? '/api/auth/signup' : '/api/auth/login', { method: 'POST', body: JSON.stringify(body) });
      if (result.needsEmailConfirmation) return renderSignIn('Check your email for the confirmation link, then return here to sign in.', 'login');
      const memberships = result.clinics || [];
      const activeMembership = memberships.find((clinic) => clinic.id === result.user?.clinicId);
      currentUser = result.user ? { ...result.user, role: activeMembership?.role || result.user.role, name: activeMembership?.name || '', clinics: memberships } : null; await clinic();
    } catch (error) { renderSignIn(error.message, mode); }
  });
}

function renderPasswordRecovery(message = '') {
  shell(`<main class="auth-page"><section class="auth-card"><div class="auth-mark"><img src="/care-recall-mark.svg" alt="CareRecall" /></div><div class="eyebrow">ACCOUNT RECOVERY</div><h1>Reset your password</h1><p class="sub">We’ll send a secure reset link if an account exists for that email.</p>${message ? `<div class="alert" role="status">${esc(message)}</div>` : ''}<form id="password-recovery-form"><label for="recovery-email">Email</label><input id="recovery-email" name="email" type="email" autocomplete="email" maxlength="254" required /><button class="primary" type="submit">Send reset link <span>→</span></button></form><button class="ghost auth-switch" id="back-to-login" type="button">Back to sign in</button></section></main>`);
  document.querySelector('#back-to-login').addEventListener('click', () => renderSignIn());
  document.querySelector('#password-recovery-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]'); button.disabled = true; button.textContent = 'Sending reset link…';
    try {
      await api('/api/auth/password-recovery', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      renderPasswordRecovery('If the account exists, a reset link is on its way. Check your inbox and spam folder.');
    } catch (error) { renderPasswordRecovery(error.message); }
  });
}

function renderNewPassword(message = '') {
  shell(`<main class="auth-page"><section class="auth-card"><div class="auth-mark"><img src="/care-recall-mark.svg" alt="CareRecall" /></div><div class="eyebrow">ACCOUNT RECOVERY</div><h1>Choose a new password</h1><p class="sub">Use at least 10 characters. This reset link is temporary and can only be used once.</p>${message ? `<div class="alert" role="alert">${esc(message)}</div>` : ''}<form id="new-password-form"><label for="new-password">New password</label><input id="new-password" name="password" type="password" autocomplete="new-password" minlength="10" maxlength="1024" required /><label for="confirm-password">Confirm new password</label><input id="confirm-password" name="confirmPassword" type="password" autocomplete="new-password" minlength="10" maxlength="1024" required /><button class="primary" type="submit">Update password <span>→</span></button></form></section></main>`);
  document.querySelector('#new-password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    if (fields.password !== fields.confirmPassword) return renderNewPassword('The passwords do not match.');
    const button = form.querySelector('button[type="submit"]'); button.disabled = true; button.textContent = 'Updating password…';
    try {
      await api('/api/auth/password-recovery/complete', { method: 'POST', body: JSON.stringify({ accessToken: passwordRecoveryToken, password: fields.password }) });
      passwordRecoveryToken = '';
      renderSignIn('Password updated. Sign in with your new password.');
    } catch (error) { renderNewPassword(error.message); }
  });
}

function renderClinicSetup(message = '') {
  shell(`<main class="auth-page"><section class="auth-card"><div class="auth-mark"><img src="/care-recall-mark.svg" alt="CareRecall" /></div><div class="eyebrow">YOUR WORKSPACE</div><h1>Create a clinic</h1><p class="sub">Choose any name your team recognizes. You can invite clinic staff after setup.</p>${message ? `<div class="alert" role="alert">${esc(message)}</div>` : ''}<form id="clinic-create"><label for="clinic-name">Clinic or workspace name</label><input id="clinic-name" name="name" maxlength="120" minlength="2" required placeholder="e.g. Green Valley Clinic" /><button class="primary" type="submit">Create workspace <span>→</span></button></form><p class="helper">The account that creates this workspace becomes its owner. Each clinic’s records are isolated.</p><button class="ghost" id="clinic-signout" type="button">Sign out</button></section></main>`);
  document.querySelector('#clinic-signout').addEventListener('click', async () => { await api('/api/auth/logout', { method: 'POST', body: '{}' }); currentUser = null; renderSignIn(); });
  document.querySelector('#clinic-create').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget; const button = form.querySelector('button[type="submit"]'); button.disabled = true; button.textContent = 'Creating workspace…';
    try { await api('/api/auth/clinics', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) }); await clinic(); }
    catch (error) { renderClinicSetup(error.message); }
  });
}

function renderClinic() {
  const confirmed = records.filter((r) => r.status === 'confirmed').length;
  const pending = records.filter((r) => r.status === 'entered').length;
  const needs = records.filter((r) => r.status === 'clarification-required').length;
  const scenarioUrl = (scenario) => records.find((r) => r.scenario === scenario)?.accessUrl || '#';
  const cards = records.map((r) => `<article class="record" data-record-card data-status="${esc(r.status)}" data-search="${esc(`${r.name} ${r.instruction} ${r.date || ""} ${langNames[r.language] || r.languageName || "English"}`.toLocaleLowerCase())}"><div class="record-main"><div class="record-title"><strong>${esc(r.name)}</strong>${statusPill(r.status)}</div><div class="patient-mini"><span>${esc(langNames[r.language] || r.languageName || 'English')}</span><span>·</span><span>${esc(r.date || '')}</span></div><div class="record-instruction">${esc(r.instruction)}</div></div><div class="record-actions">${r.status === 'entered' ? `<button class="mini-action" data-confirm="${esc(r.id)}">Review &amp; confirm</button>` : r.status === 'confirmed' ? `<button class="mini-action" data-qr="${esc(r.id)}">QR &amp; link</button>${r.accessUrl ? `<a class="mini-action" href="${esc(r.accessUrl)}" target="_blank" rel="noreferrer">Open patient ↗</a>` : ''}<button class="mini-action danger-action" data-revoke="${esc(r.id)}">Revoke link</button>` : ''}<button type="button" class="mini-action" data-edit="${esc(r.id)}" aria-label="Edit instruction for ${esc(r.name)}">Edit</button><button type="button" class="mini-action" data-history="${esc(r.id)}">History</button></div></article>`).join('');
  const content = `<main class="page"><div class="greeting"><div><div class="eyebrow">Saturday, 28 November · Clinic workspace</div><h1>Good morning, Dr. Meera</h1><p class="sub">A clearer way to make sure every instruction is understood.</p></div><button class="primary" id="new-patient"><span>＋</span> New instruction</button></div><section class="stats">${stat('♧', 'Patients in demo', records.length)}${stat('▤', 'Instruction records', records.length)}${stat('✓', 'Confirmed for patients', confirmed)}${stat('◷', 'Needs clinical review', pending + needs, 'amber')}</section><div class="content-grid"><section class="card"><div class="card-head"><div><h2>Recent instructions</h2><p>Find a patient, review their instruction, or open patient access.</p></div><span class="count" id="record-count">${records.length} records</span></div><div class="record-tools"><label class="record-search"><span aria-hidden="true">⌕</span><input id="record-search" type="search" placeholder="Search patient or instruction" aria-label="Search recent instructions" autocomplete="off"><kbd>/</kbd></label><div class="record-filters" role="group" aria-label="Filter instructions"><button type="button" class="record-filter active" data-filter="all" aria-pressed="true">All <span>${records.length}</span></button><button type="button" class="record-filter" data-filter="entered" aria-pressed="false">Needs review <span>${pending}</span></button><button type="button" class="record-filter" data-filter="confirmed" aria-pressed="false">Confirmed <span>${confirmed}</span></button><button type="button" class="record-filter" data-filter="clarification-required" aria-pressed="false">Clarify first <span>${needs}</span></button></div></div><div class="record-list">${cards || '<div class="empty">No instruction records yet. Add one to get started.</div>'}<div class="empty record-no-match" hidden>No instructions match. Try another name or filter.</div></div></section><aside class="side-stack"><section class="panel"><div class="panel-head"><div class="stat-icon">＋</div><div><h2>Create an instruction</h2><p>Enter what the clinician told the patient.</p></div></div><form id="quick-create" novalidate><div class="field"><label for="patient-name">Patient name or demo ID <span class="required-label">Required</span></label><input id="patient-name" name="name" maxlength="80" required autocomplete="off" placeholder="e.g. Demo Patient" aria-describedby="patient-name-help" /><small class="field-help" id="patient-name-help">Use a fictional name or demo ID.</small></div><div class="field"><label for="language">Patient's instruction language</label><select id="language" name="language"><option value="en-IN">English</option><option value="hi-IN">Hindi</option><option value="te-IN">Telugu</option></select></div><div class="field"><label for="instruction">Clinician's exact instruction <span class="required-label">Required</span></label><textarea id="instruction" name="instruction" maxlength="500" required placeholder="Enter the instruction as confirmed by the clinician" aria-describedby="instruction-help"></textarea><small class="field-help" id="instruction-help">Enter the exact wording the clinic approved for this demo.</small></div><button class="primary" type="submit">Save for clinical review <span>→</span></button><p id="create-status" class="form-status" role="status" aria-live="polite" hidden></p><p class="helper">Only enter fictional demo data. CareRecall never fills in missing dose, timing or duration.</p></form></section><section class="panel"><div class="panel-head"><div class="stat-icon">✳</div><div><h2>Try the patient flow</h2><p>Three sample teach-back scenarios</p></div></div><div class="scenario-list"><a class="scenario" href="${esc(scenarioUrl('understood'))}" target="_blank" rel="noreferrer"><span><strong>Understood</strong><span>Answer matches the instruction</span></span><em>View demo ↗</em></a><a class="scenario" href="${esc(scenarioUrl('clarify'))}" target="_blank" rel="noreferrer"><span><strong>Possible mix-up</strong><span>Try “before breakfast”</span></span><em>View demo ↗</em></a><a class="scenario" href="${esc(scenarioUrl('unclear'))}" target="_blank" rel="noreferrer"><span><strong>Unclear answer</strong><span>Try “I don't know”</span></span><em>View demo ↗</em></a></div><p class="helper">The demo uses simple rule checks for this sample instruction. It does not assess understanding generally.</p></section></aside></div><div class="safety"><span>✳</span><div><strong>Safety by design</strong>Only clinician-confirmed wording is shown to patients. Teach-back is a conversation aid; it is not a diagnosis or proof that an instruction was followed.</div></div></main>`;
  shell(content);
  const createForm = document.querySelector('#quick-create');
  createForm?.addEventListener('submit', createRecord);
  createForm?.querySelector('button[type="submit"]')?.addEventListener('click', (event) => {
    // Keep the primary action responsive even in embedded browsers that drop a
    // native form-submit event. Keyboard submission still uses the form event.
    event.preventDefault();
    createRecord({ preventDefault() {}, currentTarget: createForm });
  });
  createForm?.addEventListener('input', () => clearCreateStatus(createForm));
  document.querySelector('#sign-out')?.addEventListener('click', async () => { try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } finally { currentUser = null; renderSignIn(); } });
  document.querySelector('#clinic-switch')?.addEventListener('change', async (event) => {
    const select = event.currentTarget; select.disabled = true;
    try { await api('/api/auth/clinics/select', { method: 'POST', body: JSON.stringify({ clinicId: select.value }) }); await clinic(); }
    catch (error) { toast(error.message, true); select.disabled = false; }
  });
  if (authEnabledUi && currentUser?.role === 'owner') {
    const invitationPanel = document.createElement('section');
    invitationPanel.className = 'panel staff-invite-panel';
    invitationPanel.innerHTML = `<div class="panel-head"><div class="stat-icon">＋</div><div><h2>Invite clinic staff</h2><p>Invite any email address to this clinic workspace.</p></div></div><form id="staff-invite-form"><div class="field"><label for="invite-email">Staff email</label><input id="invite-email" name="email" type="email" maxlength="254" required placeholder="name@example.com" /></div><div class="field"><label for="invite-role">Clinic role</label><select id="invite-role" name="role"><option value="staff">Staff · workspace access</option><option value="clinician">Clinician · can review instructions</option></select></div><button class="secondary" type="submit">Create invite link <span>→</span></button><div id="staff-invite-created" aria-live="polite"></div><p class="helper">Invite links expire after 7 days and can be accepted only by the invited email account. Share the link securely.</p></form>`;
    document.querySelector('.side-stack')?.append(invitationPanel);
    invitationPanel.querySelector('#staff-invite-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = form.querySelector('button[type="submit"]');
      const resultHost = form.querySelector('#staff-invite-created');
      button.disabled = true; button.textContent = 'Creating secure link…';
      try {
        const invitation = await api('/api/auth/invitations', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
        const link = new URL(invitation.invitation.url, location.origin).href;
        resultHost.innerHTML = `<div class="invite-created"><strong>Invite created for ${esc(invitation.invitation.email)}</strong><a href="${esc(link)}">${esc(link)}</a><button type="button" class="mini-action" id="copy-staff-invite">Copy invite link</button><small>Expires ${esc(new Date(invitation.invitation.expiresAt).toLocaleString())}</small></div>`;
        resultHost.querySelector('#copy-staff-invite').addEventListener('click', async () => { try { await navigator.clipboard.writeText(link); toast('Staff invite link copied.'); } catch { toast('Clipboard access is unavailable. Select the invite link to copy it.', true); } });
        form.reset();
      } catch (error) { toast(error.message, true); }
      finally { button.disabled = false; button.innerHTML = 'Create invite link <span>→</span>'; }
    });
  }
  const intro = document.createElement('section');
  intro.className = 'intro-hero';
  intro.innerHTML = `<div class="intro-copy"><span class="intro-kicker"><span class="dot"></span> VOICE-FIRST CARE · INDIA</span><h1>Your clinic’s instructions, <span>clearer by voice.</span></h1><p>Listen to the words your clinic confirmed. Say them back in your own way. Ask for help if something feels unclear.</p><div class="intro-actions"><a class="primary" href="#clinic-dashboard">Open clinic workspace <span aria-hidden="true">↓</span></a><a class="secondary" href="${esc(scenarioUrl('clarify'))}" target="_blank" rel="noreferrer">Try the patient demo <span aria-hidden="true">↗</span></a></div><div class="intro-steps"><span><b>01</b> Listen</span><span><b>02</b> Say it back</span><span><b>03</b> Clarify</span></div></div><div class="intro-art"><div class="art-glow"></div><img src="/care-recall-mark.svg" alt="CareRecall voice-care emblem with a medical cross, microphone, and sound waves" /><div class="art-caption"><span class="caption-icon">◖))</span><span><strong>Hear it. Say it back.</strong><small>One clear conversation at a time</small></span></div></div>`;
  document.querySelector('.page').prepend(intro);
  const inbox = document.createElement('section');
  inbox.className = 'card inbox-card';
  inbox.innerHTML = `<div class="card-head"><div><h2>Patient questions</h2><p>Reply with clinic-approved guidance. This demo does not send external notifications.</p></div><span class="count">${clarifications.filter((item) => item.status === 'open').length} open</span></div><div class="inbox-list">${clarifications.length ? clarifications.map((item) => `<article class="inbox-item"><div class="inbox-meta"><strong>${esc(item.patientLabel)}</strong><span>${esc(new Date(item.createdAt).toLocaleString())}</span><span class="status ${item.status === 'answered' ? 'confirmed' : 'entered'}">${item.status === 'answered' ? 'Answered' : 'Open'}</span></div><p>${esc(item.question)}</p>${item.status === 'answered' ? `<div class="inbox-response"><strong>Clinic reply</strong>${esc(item.response)}</div>` : `<form class="answer-clarification" data-id="${esc(item.id)}"><label for="reply-${esc(item.id)}">Clinic reply</label><textarea id="reply-${esc(item.id)}" name="response" maxlength="1200" required></textarea><button class="secondary" type="submit">Save clinic reply</button></form>`}</article>`).join('') : '<p class="empty">No questions from patients yet.</p>'}</div>`;
  document.querySelector('.intro-hero').after(inbox);
  inbox.querySelectorAll('.answer-clarification').forEach((form) => form.addEventListener('submit', answerClarification));
  const documentsCard = document.createElement('section');
  documentsCard.className = 'card inbox-card';
  documentsCard.innerHTML = `<div class="card-head"><div><h2>Prescription document review</h2><p>Upload a PDF or clear image. OCR and AI fields remain unverified drafts; clinicians must enter and approve the final wording.</p><p class="provider-readiness">OCR provider: <strong>${providerStatus.ocr ? 'Configured · checked on upload' : 'Not configured'}</strong><span> · </span>Draft extraction: <strong>${providerStatus.extraction ? 'Configured' : 'Not configured'}</strong></p></div></div>${documentApiWarning ? `<div class="alert api-warning">${esc(documentApiWarning)}</div>` : ''}<form id="document-upload" class="document-upload"><label for="source-record">Link source to instruction record</label><select id="source-record" name="recordId" required><option value="">Choose a record</option>${records.map((record) => `<option value="${esc(record.id)}">${esc(record.name)} · ${esc(record.date)} · ${esc(record.status)}</option>`).join('')}</select><label for="source-document">Prescription or instruction document</label><input id="source-document" name="file" type="file" accept="application/pdf,image/png,image/jpeg" required /><label class="consent-check"><input name="providerConsent" type="checkbox" /> I consent to send this fictional demo document to configured OCR/AI providers. Leave unchecked to store it locally only.</label><button class="secondary" type="submit" ${documentApiWarning ? 'disabled' : ''}>Upload and read document</button></form><div id="document-list" class="inbox-list">${documents.length ? documents.map(renderDocument).join('') : '<p class="empty">No documents uploaded. OCR runs only when a provider is configured.</p>'}</div>`;
  inbox.after(documentsCard);
  documentsCard.querySelector('#document-upload').addEventListener('submit', uploadDocument);
  documentsCard.querySelectorAll('[data-extract]').forEach((button) => button.addEventListener('click', extractDocument));
  documentsCard.querySelectorAll('[data-use-draft]').forEach((button) => button.addEventListener('click', useDocumentDraft));
  const teachbackCard = document.createElement('section');
  teachbackCard.className = 'card inbox-card';
  teachbackCard.innerHTML = `<div class="card-head"><div><h2>Patient Teach-Back responses</h2><p>For regular records, these are sent for a human clinic review. The app does not grade them.</p></div><span class="count">${teachbacks.filter((item) => item.status === 'open').length} to review</span></div><div class="inbox-list">${teachbacks.length ? teachbacks.map((item) => `<article class="inbox-item"><div class="inbox-meta"><strong>${esc(item.patientLabel)}</strong><span>${esc(new Date(item.createdAt).toLocaleString())}</span><span class="status ${item.status === 'answered' ? 'confirmed' : 'entered'}">${item.status === 'answered' ? 'Reviewed' : 'Needs review'}</span></div><p><strong>Patient said:</strong> ${esc(item.answer)}</p>${item.status === 'answered' ? `<div class="inbox-response"><strong>Clinic follow-up</strong>${esc(item.response)}</div>` : `<form class="answer-teachback" data-id="${esc(item.id)}"><label for="teachback-reply-${esc(item.id)}">Clinic follow-up</label><textarea id="teachback-reply-${esc(item.id)}" name="response" maxlength="1200" required></textarea><button class="secondary" type="submit">Save follow-up</button></form>`}</article>`).join('') : '<p class="empty">No Teach-Back responses to review yet.</p>'}</div>`;
  documentsCard.after(teachbackCard);
  teachbackCard.querySelectorAll('.answer-teachback').forEach((form) => form.addEventListener('submit', answerTeachback));
  const activityCard = document.createElement('section');
  activityCard.className = 'card inbox-card';
  const activityLabels = { 'instruction.created': 'Instruction created', 'instruction.approved': 'Instruction approved', 'instruction.revised': 'Instruction revised; sharing paused for review', 'patient_share.revoked': 'Patient link revoked', 'source_document.uploaded': 'Source document uploaded', 'source_document.extraction_drafted': 'Unverified extraction draft created', 'clarification.created': 'Patient asked a question', 'clarification.answered': 'Clinic replied to a question', 'teachback.submitted': 'Teach-Back sent for clinic review', 'teachback.answered': 'Clinic reviewed a Teach-Back', 'reminder.opted_in': 'Reminder enabled', 'reminder.opted_out': 'Reminder disabled', 'caregiver.grant.created': 'Caregiver access created', 'caregiver.grant.revoked': 'Caregiver access revoked', 'staff.invited': 'Clinic staff invited', 'staff.invitation_accepted': 'Clinic invitation accepted' };
  activityCard.innerHTML = `<div class="card-head"><div><h2>Recent activity</h2><p>Local demo audit log · useful for review, not tamper-proof.</p></div><span class="count">${auditEvents.length} events</span></div><div class="inbox-list">${auditEvents.length ? auditEvents.slice(0, 12).map((event) => `<article class="inbox-item activity-row"><div class="inbox-meta"><strong>${esc(activityLabels[event.action] || event.action)}</strong><span>${esc(new Date(event.at).toLocaleString())}</span></div><p>${esc(records.find((record) => record.id === event.entityId)?.name || event.entityId)}${event.details?.version ? ` · Version ${esc(event.details.version)}` : ''}</p></article>`).join('') : '<p class="empty">No activity recorded yet.</p>'}</div>`;
  teachbackCard.after(activityCard);
  const reminderDeliveryCard = document.createElement('section');
  reminderDeliveryCard.className = 'card inbox-card';
  const deliveryStatusLabel = { queued: 'Queued', sending: 'Sending', sent: 'Delivered', retry: 'Retry scheduled', failed: 'Failed', cancelled: 'Cancelled' };
  reminderDeliveryCard.innerHTML = `<div class="card-head"><div><h2>Reminder delivery</h2><p>Delivery status for generic, patient-approved reminder prompts.</p></div><span class="count">${reminderDeliveries.length} recent</span></div><div class="inbox-list">${reminderDeliveries.length ? reminderDeliveries.map((item) => `<article class="inbox-item activity-row"><div class="inbox-meta"><strong>${esc(deliveryStatusLabel[item.status] || 'Unknown')}</strong><span>${esc(new Date(item.scheduledAt || item.createdAt).toLocaleString())}</span><span class="status ${item.status === 'sent' ? 'confirmed' : item.status === 'failed' ? 'entered' : ''}">${esc(item.channel === 'web_push' ? 'Web Push' : item.channel)}</span></div><p>${item.status === 'failed' ? `Delivery stopped after ${esc(item.attempts)} attempts (${esc(item.failureCode || 'provider error')}).` : item.status === 'retry' ? `Retry ${esc(item.attempts)} is scheduled for ${esc(item.nextAttemptAt ? new Date(item.nextAttemptAt).toLocaleString() : 'soon')}.` : item.status === 'sent' ? `Delivered ${esc(item.sentAt ? new Date(item.sentAt).toLocaleString() : '')}.` : 'No medical information is included in notification text.'}</p></article>`).join('') : `<p class="empty">${pushDeliveryAvailable ? 'Push is configured, but no background reminder has been delivered yet.' : 'Background push is not configured. Reminders currently alert only while the patient page stays open.'}</p>`}</div>`;
  activityCard.after(reminderDeliveryCard);
  animateClinicSections();
  document.querySelector('.greeting').id = 'clinic-dashboard';
  document.querySelector('#new-patient').addEventListener('click', () => document.querySelector('#patient-name').focus());
  const recordSearch = document.querySelector('#record-search');
  const recordCards = [...document.querySelectorAll('[data-record-card]')];
  const recordNoMatch = document.querySelector('.record-no-match');
  const recordCount = document.querySelector('#record-count');
  let activeRecordFilter = 'all';
  const filterRecords = () => {
    const query = recordSearch.value.trim().toLocaleLowerCase();
    let visible = 0;
    recordCards.forEach((card) => {
      const matches = (activeRecordFilter === 'all' || card.dataset.status === activeRecordFilter) && (!query || card.dataset.search.includes(query));
      card.hidden = !matches;
      if (matches) visible += 1;
    });
    if (recordNoMatch) recordNoMatch.hidden = visible !== 0 || recordCards.length === 0;
    if (recordCount) recordCount.textContent = `${visible} of ${recordCards.length} shown`;
  };
  recordSearch?.addEventListener('input', filterRecords);
  document.querySelectorAll('.record-filter').forEach((button) => button.addEventListener('click', () => {
    activeRecordFilter = button.dataset.filter;
    document.querySelectorAll('.record-filter').forEach((item) => {
      const selected = item === button;
      item.classList.toggle('active', selected);
      item.setAttribute('aria-pressed', String(selected));
    });
    filterRecords();
  }));
  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      recordSearch?.focus();
    }
  });
  document.querySelectorAll('[data-confirm]').forEach((b) => b.addEventListener('click', () => openConfirm(b.dataset.confirm)));
  document.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => openEdit(b.dataset.edit)));
  document.querySelectorAll('[data-history]').forEach((b) => b.addEventListener('click', () => openVersionHistory(b.dataset.history)));
  document.querySelectorAll('[data-qr]').forEach((b) => b.addEventListener('click', () => openQr(b.dataset.qr)));
  document.querySelectorAll('[data-revoke]').forEach((b) => b.addEventListener('click', () => revokeShare(b.dataset.revoke)));
}

function renderJoinInvitation(message = '') {
  shell(`<main class="auth-page"><section class="auth-card"><div class="auth-mark"><img src="/care-recall-mark.svg" alt="CareRecall" /></div><div class="eyebrow">CLINIC INVITATION</div><h1>Join a clinic workspace</h1><p class="sub">You are signed in as ${esc(currentUser?.email || 'your account')}. Accept the invitation only if you recognize the clinic and expected this access.</p>${message ? `<div class="alert" role="alert">${esc(message)}</div>` : ''}<button class="primary" id="accept-clinic-invite" type="button">Accept invitation <span>→</span></button><button class="ghost" id="decline-clinic-invite" type="button">Return to my workspace</button></section></main>`);
  document.querySelector('#accept-clinic-invite').addEventListener('click', async (event) => {
    const button = event.currentTarget; button.disabled = true; button.textContent = 'Checking invitation…';
    try { await api('/api/auth/invitations/accept', { method: 'POST', body: JSON.stringify({ token: invitationToken }) }); location.assign('/'); }
    catch (error) { renderJoinInvitation(error.message); }
  });
  document.querySelector('#decline-clinic-invite').addEventListener('click', () => location.assign('/'));
}

function renderDocument(document) {
  const fields = document.extraction?.fields || {};
  const draft = Object.entries(fields).filter(([key, field]) => key !== 'sourceQuotes' && field?.value).map(([key, field]) => `<li><strong>${esc(key)}:</strong> ${esc(field.value)} <small>unverified · ${field.confidence == null ? 'confidence unavailable' : `${Math.round(field.confidence * 100)}% confidence`}</small></li>`).join('');
  return `<article class="inbox-item"><div class="inbox-meta"><strong>${esc(document.filename)}</strong><span>${esc(document.ocrStatus)}</span></div><p>SHA-256: <code>${esc(document.sha256)}</code></p><a class="mini-action" href="/api/clinic/documents/${encodeURIComponent(document.id)}/source" target="_blank" rel="noopener noreferrer">View source document ↗</a>${document.ocrText ? `<details><summary>OCR source text</summary><pre>${esc(document.ocrText)}</pre></details>` : '<p>OCR text unavailable. Enter wording manually or configure OCR.</p>'}${draft ? `<ul>${draft}</ul><button class="mini-action" data-use-draft="${esc(document.id)}">Use selected source quote as manual draft</button>` : ''}${document.ocrStatus === 'complete' && !document.extraction ? `<button class="mini-action" data-extract="${esc(document.id)}">Create unverified extraction draft</button>` : ''}</article>`;
}

async function uploadDocument(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const file = form.elements.file.files[0];
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) return toast('Choose a file smaller than 10 MB.', true);
  const button = form.querySelector('button'); button.disabled = true; button.textContent = 'Uploading…';
  try {
    const response = await fetch('/api/clinic/documents', { method: 'POST', headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name), 'X-Record-Id': form.elements.recordId.value, 'X-Provider-Consent': form.elements.providerConsent.checked ? 'true' : 'false' }, body: file });
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('The server returned a page instead of upload data. Restart CareRecall from this folder.');
    const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Upload failed.');
    documents.unshift(result.document); document.querySelector('#document-list').innerHTML = documents.map(renderDocument).join('');
    document.querySelectorAll('[data-extract]').forEach((item) => item.addEventListener('click', extractDocument));
    toast(result.document.ocrStatus === 'unavailable' ? 'Stored locally. OCR provider is not configured.' : `Document reviewed: OCR ${result.document.ocrStatus}.`);
    form.reset();
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = 'Upload and read document'; }
}

async function extractDocument(event) {
  const id = event.currentTarget.dataset.extract;
  if (!window.confirm('Send OCR text to the configured extraction provider? Only fictional demo data should be used.')) return;
  try {
    const result = await api(`/api/clinic/documents/${encodeURIComponent(id)}/extract`, { method: 'POST', body: JSON.stringify({ consent: true }) });
    documents = documents.map((item) => item.id === id ? { ...item, extraction: result.extraction } : item);
    const list = document.querySelector('#document-list'); list.innerHTML = documents.map(renderDocument).join('');
    list.querySelectorAll('[data-use-draft]').forEach((button) => button.addEventListener('click', useDocumentDraft));
    toast('Unverified draft created. A clinician must review it.');
  } catch (error) { toast(error.message, true); }
}

function useDocumentDraft(event) {
  const item = documents.find((document) => document.id === event.currentTarget.dataset.useDraft);
  const quote = item?.extraction?.fields?.timing?.quote || item?.extraction?.fields?.medicine?.quote;
  if (!quote) return toast('No supported source quote is available. Enter wording manually.', true);
  document.querySelector('#instruction').value = quote;
  document.querySelector('#instruction').focus();
  toast('Copied a source quote into the manual entry form. Review it before saving.');
}

async function revokeShare(id) {
  if (!window.confirm('Revoke this patient link now? The link and its QR code will stop opening.')) return;
  try { await api(`/api/clinic/records/${encodeURIComponent(id)}/revoke`, { method: 'POST' }); await clinic(); toast('Patient link revoked.'); }
  catch (error) { toast(error.message, true); }
}

async function answerClarification(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const id = form.dataset.id;
  const response = new FormData(form).get('response');
  try { await api(`/api/clinic/clarifications/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ response }) }); await clinic(); toast('Clinic reply saved.'); }
  catch (error) { toast(error.message, true); }
}

async function answerTeachback(event) {
  event.preventDefault(); const form = event.currentTarget;
  try { await api(`/api/clinic/teach-backs/${encodeURIComponent(form.dataset.id)}`, { method: 'PATCH', body: JSON.stringify({ response: new FormData(form).get('response') }) }); await clinic(); toast('Clinic follow-up saved.'); }
  catch (error) { toast(error.message, true); }
}

async function api(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
      signal: options.signal || controller.signal,
    });
  } catch (error) {
    if (error.name === 'AbortError' && !options.signal?.aborted) {
      throw new Error(`The request to ${url} timed out after 15 seconds. The CareRecall server or its database is not responding. Check that the current server is running, then refresh and retry.`);
    }
    throw new Error(`Could not reach the CareRecall API at ${url}. Check that the current CareRecall server is running and that your connection is available.`);
  } finally {
    clearTimeout(timeout);
  }
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(`The local server returned a page for ${url}, which usually means this server is older than the UI. Restart it from the current CareRecall folder.`);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Something went wrong. Please try again.');
  return payload;
}

async function createRecord(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const status = form.querySelector('#create-status');
  const button = form.querySelector('button[type=submit]');
  if (form.dataset.submitting === 'true') return;
  if (!form.elements.name.value.trim() || !form.elements.instruction.value.trim()) {
    status.hidden = false;
    status.dataset.state = 'error';
    status.textContent = 'Add a fictional patient name and the clinic-approved instruction before saving.';
    form.querySelector(!form.elements.name.value.trim() ? '#patient-name' : '#instruction').focus();
    return;
  }
  form.dataset.submitting = 'true';
  status.hidden = true;
  button.disabled = true;
  button.textContent = 'Saving for review…';
  try {
    const body = Object.fromEntries(new FormData(form));
    await api('/api/clinic/records', { method: 'POST', body: JSON.stringify(body) });
    status.hidden = false;
    status.dataset.state = 'success';
    status.textContent = 'Saved. Find it in Recent instructions and choose Review & confirm before opening the patient link.';
    toast('Instruction saved. Review and confirm it before sharing.');
    await clinic();
  } catch (error) {
    status.hidden = false;
    status.dataset.state = 'error';
    status.textContent = `Could not save the instruction: ${error.message} If the page stopped responding, refresh Recent instructions before retrying.`;
    toast(error.message, true);
  } finally {
    form.dataset.submitting = 'false';
    button.disabled = false;
    button.innerHTML = 'Save for clinical review <span>→</span>';
  }
}

function clearCreateStatus(form) {
  const status = form.querySelector('#create-status');
  if (!status || status.hidden) return;
  status.hidden = true;
  status.textContent = '';
}

function modal(content) {
  const wrap = document.createElement('div'); wrap.className = 'overlay'; wrap.innerHTML = `<section class="dialog" role="dialog" aria-modal="true">${content}</section>`;
  wrap.addEventListener('click', (event) => { if (event.target === wrap) wrap.remove(); });
  document.body.append(wrap); wrap.querySelector('.close')?.focus(); return wrap;
}

function openConfirm(id) {
  const record = records.find((r) => r.id === id); if (!record) return;
  const wrap = modal(`<div class="dialog-top"><div><div class="eyebrow">Clinical review</div><h2>Review before sharing</h2></div><button class="close" aria-label="Close">×</button></div><p>Confirm that this wording matches what the clinician told <strong>${esc(record.name)}</strong>. CareRecall will repeat this exact wording to the patient.</p><div class="review-box">${esc(record.instruction)}</div><div class="field"><label for="clinician-name">Reviewing clinician</label><input id="clinician-name" value="Demo clinician" maxlength="80" /></div><p>Patient language: <strong>${esc(langNames[record.language] || record.languageName)}</strong>. Confirming creates a random patient access link.</p><div class="dialog-actions"><button class="ghost" data-close>Cancel</button><button class="primary" id="confirm-record">✓ Confirm instruction</button></div>`);
  wrap.querySelector('.close').onclick = () => wrap.remove(); wrap.querySelector('[data-close]').onclick = () => wrap.remove();
  wrap.querySelector('#confirm-record').onclick = async (event) => {
    const button = event.currentTarget; button.disabled = true; button.textContent = 'Confirming…';
    try { await api(`/api/clinic/records/${encodeURIComponent(id)}/confirm`, { method: 'POST', body: JSON.stringify({ clinician: wrap.querySelector('#clinician-name').value }) }); wrap.remove(); await clinic(); toast('Confirmed. You can now share the patient link or QR code.'); }
    catch (error) { button.disabled = false; button.textContent = '✓ Confirm instruction'; toast(error.message, true); }
  };
}

function openEdit(id) {
  const record = records.find((item) => item.id === id);
  if (!record) return;
  const wrap = modal(`<div class="dialog-top"><div><div class="eyebrow">Instruction revision</div><h2>Edit and send for review</h2></div><button class="close" aria-label="Close">×</button></div><p>Changes to a confirmed instruction invalidate its patient link, revoke caregiver links, and pause its enabled reminder. A clinician must approve this revision before it can be shared again. Patients and caregivers must receive the new link.</p><form id="edit-record-form"><div class="field"><label for="edit-patient-name">Patient name or demo ID</label><input id="edit-patient-name" name="name" maxlength="80" required value="${esc(record.name)}" /></div><div class="field"><label for="edit-language">Patient instruction language</label><select id="edit-language" name="language"><option value="en-IN" ${record.language === 'en-IN' ? 'selected' : ''}>English</option><option value="hi-IN" ${record.language === 'hi-IN' ? 'selected' : ''}>Hindi</option><option value="te-IN" ${record.language === 'te-IN' ? 'selected' : ''}>Telugu</option></select></div><div class="field"><label for="edit-instruction">Clinician’s exact wording</label><textarea id="edit-instruction" name="instruction" maxlength="500" required>${esc(record.instruction)}</textarea></div><div class="dialog-actions"><button type="button" class="ghost" data-close>Cancel</button><button class="primary" type="submit">Save revision for review</button></div></form>`);
  wrap.querySelector('.close').onclick = () => wrap.remove();
  wrap.querySelector('[data-close]').onclick = () => wrap.remove();
  wrap.querySelector('#edit-record-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true; button.textContent = 'Saving revision…';
    try {
      await api(`/api/clinic/records/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      wrap.remove(); await clinic();
      toast('Revision saved as a draft. Confirm it to create a new patient link.');
    } catch (error) { button.disabled = false; button.textContent = 'Save revision for review'; toast(error.message, true); }
  });
}

async function openVersionHistory(id) {
  try {
    const { versions } = await api(`/api/clinic/records/${encodeURIComponent(id)}/versions`);
    const entries = versions.length ? [...versions].reverse().map((version) => `<article class="version-entry"><div class="inbox-meta"><strong>Version ${esc(version.version)} · ${version.status === 'draft' ? 'Draft · needs approval' : 'Clinician approved'}</strong><span>${esc(new Date(version.approvedAt || version.createdAt).toLocaleString())}</span></div><p><strong>${esc(version.name || 'Patient')}</strong> · ${esc(langNames[version.language] || version.language || 'Language not recorded')}</p><blockquote>${esc(version.instruction)}</blockquote>${version.clinician ? `<p class="helper">Approved by ${esc(version.clinician)}</p>` : ''}</article>`).join('') : '<p class="empty">No saved revisions yet. Confirmed instructions will appear here after their first edit or approval.</p>';
    const wrap = modal(`<div class="dialog-top"><div><div class="eyebrow">Clinical history</div><h2>Instruction versions</h2></div><button class="close" aria-label="Close">×</button></div><div class="version-list">${entries}</div><div class="dialog-actions"><button class="secondary" data-close>Close history</button></div>`);
    wrap.querySelector('.close').onclick = () => wrap.remove();
    wrap.querySelector('[data-close]').onclick = () => wrap.remove();
  } catch (error) { toast(error.message, true); }
}

async function openQr(id) {
  try {
    const data = dataBackend === 'supabase'
      ? await api(`/api/clinic/records/${encodeURIComponent(id)}/share`, { method: 'POST', body: '{}' })
      : await api(`/api/qr/${encodeURIComponent(id)}`);
    const wrap = modal(`<div class="dialog-top"><div><div class="eyebrow">Patient access</div><h2>Scan to open instructions</h2></div><button class="close" aria-label="Close">×</button></div><div class="qr-layout"><img src="${esc(data.qr)}" alt="QR code linking to the confirmed patient instruction" /><div class="qr-details"><strong>${esc(data.url)}</strong><p>On the patient’s phone, open the regular Camera app and point it at this QR code on your laptop. The link opens this patient’s clinic-approved instructions directly; no separate patient account is needed.</p><div class="link-box">${esc(data.url)}</div><div class="dialog-actions"><button class="secondary" id="copy-link">▣ Copy link</button><a class="primary" href="${esc(data.url)}" target="_blank" rel="noreferrer">Open patient ↗</a></div></div></div>`);
    wrap.querySelector('.dialog').classList.add('qr-dialog');
    wrap.querySelector('.close').onclick = () => wrap.remove();
    wrap.querySelector('#copy-link').onclick = async () => { try { await navigator.clipboard.writeText(new URL(data.url, location.origin).href); toast('Patient link copied.'); } catch { toast('Copy is unavailable in this browser. Select the link to copy.', true); } };
  } catch (error) { toast(error.message, true); }
}

const patientCopy = {
  'en-IN': { heading: 'Your instructions, made clearer.', intro: 'Listen, then tell us what you understood.', instruction: 'Your confirmed instruction', listen: 'Listen to my instruction', replay: 'Play again', teach: 'Let’s check what you understood', teachIntro: 'There are no wrong answers. This helps us know if we should explain again.', question: 'When should you take this medicine?', speak: 'Tap to speak your answer', stop: 'Stop listening', transcript: 'Your answer (you can edit this)', submit: 'Check my answer', fallback: 'If speech is unavailable, type your answer here. Voice support depends on your browser and device.' },
  'hi-IN': { heading: 'आपके निर्देश, आसान भाषा में।', intro: 'सुनें, फिर बताएं कि आपने क्या समझा।', instruction: 'आपका पुष्ट निर्देश', listen: 'निर्देश सुनें', replay: 'फिर से सुनें', teach: 'आइए समझ की जाँच करें', teachIntro: 'कोई जवाब गलत नहीं है। इससे हमें पता चलेगा कि दोबारा समझाना है या नहीं।', question: 'यह दवा कब लेनी है?', speak: 'जवाब बोलने के लिए टैप करें', stop: 'सुनना बंद करें', transcript: 'आपका जवाब (आप इसे बदल सकते हैं)', submit: 'जवाब जाँचें', fallback: 'अगर आवाज़ की सुविधा उपलब्ध न हो, तो यहाँ जवाब लिखें।' },
  'te-IN': { heading: 'మీ సూచనలు, సులభంగా.', intro: 'విని, మీరు అర్థం చేసుకున్నది చెప్పండి.', instruction: 'మీ నిర్ధారించిన సూచన', listen: 'సూచన వినండి', replay: 'మళ్లీ వినండి', teach: 'మీరు అర్థం చేసుకున్నది చూద్దాం', teachIntro: 'తప్పు సమాధానాలు లేవు. మళ్లీ వివరించాలో తెలుసుకోవడానికి ఇది సహాయపడుతుంది.', question: 'ఈ మందు ఎప్పుడు తీసుకోవాలి?', speak: 'సమాధానం చెప్పడానికి తాకండి', stop: 'వినడం ఆపండి', transcript: 'మీ సమాధానం (మీరు సవరించవచ్చు)', submit: 'నా సమాధానం చూడండి', fallback: 'మాట్లాడే సౌకర్యం లేకపోతే, మీ సమాధానాన్ని ఇక్కడ టైప్ చేయండి.' },
};

async function patient() {
  shell('<main class="patient-main"><div class="loader"><span class="brand-mark">c</span><p>Loading your clinic instructions…</p></div></main>', true);
  const token = decodeURIComponent(location.pathname.slice(3));
  try {
    const health = await api('/api/health'); dataBackend = health.dataBackend || 'local-demo'; providerStatus = health.providers || providerStatus;
    activeRecord = (await api(`/api/patient/${encodeURIComponent(token)}`)).record; renderPatient(token);
  }
  catch (error) { shell(`<main class="patient-main"><div class="patient-welcome"><span class="brand-mark" style="margin:auto">c</span><h1>We couldn't open this link</h1></div><div class="alert">${esc(error.message)}</div><div class="patient-safety"><span>✳</span><div>Please contact your clinic to confirm your instructions or ask for a new link.</div></div></main>`, true); }
}

function renderPatient(token) {
  const lang = activeRecord.language || 'en-IN'; const copy = patientCopy[lang] || patientCopy['en-IN']; const demoCheck = ['understood', 'clarify', 'unclear'].includes(activeRecord.scenario); const question = activeRecord.scenario === 'clarify' ? 'before breakfast' : activeRecord.scenario === 'unclear' ? "I don't know" : '';
  const date = activeRecord.date ? new Date(`${activeRecord.date}T12:00:00`).toLocaleDateString(lang, { day: 'numeric', month: 'long', year: 'numeric' }) : '';
const teachBody = `<section class="patient-card teach-card"><div class="teach-title"><div class="stat-icon">✳</div><div><h2>${demoCheck ? copy.teach : 'Tell us what you understood'}</h2><p>${demoCheck ? copy.teachIntro : 'Say it in your own words. A clinic team member can review your response.'}</p></div></div>${demoCheck ? `<div class="question" lang="${esc(lang)}">${copy.question}</div>` : '<button class="secondary" type="button" id="replay-teach">◖)) &nbsp; Listen to the confirmed instruction</button>'}<button class="mic-button" id="mic"><span>●</span><span>${copy.speak}</span></button><div class="transcript-label">${copy.transcript}</div><textarea class="transcript" id="answer" maxlength="500" placeholder="${esc(question || '')}" aria-label="${copy.transcript}"></textarea><div class="assess-row"><span class="fallback">${copy.fallback}</span><button class="primary" id="assess">${demoCheck ? copy.submit : 'Send to my clinic'} →</button></div><p class="helper">${demoCheck ? 'This sample uses a narrow rule check. Other instructions are sent for human review and are not graded by CareRecall.' : 'CareRecall will not mark your answer correct or incorrect. Your clinic can follow up.'}</p><div id="result" aria-live="polite"></div><div id="teachback-history" aria-live="polite"></div></section>`;
  const content = `<main class="patient-main"><div class="patient-welcome"><div class="eyebrow">A note from your clinic</div><h1>${copy.heading}</h1><p>${copy.intro}</p></div><section class="patient-card"><div class="patient-card-head"><div><div class="patient-mini"><span>${esc(activeRecord.name)}</span><span>·</span><span>${esc(date)}</span></div></div><div class="confirmed-label"><span>✓</span> Clinic confirmed</div></div><div class="instruction-area"><div class="instruction-label">${copy.instruction}</div><p class="instruction-text" lang="${esc(lang)}">${esc(activeRecord.instruction)}</p><p class="translation-note">This is the exact wording confirmed by your clinic. Audio and speech recognition depend on your device and available language voices.</p><div class="patient-controls"><button class="primary" id="listen"><span>◖))</span> ${copy.listen}</button><button class="secondary" id="replay">↻ ${copy.replay}</button></div></div></section>${teachBody}<section class="patient-card reminder-card"><div class="reminder-head"><div><div class="eyebrow">YOUR DAILY ROUTINE</div><h2>Set a reminder</h2><p>Choose a time that works for you.</p></div><label class="reminder-toggle" aria-label="Turn reminder on or off"><input type="checkbox" name="enabled" form="reminder-form" /><span></span></label></div><div class="digital-clock-panel"><div class="digital-clock-top"><span class="digital-clock-dot"></span><span>REMINDER TIME</span><span class="digital-clock-badge">DAILY</span></div><div id="clock-wheels" class="flip-clock-wheels" aria-label="Change reminder time"></div><span id="clock-time-accessible" class="sr-only" aria-live="polite">9:00 AM</span><div class="digital-clock-caption">A calm nudge to revisit your clinic’s instructions</div></div><form id="reminder-form" class="reminder-settings"><input id="reminder-time" name="time" type="hidden" value="09:00" /><button class="primary" type="submit"><span>◷</span> Save reminder</button><p class="reminder-note">Browser-only demo: alerts work only while this page stays open. No medicine schedule is inferred.</p></form><p id="reminder-status" class="helper" aria-live="polite"></p></section><section class="patient-card clarify-card"><div class="teach-title"><div class="stat-icon">?</div><div><h2>Ask your clinic a question</h2><p>Your question goes to your clinic team for a human reply. CareRecall does not send medical advice automatically.</p></div></div><form id="clarification-form"><label class="transcript-label" for="clinic-question">Your question</label><textarea class="transcript" id="clinic-question" name="question" maxlength="1200" required minlength="3" placeholder="Tell your clinic what you would like clarified"></textarea><button class="secondary" type="submit">Send question</button></form><div id="patient-clarifications" aria-live="polite"></div></section><section class="patient-card clarify-card caregiver-card"><div class="teach-title"><div class="stat-icon">♡</div><div><h2>Share read-only access with a caregiver</h2><p>Caregiver access expires after 7 days and can be revoked here.</p></div></div><form id="caregiver-form"><label for="caregiver-label">Caregiver name or relationship</label><input class="transcript" id="caregiver-label" name="label" maxlength="80" minlength="2" required placeholder="For example, my daughter" /><label class="consent-check"><input type="checkbox" name="consent" required /> I agree to share these confirmed instructions with this caregiver.</label><button class="secondary" type="submit">Create caregiver link</button></form><div id="caregiver-created" aria-live="polite"></div><div id="caregiver-list"></div></section><div class="patient-safety"><span>✳</span><div><strong>Need to check something?</strong>If the instruction is unclear or does not match what you remember, please contact your clinic. This tool cannot give medical advice.</div></div></main>`;
  shell(content + patientVoiceUi(lang), true);
  animatePatientSections();
  const speak = () => say(`${copy.instruction}. ${activeRecord.instruction}`, lang);
  document.querySelector('#listen').onclick = speak; document.querySelector('#replay').onclick = speak;
  document.querySelector('#clarification-form').addEventListener('submit', (event) => sendClarification(event, token));
  document.querySelector('#caregiver-form').addEventListener('submit', (event) => createCaregiverGrant(event, token));
  setupReminder(token);
  loadPatientClarifications(token);
  loadCaregiverGrants(token);
  answerInputMethod = 'typed';
  document.querySelector('#answer').addEventListener('input', () => { answerInputMethod = 'typed'; });
  document.querySelector('#mic').onclick = startListening;
  document.querySelector('#assess').onclick = () => assess(token);
  if (question) document.querySelector('#answer').value = question;
  if (!demoCheck) { document.querySelector('#replay-teach').onclick = speak; loadTeachbacks(token); }
  setupPatientVoiceAssistant(token, lang);
}

const voiceAssistantCopy = {
  'en-IN': { open: 'Talk to CareRecall', title: 'Ask about your clinic instruction', start: 'Start speaking', stop: 'Stop listening', consent: 'I agree to send my question and the clinic-approved instruction to the configured AI provider for this response.', ask: 'Get a voice answer', clinic: 'Ask my clinic instead', source: 'Clinic-approved wording', unavailable: 'Voice AI is not configured yet. You can ask your clinic below.' },
  'hi-IN': { open: 'CareRecall से बात करें', title: 'क्लिनिक के निर्देश के बारे में पूछें', start: 'बोलना शुरू करें', stop: 'सुनना बंद करें', consent: 'मैं इस जवाब के लिए अपना सवाल और क्लिनिक के पुष्ट निर्देश कॉन्फ़िगर किए गए AI प्रदाता को भेजने की सहमति देता/देती हूँ।', ask: 'आवाज़ में जवाब पाएँ', clinic: 'इसके बजाय क्लिनिक से पूछें', source: 'क्लिनिक द्वारा पुष्ट शब्द', unavailable: 'वॉइस AI अभी सेट नहीं है। आप नीचे क्लिनिक से पूछ सकते हैं।' },
  'te-IN': { open: 'CareRecallతో మాట్లాడండి', title: 'క్లినిక్ సూచన గురించి అడగండి', start: 'మాట్లాడటం ప్రారంభించండి', stop: 'వినడం ఆపండి', consent: 'ఈ సమాధానం కోసం నా ప్రశ్నను మరియు క్లినిక్ నిర్ధారించిన సూచనను కాన్ఫిగర్ చేసిన AI ప్రొవైడర్‌కు పంపడానికి నేను అంగీకరిస్తున్నాను.', ask: 'వాయిస్ సమాధానం పొందండి', clinic: 'క్లినిక్‌ను అడగండి', source: 'క్లినిక్ నిర్ధారించిన మాటలు', unavailable: 'వాయిస్ AI ఇంకా సెటప్ కాలేదు. దిగువన క్లినిక్‌ను అడగవచ్చు.' },
};

function patientVoiceUi(language) {
  const copy = voiceAssistantCopy[language] || voiceAssistantCopy['en-IN'];
  const aiAvailability = providerStatus.extraction
    ? '<p class="voice-provider-status">Voice AI is configured. Provider availability is checked when you ask; each request needs your consent.</p>'
    : `<p class="voice-provider-status is-unavailable">${esc(copy.unavailable)}</p>`;
  return `<button class="voice-assistant-fab" id="voice-open" type="button" aria-haspopup="dialog" aria-controls="voice-dialog"><img src="/care-recall-mark.svg" alt="" /><span>${esc(copy.open)}</span></button><div class="voice-assistant" id="voice-dialog" hidden><button class="voice-assistant-backdrop" type="button" data-voice-close aria-label="Close voice assistant"></button><section class="voice-assistant-sheet" role="dialog" aria-modal="true" aria-labelledby="voice-title" lang="${esc(language)}" tabindex="-1"><div class="voice-assistant-head"><div><span class="eyebrow">VOICE HELP</span><h2 id="voice-title">${esc(copy.title)}</h2></div><button class="close" type="button" data-voice-close aria-label="Close">×</button></div><p class="voice-assistant-note">I can only repeat wording that your clinic approved. I cannot diagnose or suggest medicine changes. If the note does not answer, I’ll help you ask your clinic.</p>${aiAvailability}<div class="voice-flow" id="voice-flow" data-step="speak" aria-label="Speak, review your transcript, then get an answer"><span class="is-current" data-voice-step="speak"><i>1</i> Speak</span><span data-voice-step="review"><i>2</i> Review</span><span data-voice-step="answer"><i>3</i> Answer</span></div><label class="transcript-label" for="voice-question">Your question <span class="voice-live-caption" id="voice-live-caption">Type or speak</span></label><textarea class="transcript" id="voice-question" maxlength="600" placeholder="Your spoken words will appear here…" aria-label="Your question"></textarea><button class="voice-record-button" id="voice-record" type="button" aria-pressed="false"><span class="voice-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>${esc(copy.start)}</span></button><p class="voice-assistant-note">As you speak, recognized words appear in the box above. You can edit the transcript before sending. Audio is not saved by CareRecall; your browser may use its own speech service.</p><label class="voice-consent"><input id="voice-consent" type="checkbox" ${providerStatus.extraction ? '' : 'disabled'} /> <span>${esc(copy.consent)}</span></label><p class="voice-assistant-note">The AI sees only your question and this confirmed instruction. Its response must quote the clinic-approved wording exactly.</p><div class="voice-assistant-actions"><button class="primary" id="voice-ask" type="button" ${providerStatus.extraction ? '' : 'disabled'}>${esc(copy.ask)}</button><button class="secondary" id="voice-send-clinic" type="button">${esc(copy.clinic)}</button></div><div class="voice-answer" id="voice-result" role="status" aria-live="polite"></div><button class="secondary" id="voice-speak" type="button" hidden>◖)) &nbsp; Read answer aloud</button></section></div>`;
}

function setupPatientVoiceAssistant(token, language) {
  const dialog = document.querySelector('#voice-dialog');
  const question = document.querySelector('#voice-question');
  const result = document.querySelector('#voice-result');
  const recordButton = document.querySelector('#voice-record');
  const askButton = document.querySelector('#voice-ask');
  const clinicButton = document.querySelector('#voice-send-clinic');
  const speakButton = document.querySelector('#voice-speak');
  const flow = document.querySelector('#voice-flow');
  const liveCaption = document.querySelector('#voice-live-caption');
  const speechLanguageOptions = [
    ['en-IN', 'English (India)'], ['en-US', 'English (US)'], ['hi-IN', 'Hindi'], ['te-IN', 'Telugu'],
  ];
  const defaultSpeechLanguage = speechLanguageOptions.some(([code]) => code === language) ? language : 'en-IN';
  const languageLabel = document.createElement('label');
  languageLabel.className = 'voice-language-control';
  languageLabel.htmlFor = 'voice-language';
  languageLabel.innerHTML = `Spoken language <select id="voice-language" aria-label="Choose the language you will speak">${speechLanguageOptions.map(([code, label]) => `<option value="${code}" ${code === defaultSpeechLanguage ? 'selected' : ''}>${label}</option>`).join('')}</select><small>Choose the language you will speak; recognition quality depends on your browser.</small>`;
  flow.before(languageLabel);
  const alternativesPanel = document.createElement('div');
  alternativesPanel.className = 'voice-alternatives';
  alternativesPanel.hidden = true;
  question.after(alternativesPanel);
  const speechLanguage = languageLabel.querySelector('#voice-language');
  let voiceRecognition = null;
  let listeningRequested = false;
  let recognitionFailed = false;
  let recognitionRestartTimer = null;
  let priorFinalTranscript = '';
  let latestAnswer = '';
  let previousBodyOverflow = '';
  let questionRevision = 0;
  question.addEventListener('input', () => {
    // A previous answer or clinic handoff belongs to the old question only.
    // Clear it immediately so stale answer audio/status cannot be mistaken for
    // a response to the text currently being edited.
    questionRevision += 1;
    latestAnswer = '';
    if (window.speechSynthesis?.speaking) window.speechSynthesis.cancel();
    speakButton.hidden = true;
    speakButton.disabled = false;
    speakButton.textContent = '◖))  Read answer aloud';
    clinicButton.hidden = true;
    askButton.disabled = false;
    result.textContent = '';
    liveCaption.textContent = question.value.trim() ? 'Ready to review' : 'Type or speak';
    setVoiceStep(question.value.trim() ? 'review' : 'speak');
  });
  const close = () => {
    listeningRequested = false;
    clearTimeout(recognitionRestartTimer);
    if (voiceRecognition) { try { voiceRecognition.stop(); } catch { /* Already stopped. */ } }
    dialog.hidden = true;
    document.body.style.overflow = previousBodyOverflow;
    document.querySelector('#voice-open').focus();
  };
  document.querySelector('#voice-open').addEventListener('click', () => {
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.hidden = false;
    question.focus();
  });
  clinicButton.hidden = false;
  dialog.querySelectorAll('[data-voice-close]').forEach((button) => button.addEventListener('click', close));
  const setVoiceStep = (step) => { flow.dataset.step = step; flow.querySelectorAll('[data-voice-step]').forEach((item) => { item.classList.toggle('is-current', item.dataset.voiceStep === step); item.classList.toggle('is-done', ['review', 'answer'].includes(step) && item.dataset.voiceStep === 'speak' || step === 'answer' && item.dataset.voiceStep === 'review'); }); };
  question.addEventListener('input', () => { alternativesPanel.hidden = true; });
  alternativesPanel.addEventListener('click', (event) => {
    const choice = event.target.closest('button[data-source][data-choice]');
    if (!choice) return;
    const source = choice.dataset.source;
    const at = question.value.indexOf(source);
    if (at < 0) return;
    question.value = `${question.value.slice(0, at)}${choice.dataset.choice}${question.value.slice(at + source.length)}`;
    alternativesPanel.hidden = true;
    setVoiceStep('review');
    liveCaption.textContent = 'Alternative selected';
    result.textContent = 'Transcript updated. Review it and correct any names or numbers before continuing.';
    question.focus();
  });
  document.addEventListener('keydown', (event) => {
    if (dialog.hidden) return;
    if (event.key === 'Escape') { close(); return; }
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll('button:not([disabled]):not([hidden]), input:not([disabled]), textarea:not([disabled])')];
    const first = focusable[0]; const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  });
  recordButton.addEventListener('click', () => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) { question.focus(); result.textContent = 'Speech recognition is unavailable in this browser. Type your question instead.'; return; }
    if (listeningRequested) {
      listeningRequested = false;
      clearTimeout(recognitionRestartTimer);
      if (voiceRecognition) { try { voiceRecognition.stop(); } catch { /* It may already be ending. */ } }
      recordButton.classList.remove('listening');
      recordButton.setAttribute('aria-pressed', 'false');
      recordButton.querySelector('span:last-child').textContent = (voiceAssistantCopy[language] || voiceAssistantCopy['en-IN']).start;
      liveCaption.textContent = 'Review transcript';
      if (question.value.trim()) { setVoiceStep('review'); result.textContent = 'Listening stopped. Review your transcript above before sending.'; }
      return;
    }
    listeningRequested = true;
    recognitionFailed = false;
    question.value = '';
    priorFinalTranscript = '';
    alternativesPanel.hidden = true;
    setVoiceStep('speak');
    const startRecognition = () => {
      if (!listeningRequested || recognitionFailed) return;
      const recognition = new Recognition();
      let finalTranscript = '';
      voiceRecognition = recognition;
      recognition.lang = speechLanguage.value;
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 5;
      recognition.onresult = (event) => {
        const parts = [...event.results].map((item) => ({ text: item[0]?.transcript || '', final: item.isFinal }));
        finalTranscript = parts.filter((part) => part.final).map((part) => part.text).join(' ').replace(/\s+/g, ' ').trim();
        const interimTranscript = parts.filter((part) => !part.final).map((part) => part.text).join(' ').replace(/\s+/g, ' ').trim();
        question.value = [priorFinalTranscript, finalTranscript, interimTranscript].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
        const hasInterim = Boolean(interimTranscript);
        const choices = [...event.results].filter((item) => item.isFinal && item.length > 1).flatMap((item) => [...item].slice(1).map((alternative) => ({ source: item[0]?.transcript?.trim(), choice: alternative.transcript?.trim() }))).filter((item) => item.source && item.choice && item.choice !== item.source);
        const uniqueChoices = [...new Map(choices.map((item) => [`${item.source}\n${item.choice}`, item])).values()].slice(0, 4);
        alternativesPanel.innerHTML = uniqueChoices.length
          ? `<span>Possible corrections (tap to replace):</span>${uniqueChoices.map((item) => `<button type="button" data-source="${esc(item.source)}" data-choice="${esc(item.choice)}">${esc(item.choice)}</button>`).join('')}`
          : '';
        alternativesPanel.hidden = uniqueChoices.length === 0;
        liveCaption.textContent = hasInterim ? 'Live transcript' : 'Transcript captured';
        result.textContent = hasInterim ? 'Hearing you… your words are appearing above.' : 'Review the transcript, especially names and numbers. You can edit it before continuing.';
      };
      recognition.onerror = (event) => {
      const messages = {
        'not-allowed': 'Microphone permission is blocked. Allow it for this site in your browser settings, then try again.',
        'service-not-allowed': 'This browser does not allow its speech service here. Try Chrome on localhost or type your question.',
        'no-speech': 'I did not hear speech yet. Keep listening and speak after the tone, or tap Stop listening.',
        'audio-capture': 'No microphone input is available. Check that a microphone is connected and selected in Windows.',
        network: 'The browser speech service could not connect. Check your internet connection or type your question.',
        'language-not-supported': 'Speech recognition does not support this selected language in this browser. Type your question instead.',
        aborted: 'Listening stopped. Tap Start speaking to try again.',
      };
        if (event.error === 'no-speech' || event.error === 'aborted') {
          result.textContent = messages[event.error];
          return;
        }
        recognitionFailed = true;
        listeningRequested = false;
        liveCaption.textContent = 'Type or try again';
        speechLanguage.disabled = false;
        recordButton.classList.remove('listening');
        recordButton.setAttribute('aria-pressed', 'false');
        recordButton.querySelector('span:last-child').textContent = (voiceAssistantCopy[language] || voiceAssistantCopy['en-IN']).start;
        result.textContent = messages[event.error] || `Speech recognition failed (${event.error || 'unknown error'}). Type your question instead.`;
      };
      recognition.onstart = () => {
        result.textContent = 'Listening… speak naturally. Your words will appear above as they are recognized.';
        liveCaption.textContent = 'Listening live';
        speechLanguage.disabled = true;
        recordButton.classList.add('listening');
        recordButton.setAttribute('aria-pressed', 'true');
        recordButton.querySelector('span:last-child').textContent = (voiceAssistantCopy[language] || voiceAssistantCopy['en-IN']).stop;
      };
      recognition.onspeechstart = () => { liveCaption.textContent = 'Hearing your voice'; };
      recognition.onspeechend = () => { liveCaption.textContent = 'Finishing words…'; };
      recognition.onnomatch = () => { result.textContent = 'I could not recognize those words. Try again or type your question.'; };
      recognition.onend = () => {
        if (voiceRecognition === recognition) voiceRecognition = null;
        if (finalTranscript) priorFinalTranscript = [priorFinalTranscript, finalTranscript].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
        if (listeningRequested && !recognitionFailed) {
          question.value = priorFinalTranscript;
          // Some browsers end a recognition session after a short silence. Keep the
          // user's explicit listening session alive until they press Stop.
          recognitionRestartTimer = setTimeout(startRecognition, 250);
          return;
        }
        recordButton.classList.remove('listening');
        recordButton.setAttribute('aria-pressed', 'false');
        speechLanguage.disabled = false;
        recordButton.querySelector('span:last-child').textContent = (voiceAssistantCopy[language] || voiceAssistantCopy['en-IN']).start;
        if (!recognitionFailed && question.value.trim()) { setVoiceStep('review'); liveCaption.textContent = 'Transcript captured'; result.textContent = 'Question captured. Review it, then choose whether to send it to the AI.'; }
      };
      try { recognition.start(); }
      catch (error) {
        if (voiceRecognition === recognition) voiceRecognition = null;
        recognitionFailed = true;
        listeningRequested = false;
        recordButton.classList.remove('listening');
        recordButton.setAttribute('aria-pressed', 'false');
        liveCaption.textContent = 'Type or try again';
        speechLanguage.disabled = false;
        recordButton.querySelector('span:last-child').textContent = (voiceAssistantCopy[language] || voiceAssistantCopy['en-IN']).start;
        result.textContent = error?.name === 'NotAllowedError'
          ? 'Microphone permission is blocked. Allow it for this site in your browser settings, then try again.'
          : `The microphone could not start${error?.name ? ` (${error.name})` : ''}. Check browser support or type your question.`;
      }
    };
    startRecognition();
  });
  askButton.addEventListener('click', async () => {
    if (!question.value.trim()) { result.textContent = 'Say or type your question first.'; question.focus(); return; }
    if (!document.querySelector('#voice-consent').checked) { result.textContent = 'Please review and check the consent box before sending this question to AI.'; return; }
    const submittedRevision = questionRevision;
    askButton.disabled = true;
    clinicButton.hidden = true;
    speakButton.hidden = true;
    latestAnswer = '';
    if (window.speechSynthesis?.speaking) window.speechSynthesis.cancel();
    result.textContent = 'Checking only the instruction your clinic approved…';
    setVoiceStep('answer');
    liveCaption.textContent = 'Checking approved wording';
    try {
      const response = await api(`/api/patient/${encodeURIComponent(token)}/voice-answer`, { method: 'POST', body: JSON.stringify({ question: question.value.trim(), consent: true }) });
      if (submittedRevision !== questionRevision) return;
      if (response.status === 'answered') {
        latestAnswer = response.answer;
        result.innerHTML = `<strong>${esc((voiceAssistantCopy[language] || voiceAssistantCopy['en-IN']).source)}:</strong><blockquote>${esc(response.sourceQuote)}</blockquote>`;
        speakButton.hidden = false;
      } else {
        result.textContent = response.message || (voiceAssistantCopy[language] || voiceAssistantCopy['en-IN']).unavailable;
        liveCaption.textContent = 'Clinic can help';
        clinicButton.hidden = false;
      }
    } catch (error) {
      if (submittedRevision !== questionRevision) return;
      result.textContent = error.message;
      liveCaption.textContent = 'AI unavailable';
      clinicButton.hidden = false;
    } finally { if (submittedRevision === questionRevision) askButton.disabled = false; }
  });
  speakButton.addEventListener('click', () => {
    if (window.speechSynthesis?.speaking) {
      window.speechSynthesis.cancel();
      speakButton.disabled = false;
      speakButton.textContent = '◖))  Read answer aloud';
      liveCaption.textContent = 'Answer ready';
      return;
    }
    speakButton.disabled = true;
    speakButton.textContent = 'Preparing audio…';
    const started = say(latestAnswer, language, (state) => {
      if (state === 'start') {
        speakButton.disabled = false;
        speakButton.textContent = 'Stop speaking';
        liveCaption.textContent = 'Speaking answer';
      } else if (state === 'end') {
        speakButton.disabled = false;
        speakButton.textContent = '◖))  Read answer aloud';
        liveCaption.textContent = 'Answer ready';
      } else if (state === 'error' || state === 'unsupported') {
        speakButton.disabled = false;
        speakButton.textContent = '◖))  Read answer aloud';
        liveCaption.textContent = 'Audio unavailable';
        result.insertAdjacentHTML('beforeend', '<p class="voice-audio-error">Audio could not play on this browser. Read the clinic-approved quote above.</p>');
      }
    });
    if (!started) speakButton.disabled = false;
  });
  clinicButton.addEventListener('click', async () => {
    if (!question.value.trim()) return;
    const submittedRevision = questionRevision;
    clinicButton.disabled = true;
    speakButton.hidden = true;
    latestAnswer = '';
    if (window.speechSynthesis?.speaking) window.speechSynthesis.cancel();
    try {
      await api(`/api/patient/${encodeURIComponent(token)}/clarifications`, { method: 'POST', body: JSON.stringify({ question: question.value.trim() }) });
      if (submittedRevision !== questionRevision) return;
      result.textContent = 'Your question was sent to the clinic team. They will reply here when they can.';
      setVoiceStep('answer');
      liveCaption.textContent = 'Sent to clinic';
      clinicButton.hidden = true;
      loadPatientClarifications(token);
    } catch (error) { if (submittedRevision === questionRevision) result.textContent = error.message; }
    finally { clinicButton.disabled = false; }
  });
}

async function setupReminder(token) {
  const form = document.querySelector('#reminder-form');
  const status = document.querySelector('#reminder-status');
  try {
    const { preference } = await api(`/api/patient/${encodeURIComponent(token)}/reminders`);
    form.elements.enabled.checked = preference.enabled; form.elements.time.value = preference.time;
  } catch (error) { status.textContent = error.message; return; }
  updateClockPreview(form.elements.time.value);
  const wheels = document.querySelector('#clock-wheels');
  let pendingScroll = null; let suppressClick = false; let dragState = null; let ignoreWheelScroll = false;
  const setFromWheel = (wheel, value) => {
    const [hours, minutes] = form.elements.time.value.split(':').map(Number);
    let hour12 = hours % 12 || 12; let minute = minutes; let meridiem = hours >= 12 ? 'PM' : 'AM';
    if (wheel === 'hour') hour12 = Number(value);
    if (wheel === 'minute') minute = Number(value);
    if (wheel === 'period') meridiem = value;
    const hours24 = (hour12 % 12) + (meridiem === 'PM' ? 12 : 0);
    ignoreWheelScroll = true;
    form.elements.time.value = `${String(hours24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    updateClockPreview(form.elements.time.value);
    window.setTimeout(() => { ignoreWheelScroll = false; }, 180);
  };
  wheels.addEventListener('scroll', (event) => {
    const list = event.target.closest?.('.flip-wheel-list');
    if (!list || ignoreWheelScroll) return;
    window.clearTimeout(pendingScroll);
    pendingScroll = window.setTimeout(() => {
      const options = [...list.querySelectorAll('.flip-wheel-option')];
      const center = list.scrollTop + list.clientHeight / 2;
      const selected = options.reduce((best, option) => Math.abs(option.offsetTop + option.offsetHeight / 2 - center) < Math.abs(best.offsetTop + best.offsetHeight / 2 - center) ? option : best);
      if (selected && !selected.classList.contains('is-current')) setFromWheel(selected.dataset.wheel, selected.dataset.value);
    }, 110);
  }, true);
  wheels.addEventListener('keydown', (event) => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const list = event.target.closest('.flip-wheel-list');
    if (!list) return;
    event.preventDefault();
    const options = [...list.querySelectorAll('.flip-wheel-option')];
    const current = options.findIndex((option) => option.classList.contains('is-current'));
    const next = options[(current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length];
    setFromWheel(next.dataset.wheel, next.dataset.value);
  });
  wheels.addEventListener('pointerdown', (event) => {
    const list = event.target.closest('.flip-wheel-list');
    if (!list || event.pointerType !== 'mouse' || event.button !== 0) return;
    dragState = { list, y: event.clientY, top: list.scrollTop, moved: false };
    list.setPointerCapture(event.pointerId);
  });
  wheels.addEventListener('pointermove', (event) => {
    if (!dragState || !dragState.list.hasPointerCapture(event.pointerId)) return;
    const delta = event.clientY - dragState.y;
    if (Math.abs(delta) > 4) dragState.moved = true;
    dragState.list.scrollTop = dragState.top - delta;
  });
  wheels.addEventListener('pointerup', () => {
    if (dragState?.moved) { suppressClick = true; window.setTimeout(() => { suppressClick = false; }, 160); }
    dragState = null;
  });
  wheels.addEventListener('click', (event) => {
    if (suppressClick) { event.preventDefault(); return; }
    const option = event.target.closest('[data-wheel][data-value]');
    if (!option) return;
    setFromWheel(option.dataset.wheel, option.dataset.value);
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const enabled = form.elements.enabled.checked;
    const saveButton = form.querySelector('button[type="submit"]');
    saveButton.disabled = true;
    saveButton.classList.remove('is-saved');
    saveButton.innerHTML = '<span class="save-spinner" aria-hidden="true"></span> Saving…';
    try {
      const { preference } = await api(`/api/patient/${encodeURIComponent(token)}/reminders`, { method: 'PUT', body: JSON.stringify({ enabled, time: form.elements.time.value, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }) });
      let backgroundReady = false;
      if (preference.enabled) backgroundReady = await setBackgroundReminder(token, true);
      else await setBackgroundReminder(token, false);
      status.textContent = preference.enabled
        ? backgroundReady ? `Saved for ${preference.time}. Background notifications are enabled on this device.` : `Saved for ${preference.time}. Keep this page open for a browser-only alert; background notifications are not enabled on this device.`
        : 'Reminder preference turned off.';
      if (preference.enabled && !backgroundReady) startBrowserReminder(preference.time, status);
      else if (window.careRecallReminderTimer) clearInterval(window.careRecallReminderTimer);
      saveButton.classList.add('is-saved');
      saveButton.innerHTML = '<span aria-hidden="true">✓</span> Reminder saved';
      window.setTimeout(() => { saveButton.classList.remove('is-saved'); saveButton.innerHTML = '<span>◷</span> Save reminder'; }, 1800);
    } catch (error) { toast(error.message, true); saveButton.innerHTML = '<span>◷</span> Save reminder'; }
    finally { saveButton.disabled = false; }
  });
  if (form.elements.enabled.checked) {
    const backgroundReady = await setBackgroundReminder(token, true, false);
    if (!backgroundReady) startBrowserReminder(form.elements.time.value, status);
  }
}

function decodeVapidPublicKey(value) {
  const padded = `${value.replace(/-/g, '+').replace(/_/g, '/')}${'='.repeat((4 - value.length % 4) % 4)}`;
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

async function setBackgroundReminder(token, enabled, askForPermission = true) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return false;
  let registration;
  try {
    registration = await navigator.serviceWorker.register('/sw.js');
    if (!enabled) {
      const existing = await registration.pushManager.getSubscription();
      await api(`/api/patient/${encodeURIComponent(token)}/push-subscription`, { method: 'PUT', body: JSON.stringify({ enabled: false }) }).catch(() => {});
      if (existing) await existing.unsubscribe();
      return false;
    }
    const config = await api('/api/patient/push-config');
    if (!config.available || !config.publicKey) return false;
    const permission = Notification.permission === 'granted' ? 'granted' : askForPermission ? await Notification.requestPermission() : Notification.permission;
    if (permission !== 'granted') return false;
    const subscription = await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeVapidPublicKey(config.publicKey) });
    try {
      const result = await api(`/api/patient/${encodeURIComponent(token)}/push-subscription`, { method: 'PUT', body: JSON.stringify({ enabled: true, subscription: subscription.toJSON() }) });
      return result.delivery === 'web-push-configured';
    } catch (error) {
      await subscription.unsubscribe();
      throw error;
    }
  } catch (error) {
    if (error.status === 503) return false;
    toast(error.message || 'Background notifications could not be enabled on this device.', true);
    return false;
  }
}

function updateClockPreview(time) {
  if (!/^\d\d:\d\d$/.test(time || '')) return;
  const [hours, minutes] = time.split(':').map(Number);
  const hour12 = hours % 12 || 12;
  const meridiem = hours >= 12 ? 'PM' : 'AM';
  const hourText = String(hour12).padStart(2, '0');
  const minuteText = String(minutes).padStart(2, '0');
  const wheelOptions = (wheel, values, current, label) => {
    const index = values.indexOf(current);
    return `<div class="flip-wheel" role="group" aria-label="${label}"><span class="flip-wheel-label">${label}</span><div class="flip-wheel-list" data-wheel-list="${wheel}" tabindex="0" aria-label="Scroll to choose ${label.toLowerCase()}">${values.map((value, row) => `<button type="button" class="flip-wheel-option${row === index ? ' is-current' : ''}" data-wheel="${wheel}" data-value="${value}" aria-pressed="${row === index}">${wheel === 'minute' ? String(value).padStart(2, '0') : value}</button>`).join('')}</div></div>`;
  };
  const wheels = document.querySelector('#clock-wheels');
  wheels.innerHTML = `${wheelOptions('hour', Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')), hourText, 'Hour')}${wheelOptions('minute', Array.from({ length: 60 }, (_, i) => i), minutes, 'Minute')}${wheelOptions('period', ['AM', 'PM'], meridiem, 'AM or PM')}`;
  wheels.querySelectorAll('.flip-wheel-list').forEach((list) => {
    const selectedIndex = [...list.children].findIndex((option) => option.classList.contains('is-current'));
    list.scrollTop = Math.max(0, selectedIndex * 42);
  });
  document.querySelector('#clock-time-accessible').textContent = `${hour12}:${minuteText} ${meridiem}`;
}

function animateDashboardCounts() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.querySelectorAll('.count-number').forEach((element) => {
    const target = Number(element.dataset.countTo) || 0;
    if (reducedMotion || target === 0) { element.textContent = String(target); return; }
    const start = performance.now(); const duration = 700;
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - ((1 - progress) ** 3);
      element.textContent = String(Math.round(target * eased));
      if (progress < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

function animateClinicSections() {
  const sections = document.querySelectorAll('.intro-hero,.inbox-card,.greeting,.stats,.content-grid > .card,.content-grid > .side-stack,.safety');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  sections.forEach((section, index) => {
    section.classList.add('motion-reveal');
    section.style.setProperty('--reveal-delay', `${Math.min(index * 55, 330)}ms`);
  });
  document.querySelectorAll('.stats .stat,.record,.scenario,.inbox-item').forEach((item, index) => {
    item.style.setProperty('--stagger-delay', `${Math.min(index * 75, 375)}ms`);
  });
  if (reducedMotion || !('IntersectionObserver' in window)) {
    sections.forEach((section) => section.classList.add('is-visible'));
    animateDashboardCounts();
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      if (entry.target.matches('.stats')) animateDashboardCounts();
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.08, rootMargin: '0px 0px -24px 0px' });
  sections.forEach((section) => observer.observe(section));
}

function animatePatientSections() {
  const sections = document.querySelectorAll('.patient-welcome,.patient-main > .patient-card,.patient-main > .patient-safety');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  sections.forEach((section, index) => {
    section.classList.add('motion-reveal');
    section.style.setProperty('--reveal-delay', `${Math.min(index * 75, 360)}ms`);
  });
  if (reducedMotion || !('IntersectionObserver' in window)) {
    sections.forEach((section) => section.classList.add('is-visible'));
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.1, rootMargin: '0px 0px -28px 0px' });
  sections.forEach((section) => observer.observe(section));
}

async function loadTeachbacks(token) {
  const host = document.querySelector('#teachback-history');
  try {
    const { responses } = await api(`/api/patient/${encodeURIComponent(token)}/teach-backs`);
    host.innerHTML = responses.map((item) => `<article class="patient-question"><p><strong>Sent ${esc(new Date(item.createdAt).toLocaleString())}</strong>${item.status === 'answered' ? `Clinic follow-up: ${esc(item.response)}` : 'Waiting for a clinic team member to review your response.'}</p></article>`).join('');
  } catch (error) { host.textContent = error.message; }
}

function startBrowserReminder(time, status) {
  if (window.careRecallReminderTimer) clearInterval(window.careRecallReminderTimer);
  window.careRecallReminderTimer = setInterval(() => {
    const now = new Date(); const key = `care-recall-reminded-${now.toDateString()}-${time}`;
    if (`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}` !== time || sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    if ('Notification' in window && Notification.permission === 'granted') new Notification('CareRecall reminder', { body: 'Open your clinic instructions.' });
    else if (status) status.textContent = 'It is your saved reminder time. Open this page to review your clinic instructions.';
  }, 20_000);
}

async function loadPatientClarifications(token) {
  const host = document.querySelector('#patient-clarifications');
  try {
    const { requests } = await api(`/api/patient/${encodeURIComponent(token)}/clarifications`);
    host.innerHTML = requests.length ? requests.map((item) => `<article class="patient-question"><p><strong>Your question</strong>${esc(item.question)}</p><span class="status ${item.status === 'answered' ? 'confirmed' : 'entered'}">${item.status === 'answered' ? 'Clinic replied' : 'Waiting for clinic'}</span>${item.response ? `<p><strong>Clinic reply</strong>${esc(item.response)}</p>` : ''}</article>`).join('') : '';
  } catch (error) { host.textContent = error.message; }
}

async function sendClarification(event, token) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api(`/api/patient/${encodeURIComponent(token)}/clarifications`, { method: 'POST', body: JSON.stringify({ question: new FormData(form).get('question') }) });
    form.reset();
    await loadPatientClarifications(token);
    toast('Your question was added to your clinic team.');
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}

async function createCaregiverGrant(event, token) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  const fields = new FormData(form);
  try {
    const { grant } = await api(`/api/patient/${encodeURIComponent(token)}/caregivers`, { method: 'POST', body: JSON.stringify({ label: fields.get('label'), consent: fields.get('consent') === 'on' }) });
    const url = new URL(grant.accessUrl, location.origin).href;
    const host = document.querySelector('#caregiver-created');
    host.innerHTML = `<div class="grant-created"><strong>Caregiver link created</strong><p>Copy this link now. It is only shown at creation.</p><a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(url)}</a><button type="button" class="secondary" id="copy-caregiver-link">Copy link</button><span>Expires ${esc(new Date(grant.expiresAt).toLocaleString())}</span></div>`;
    host.querySelector('#copy-caregiver-link').onclick = async () => { try { await navigator.clipboard.writeText(url); toast('Caregiver link copied.'); } catch { toast('Copy is unavailable in this browser. Select the link to copy.', true); } };
    form.reset();
    await loadCaregiverGrants(token);
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}

async function loadCaregiverGrants(token) {
  const host = document.querySelector('#caregiver-list');
  try {
    const { grants } = await api(`/api/patient/${encodeURIComponent(token)}/caregivers`);
    host.innerHTML = grants.length ? `<h3>Your caregiver links</h3>${grants.map((grant) => `<div class="caregiver-entry"><span><strong>${esc(grant.label)}</strong><small>${grant.active ? `Expires ${esc(new Date(grant.expiresAt).toLocaleString())}` : `Revoked or expired`}</small></span>${grant.active ? `<button class="mini-action" data-revoke-grant="${esc(grant.id)}">Revoke</button>` : ''}</div>`).join('')}` : '';
    host.querySelectorAll('[data-revoke-grant]').forEach((button) => button.addEventListener('click', async () => {
      try { await api(`/api/patient/${encodeURIComponent(token)}/caregivers/${encodeURIComponent(button.dataset.revokeGrant)}/revoke`, { method: 'POST' }); await loadCaregiverGrants(token); toast('Caregiver access revoked.'); }
      catch (error) { toast(error.message, true); }
    }));
  } catch (error) { host.textContent = error.message; }
}

async function caregiver() {
  shell('<main class="patient-main"><div class="loader"><span class="brand-mark">c</span><p>Loading shared instructions…</p></div></main>', true);
  const token = decodeURIComponent(location.pathname.slice(3));
  try {
    const { record, grant } = await api(`/api/caregiver/${encodeURIComponent(token)}`);
    const date = record.date ? new Date(`${record.date}T12:00:00`).toLocaleDateString(record.language || 'en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
    shell(`<main class="patient-main"><div class="patient-welcome"><div class="eyebrow">Caregiver access · read only</div><h1>Instructions shared by ${esc(record.name)}</h1><p>Shared for ${esc(grant.label)} · expires ${esc(new Date(grant.expiresAt).toLocaleDateString())}</p></div><section class="patient-card"><div class="patient-card-head"><div class="patient-mini"><span>${esc(record.languageName || record.language)}</span><span>·</span><span>${esc(date)}</span></div><div class="confirmed-label">✓ Clinic confirmed</div></div><div class="instruction-area"><div class="instruction-label">Exact wording approved by the clinic</div><p class="instruction-text" lang="${esc(record.language)}">${esc(record.instruction)}</p><p class="translation-note">This caregiver link is read-only. For questions or changes, contact the clinic.</p></div></section><div class="patient-safety"><span>✳</span><div>CareRecall does not give medical advice or allow this caregiver link to edit instructions.</div></div></main>`, true);
  } catch (error) {
    shell(`<main class="patient-main"><div class="patient-welcome"><h1>We couldn't open this caregiver link</h1></div><div class="alert">${esc(error.message)}</div><div class="patient-safety"><span>✳</span><div>Ask the patient to check whether access was revoked or expired.</div></div></main>`, true);
  }
}

function say(text, language, onStatus = null) {
  if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
    onStatus?.('unsupported');
    toast('Audio playback is unavailable on this device. Please read the confirmed wording below.', true);
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;
    utterance.rate = 0.86;
    const voiceList = window.speechSynthesis.getVoices();
    const normalizedLanguage = String(language || '').toLowerCase();
    utterance.voice = voiceList.find((voice) => voice.lang.toLowerCase() === normalizedLanguage)
      || voiceList.find((voice) => voice.lang.toLowerCase().startsWith(normalizedLanguage.split('-')[0]))
      || null;
    utterance.onstart = () => onStatus?.('start');
    utterance.onend = () => onStatus?.('end');
    utterance.onerror = () => {
      onStatus?.('error');
      if (!onStatus) toast('Audio playback did not start. You can still read the confirmed wording.', true);
    };
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    onStatus?.('error');
    if (!onStatus) toast('Audio playback did not start. You can still read the confirmed wording.', true);
    return false;
  }
}

function startListening() {
  const button = document.querySelector('#mic'); const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) { toast('Speech recognition is not supported here. Type your answer in the box below.', true); document.querySelector('#answer').focus(); return; }
  if (speechBusy && recognition) { recognition.stop(); return; }
  recognition = new Recognition(); recognition.lang = activeRecord.language || 'en-IN'; recognition.interimResults = true; recognition.continuous = false; speechBusy = true;
  button.classList.add('listening'); button.querySelector('span:last-child').textContent = patientCopy[activeRecord.language]?.stop || 'Stop listening';
  recognition.onresult = (event) => { let transcript = ''; for (let i = 0; i < event.results.length; i++) transcript += event.results[i][0].transcript; answerInputMethod = 'voice'; document.querySelector('#answer').value = transcript; };
  recognition.onerror = (event) => { const message = event.error === 'not-allowed' ? 'Microphone access was denied. Allow it in your browser, or type the answer.' : event.error === 'no-speech' ? 'No speech was heard. Please try again, or type the answer.' : 'Speech recognition did not work. Type your answer instead.'; toast(message, true); };
  recognition.onend = () => { speechBusy = false; button.classList.remove('listening'); button.querySelector('span:last-child').textContent = patientCopy[activeRecord.language]?.speak || 'Tap to speak your answer'; };
  try { recognition.start(); } catch { speechBusy = false; button.classList.remove('listening'); toast('Microphone could not start. Type your answer instead.', true); }
}

async function assess(token) {
  const button = document.querySelector('#assess'); const answer = document.querySelector('#answer').value;
  button.disabled = true; button.textContent = 'Checking…';
  try {
    const { outcome, message, instruction } = await api(`/api/patient/${encodeURIComponent(token)}/teach-back`, { method: 'POST', body: JSON.stringify({ answer, inputMethod: answerInputMethod }) });
    const result = document.querySelector('#result');
    if (outcome === 'sent-for-review') { result.innerHTML = `<div class="result clarify"><strong>Sent to your clinic</strong>${esc(message)}</div>`; document.querySelector('#answer').value = ''; loadTeachbacks(token); }
    else if (outcome === 'understood') result.innerHTML = `<div class="result good"><strong>✓ That sounds consistent</strong>${esc(message)} If you still have questions, contact your clinic.</div>`;
    else if (outcome === 'needs-clarification') result.innerHTML = `<div class="result clarify"><strong>Let’s listen again together</strong>${esc(message)}<br><br><strong>Clinic-confirmed wording:</strong> “${esc(instruction)}”</div>`;
    else result.innerHTML = `<div class="result unclear"><strong>Let’s try once more</strong>${esc(message)}<br><br><strong>Clinic-confirmed wording:</strong> “${esc(instruction)}”</div>`;
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = `${patientCopy[activeRecord.language]?.submit || 'Check my answer'} →`; }
}

async function scanQrPage() {
  shell(`<main class="patient-main"><div class="patient-welcome"><div class="eyebrow">PATIENT ACCESS</div><h1>Scan your clinic QR code</h1><p>Use the phone’s regular Camera app to scan the code displayed by the clinic.</p></div><section class="patient-card scanner-card"><div class="scanner-callout"><span class="scanner-callout-icon" aria-hidden="true">▦</span><div><strong>Scanning a code on another screen?</strong><p>Open your phone’s Camera app and point it at the QR displayed on the clinic laptop. You do not need to open this scanner page first.</p></div></div><div class="scanner-frame"><video id="qr-video" class="scanner-video" playsinline muted hidden></video><div id="scanner-placeholder" class="scanner-placeholder"><span aria-hidden="true">▦</span><strong>Optional in-page scanner</strong><small>Use this only to scan a QR code that is in front of this device’s camera.</small></div></div><p id="scanner-status" class="scanner-status" role="status"></p><div class="scanner-actions"><button class="primary" id="start-camera">Start camera scanner</button><button class="secondary" id="stop-camera" hidden>Stop camera</button><label class="secondary scanner-file-label" for="qr-image">Choose QR image</label><input id="qr-image" class="sr-only" type="file" accept="image/*" capture="environment" /></div><a class="scanner-back" href="/">Back to CareRecall</a></section></main>`, true);
  const video = document.querySelector('#qr-video');
  const placeholder = document.querySelector('#scanner-placeholder');
  const status = document.querySelector('#scanner-status');
  const startButton = document.querySelector('#start-camera');
  const stopButton = document.querySelector('#stop-camera');
  const filePicker = document.querySelector('#qr-image');
  const disableFilePicker = () => { filePicker.disabled = true; filePicker.previousElementSibling?.setAttribute('aria-disabled', 'true'); };
  let stream = null;
  let timer = 0;
  let scanning = false;
  let detector = null;

  const stop = () => {
    scanning = false;
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    video.hidden = true;
    placeholder.hidden = false;
    startButton.hidden = false;
    stopButton.hidden = true;
  };
  const openScannedCode = (rawValue) => {
    let scanned;
    try { scanned = new URL(rawValue, location.origin); } catch { status.textContent = 'That QR code does not contain a valid CareRecall link.'; return false; }
    const match = scanned.pathname.match(/^\/(p|c)\/([A-Za-z0-9_-]{12,100})\/?$/);
    if (!match) { status.textContent = 'This QR code is not a CareRecall patient or caregiver link.'; return false; }
    stop();
    location.assign(`/${match[1]}/${encodeURIComponent(match[2])}`);
    return true;
  };
  const detectFrame = async () => {
    if (!scanning) return;
    try {
      const results = await detector.detect(video);
      if (results.length && openScannedCode(results[0].rawValue)) return;
    } catch { /* A frame may be unavailable while the camera starts. */ }
    timer = setTimeout(detectFrame, 220);
  };
  const secureContext = window.isSecureContext === true;
  let supported = secureContext && 'BarcodeDetector' in window;
  if (supported) {
    try { detector = new BarcodeDetector({ formats: ['qr_code'] }); }
    catch { supported = false; }
  }
  if (!secureContext) {
    status.innerHTML = '<strong>Live scanning is blocked on this local Wi-Fi address.</strong> The browser requires HTTPS for camera access. To scan the QR on the laptop, use the phone’s regular Camera app directly. The in-page camera scanner will work on an HTTPS deployment.';
    startButton.disabled = true;
    startButton.textContent = 'Camera needs HTTPS';
    disableFilePicker();
  } else if (!supported) {
    status.innerHTML = '<strong>This browser does not support in-page QR decoding.</strong> Use the phone’s regular Camera app to scan the clinic QR, or open CareRecall over HTTPS in a supported browser.';
    startButton.disabled = true;
    disableFilePicker();
  } else if (!navigator.mediaDevices?.getUserMedia) {
    status.innerHTML = '<strong>Camera access is unavailable in this browser.</strong> Use the phone’s regular Camera app to scan the laptop QR.';
    startButton.disabled = true;
    disableFilePicker();
  } else {
    status.innerHTML = '<strong>Need to scan the code on the clinic laptop?</strong> Use your phone’s regular Camera app. Start this camera only when scanning a QR on a different screen.';
  }

  startButton.addEventListener('click', async () => {
    if (!supported) return;
    if (!window.isSecureContext) { status.textContent = 'This page is not HTTPS, so the browser blocks camera access. Use your phone’s regular Camera app to scan the laptop QR.'; return; }
    if (!navigator.mediaDevices?.getUserMedia) { status.textContent = 'Camera access is unavailable. Use the phone’s regular Camera app to scan the laptop QR.'; return; }
    startButton.disabled = true;
    status.textContent = 'Waiting for camera permission…';
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      video.srcObject = stream;
      video.hidden = false;
      placeholder.hidden = true;
      await video.play();
      scanning = true;
      startButton.hidden = true;
      stopButton.hidden = false;
      status.textContent = 'Camera is on. Hold the QR code inside the frame.';
      detectFrame();
    } catch (error) {
      stop();
      status.innerHTML = error.name === 'NotAllowedError' ? '<strong>Camera permission was denied.</strong> Allow camera access for this HTTPS site in browser settings. For the laptop QR, use the phone’s regular Camera app.' : '<strong>The camera could not start.</strong> Check that another app is not using it, or use the phone’s regular Camera app for the laptop QR.';
    } finally { startButton.disabled = false; }
  });
  stopButton.addEventListener('click', () => { stop(); status.textContent = 'Camera stopped. Start it again whenever you are ready.'; });
  filePicker.addEventListener('change', async () => {
    const file = filePicker.files?.[0];
    if (!file) return;
    if (!supported || !('createImageBitmap' in window)) { status.textContent = 'This browser cannot read QR images. Use your phone camera app to scan the clinic code.'; return; }
    try {
      const bitmap = await createImageBitmap(file);
      const results = await detector.detect(bitmap);
      bitmap.close();
      if (!results.length || !openScannedCode(results[0].rawValue)) status.textContent = 'No valid CareRecall QR code was found in that image.';
    } catch { status.textContent = 'That image could not be scanned. Try a clear photo or scan with your phone camera app.'; }
    finally { filePicker.value = ''; }
  });
  window.addEventListener('pagehide', stop, { once: true });
}

if (passwordRecoveryToken) renderNewPassword();
else if (passwordRecoveryIntent) renderPasswordRecovery(passwordRecoveryError ? 'That reset link has expired or is invalid. Request a fresh reset link below.' : 'The reset link did not include a valid recovery session. Request a new reset link below.');
else if (isScanner) scanQrPage(); else if (isPatient) patient(); else if (isCaregiver) caregiver(); else clinic();
