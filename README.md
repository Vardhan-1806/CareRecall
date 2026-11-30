# CareRecall

CareRecall is a voice-first prototype for helping patients hear and remember post-consultation instructions. It supports a key-free local demo and an optional Supabase staging backend. It is not a production clinic system and must only use fictional data.

## Round 2 quick start (Docker Compose)

Docker Compose is the submission run path. From a fresh clone with Docker Desktop running:

```sh
docker compose up --build
```

Then open <http://localhost:3000>. The Compose service starts in local demo mode, serves the main screen without a `.env` file or provider keys, and keeps demo records in a named Docker volume. The sample records are fictional. Stop it with `Ctrl+C`; run `docker compose down` to remove the container while keeping the named data volume. This Compose profile is for the hackathon demo only; do not expose it publicly or use real patient data.

If port 3000 is already occupied, choose another host port in PowerShell before starting Compose:

```powershell
$env:HOST_PORT = '3001'
docker compose up --build
```

Then open <http://localhost:3001>. The container still listens on port 3000 internally.

No official Compose template is required by the Round 2 dashboard. The project includes its own `docker-compose.yml`; `npm.cmd start` remains available for a local non-container run.

## What it demonstrates

- A clinic demo workspace to enter, review and explicitly confirm an instruction.
- A revision workflow with visible version history: editing a confirmed instruction revokes patient and caregiver shares, pauses an enabled reminder, saves a draft version, and requires clinician approval before a new patient link is issued.
- Patient access through a random link and QR code; new shares expire after 30 days and clinic staff can revoke them.
- A persistent bottom-center **Scan QR** shortcut to the patient-side `/scan` page, with an in-app camera scanner and QR-image picker on browsers that support `BarcodeDetector`; patients can also use their phone's built-in camera app.
- A patient page that only returns clinician-confirmed wording.
- Browser text-to-speech and speech recognition where the device supports them, with readable and typed fallbacks.
- A deliberately narrow rule check for the fictional “after breakfast” demonstration. The patient can edit the speech transcript before checking it.
- For other patient instructions, voice or typed Teach-Back responses go into the clinic review inbox and are not automatically graded.
- Sample cases for a matching answer, a possible timing mix-up and an unclear answer.
- A local clinic inbox for patient clarification questions, Teach-Back responses and clinician follow-ups, plus a dashboard view of recent local audit events. The demo does not send email or text notifications, and its audit history is not tamper-resistant.
- Patient-consented, read-only caregiver links that expire after seven days and can be revoked. These are bearer links without caregiver accounts and are for demo purposes only.
- Local PDF/PNG/JPEG upload with file signature checks, size limit and SHA-256 source hash. Optional Azure Read-compatible OCR and OpenAI-compatible extraction create clinician-review-only drafts; providers are disabled until configured.
- Patient reminder opt-in/out with a validated time and timezone. The current alert is browser-only and only runs while the patient page stays open.
- Optional Supabase staging workflows for patient questions, clinic replies, human-reviewed Teach-Back, reminder preferences and consent-based caregiver links. The configured project has the migrations applied and basic sign-in/workspace creation has been observed; invitation handlers have local mocked-flow coverage. Two-tenant isolation, live staff acceptance, valid patient links, and private uploads still need end-to-end validation.
- A branded intro with the CareRecall logo and responsive layouts for phones, tablets and desktop.

The Hindi and Telugu UI labels and questions are included. Instruction text itself is never auto-translated: staff must enter and confirm the exact wording in the patient's language before sharing it. Browser speech recognition and voices vary by browser, device and language, so test the intended device before a live demonstration.

## Architecture

```text
Browser (responsive HTML, CSS and JavaScript)
          │ same-origin JSON API
Express local demo server (validation, approvals, expiring/revocable links,
                           QR codes, clarification and Teach-Back inboxes, caregiver links,
                           document review, local reminder preferences)
          ├── data/demo-records.json
          └── data/demo-workflows.json
```

This is intentionally a prototype, not a production clinic system. In default local demo mode, clinic APIs are unauthenticated and records/workflows are stored on disk. An optional Supabase-authenticated multi-clinic mode is described below. Do not expose local demo mode to a network or use real patient information. `NODE_ENV=production` now fails closed unless Supabase auth/data mode, HTTPS public app/database URLs, and secure cookies are configured; it skips local JSON initialization and adds production CSP/HSTS headers. The production path still needs live validation and security review before patient use.

Supabase schema migrations are in `supabase/migrations/`. They include clinic records, Teach-Back responses, notification delivery tracking, private document bucket policies, transactional clinic RPCs, owner-issued staff invitations, event-trigger grant hardening, split clinic read/write policies, and patient push workflows. Migrations 001–009 are applied to the connected staging project. Basic sign-in/workspace creation, a second-account invitation acceptance, rollback-only patient-link lifecycle, and limited cross-clinic RLS visibility were verified; actual private upload/download, a second clinic boundary test, and production review remain open.

### Optional Supabase sign-in preview

The repository now includes opt-in Supabase sign-in and **multi-clinic staging data mode**. Set `AUTH_MODE=supabase` and `CARE_RECALL_DATA_BACKEND=supabase` to use authenticated PostgREST access for clinic records, revisions, approvals, patient-share creation/revocation, clinic replies, and activity logs. Users can register and create a clinic workspace with a name of their choice; its creator is assigned the owner role. Owners can create seven-day staff invitation links for any email address and assign staff or clinician access. Invitees must sign in with the invited, confirmed email address to accept. Migrations 001–009 are applied to the configured Supabase staging project. Active clinic membership is checked for clinic APIs, and each request is scoped to the authenticated user's active clinic; an encrypted HttpOnly cookie holds the session. `SESSION_SECRET` must be a unique random value of at least 32 characters; set `COOKIE_SECURE=true` when using HTTPS. Invitation links are copied and delivered manually; outbound email delivery is not configured.

Patient links in staging expose only the current approved wording for an active share. Patient clarification, Teach-Back, reminder preferences, and caregiver grants use token-scoped hosted workflows. Source documents upload to the private Supabase bucket and can run through configured OCR/extraction providers. Web Push migrations and worker v1 are deployed to staging, but VAPID/worker secrets and the schedule are not configured, so delivery remains disabled. See `docs/REMINDER_DELIVERY_SETUP.md`. Local demo mode continues to use JSON and local files. The guarded production startup path requires hosted auth/data and secure URLs, but the production system still needs live validation and security review.

Run `npm.cmd run supabase:check` to perform a no-secret-output staging preflight. It checks environment completeness, verifies migration files exist, probes the Auth endpoint, and checks public patient RPC behavior with deliberately invalid tokens. It does not create records or verify clinician login, two-tenant RLS, or Storage access. Database tools confirmed the migrations, current workspace, private bucket, and selected RLS behavior; outbound app-level checks are still needed.

## Requirements

- Node.js 20 or newer (tested with Node 26).
- npm.

## Run locally

```powershell
npm.cmd install
npm.cmd start
```

Open <http://127.0.0.1:3000>. The server binds to IPv4 loopback explicitly so Windows and embedded browser previews do not disagree about how `localhost` resolves. Keep the terminal running while using the site; the server is stopped when you press Ctrl+C or close that terminal. The first run creates fictional sample records in `data/demo-records.json`. `.gitignore` excludes that local runtime file. To start with clean samples, stop the server and remove that file; the next start recreates it.

### Scan a laptop QR from a phone on the same Wi-Fi

The normal `npm.cmd start` command uses `127.0.0.1`, which is reachable only from the laptop. Stop it with Ctrl+C and run:

```powershell
npm.cmd run start:lan
```

The command chooses a private Wi-Fi/LAN IPv4 address, binds the demo on the laptop network, and generates patient QR links using that address. Put the phone and laptop on the same trusted Wi-Fi, then scan the QR shown under **QR & link** with the phone's regular camera app. The patient link opens the exact clinic-approved instruction directly; it uses the expiring share link as access, so no separate patient account is required. The patient can use Teach-Back to send what they understood to the clinic.

This mode exposes the local demo to devices on that Wi-Fi and has no clinic login. Use fictional demo data only. If the phone cannot connect, allow Node.js through Windows Firewall on a private network. If the wrong network adapter was selected, set `CARE_RECALL_LAN_IP` to the laptop's private Wi-Fi IPv4 address before running the command.

For automatic server restart during development:

```powershell
npm.cmd run dev
```

Optional environment values are listed in `.env.example`. Copy it to `.env` in the CareRecall project folder and fill in the providers you use; the server loads that file at startup, and variables already set in the shell take precedence. Keep `.env` private (it is excluded from Git). `APP_BASE_URL` is useful when serving through a tunnel so generated QR codes use the reachable public origin. The browser's in-page scanner requires HTTPS (localhost is allowed); with a LAN `http://192.168...` address, scan the laptop's QR using the phone's normal Camera app. `OCR_ENDPOINT`/`OCR_API_KEY` enable Azure Vision OCR; `AI_EXTRACTION_ENDPOINT`/`AI_EXTRACTION_API_KEY`/`AI_EXTRACTION_MODEL` enable optional unverified draft extraction. The UI asks for consent before provider processing. Use fictional documents only; provider processing sends document bytes or OCR text to that configured service.

On Windows, run these commands from the project folder to prepare the private config file:

```powershell
Copy-Item .env.example .env
notepad .env
npm.cmd start
```

Set only the provider values you have. For Supabase, use the project URL and publishable/anon key plus a clinic UUID and a unique session secret. For Azure OCR, use the endpoint and key from your Vision resource. For extraction, use an OpenAI-compatible chat completions endpoint, API key, and model name. Never commit `.env` or share its secrets in chat.

## Try the demo

1. On the clinic dashboard, open **Possible mix-up**. Allow microphone access if testing voice; alternatively leave or type `before breakfast` in the answer box and choose **Check my answer**. CareRecall should display the exact clinic-confirmed wording again.
2. Try **Understood** with `after breakfast`. The demo should report that the answer appears consistent.
3. Try **Unclear answer** with `I don't know`. The demo should ask the patient to try again or contact the clinic.
4. In the dashboard form, create a fictional record, review and confirm it, then open **QR & link**. The new instruction is not available to the patient until it has been confirmed. New share links expire after 30 days; use **Revoke link** to disable one sooner. For phone scans of a laptop QR, use `npm.cmd run start:lan` and keep both devices on the same Wi-Fi.
5. On a patient page, submit a question and answer it from the clinic's **Patient questions** inbox. You can also create a seven-day caregiver link after checking the consent box, then revoke it from the patient page.
6. On the clinic dashboard, upload a fictional PDF, PNG or JPEG. Without OCR credentials it is stored locally for manual reference. With OCR configured, review the text; optional AI extraction requires a separate confirmation. All extracted fields remain unverified and must not be treated as patient instructions until a clinician writes and approves exact wording.
7. On a patient page, opt into a reminder and choose a time. This demo only displays a browser notification while that page remains open; it is not a reliable medication reminder service.

## Voice and language support

CareRecall uses browser-native `SpeechSynthesis` and `SpeechRecognition`/`webkitSpeechRecognition`. These APIs and available voices are not consistent across browsers. Speech recognition may require HTTPS outside localhost, microphone permission, an internet connection, and browser-provided services. Hindi and Telugu UI labels/questions are available, but medical instructions are never automatically translated. Enter the clinician-confirmed wording in that language. Test actual Telugu mixed-language speech on the target device; this prototype does not claim reliable Telugu-English code switching.

## Safety and limitations

- This is not medical advice, a diagnostic tool, a prescription generator or proof of adherence.
- Only clinician-confirmed text is returned to the patient. No dose or timing is inferred.
- The current teach-back check is a deterministic demonstration for a simple timing phrase, not an AI semantic assessment. It can produce false positives or fail to understand valid answers.
- A mismatch or unclear answer is only a cue to repeat the confirmed text and contact the clinic if needed.
- Default local demo mode has no login. Supabase staging uses authenticated clinic APIs and scoped bearer-token patient APIs, but has not had a production privacy/security review.
- The local demo includes limited consent UI for caregiver links, link expiry/revocation, selected audit events persisted with demo workflows, and a clarification inbox. These do not provide production identity, notifications, or a privacy/security guarantee.
- OCR/document upload and optional AI extraction have local and Supabase staging paths with provider adapters, but no provider credentials are configured. Reminder preferences persist in staging, but delivery is still browser-only and has no reliable background service.
- Supabase staging includes authenticated clinic records, private document storage, owner-issued staff invitations, and token-scoped patient clarification, Teach-Back, reminder preferences and read-only caregiver links. Reliable reminder delivery, notification channels, caregiver identity, and production privacy/security review are not complete.
- Apply and validate all SQL migrations against the configured Supabase project before considering production use.
- Use fictional sample data only. Do not use real patient records.

## API outline

- `GET /api/health`
- `GET /api/health/live` (process liveness probe)
- `GET /api/health/ready` (readiness probe; checks Supabase Auth in hosted mode)
- `GET /api/clinic/records` (demo clinic view)
- `POST /api/clinic/records`
- `POST /api/clinic/records/:id/confirm`
- `GET /api/patient/:token` (confirmed records only)
- `GET /api/qr/:id` (confirmed records only)
- `POST /api/patient/:token/teach-back`
- `POST /api/patient/:token/clarifications`, `GET /api/patient/:token/clarifications`
- `GET /api/clinic/records` (includes local clarification inbox items)
- `PATCH /api/clinic/clarifications/:id`
- `POST /api/clinic/records/:id/revoke`
- `POST /api/patient/:token/caregivers`, `GET /api/patient/:token/caregivers`, `POST /api/patient/:token/caregivers/:grantId/revoke`
- `GET /api/caregiver/:token` (read-only, expiring caregiver link)

## Submission preparation

Container build and staging deployment requirements are documented in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). No provider, domain, or production secrets have been configured.

Before sharing a public repository, inspect and remove any local demo data you do not intend to publish. No deployment or GitHub push has been performed. A production-ready launch still requires staging migrations and RLS/storage policies to be validated, provider credentials, reliable reminder/notification delivery, identity-backed caregiver access, privacy/legal review, and validation of clinical language and voice behavior.
#   C a r e R e c a l l  
 