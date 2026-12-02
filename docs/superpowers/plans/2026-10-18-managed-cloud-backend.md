# Vaak Managed Cloud Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking. Execute inline; do not delegate without authorization.

**Goal:** Add optional Google-authenticated, prepaid speech-to-text to the existing Vaak desktop app, with a small FastAPI backend and independently managed Azure infrastructure.

**Architecture:** Keep the public Vaak monorepo and its existing local/BYOK flow. Add one backend, one PostgreSQL database, and a single external speech provider; integrate managed dictation through the existing Rust transcription boundary. Payment-provider selection is deliberately deferred at the user's request and does not block a private pilot with explicit test credits.

**Tech Stack:** Existing Tauri 2 / Rust / React / TypeScript desktop and static website; Python 3.12, uv, FastAPI, Uvicorn, SQLAlchemy 2, asyncpg, Alembic, httpx, Pydantic Settings, Google ID-token verification; PostgreSQL 16; Azure Container Apps Consumption, Key Vault, Terraform, GitHub Actions OIDC.

**Date:** 2026-10-18. Paths below are relative to D:\CopilotGTM\vaak unless otherwise stated.

## Implementation status — 2026-10-18

The local pilot implementation is present on branch `feat/managed-cloud` in
`D:\CopilotGTM\copilot-backend\.worktrees\vaak-managed-cloud`. The numbered
tasks below remain the original implementation/launch checklist; unchecked live
steps are not implied to be complete by the existence of application code.

| Area | Implemented / remaining |
| --- | --- |
| Backend | FastAPI, six initial tables, real Alembic migrations, Google OIDC/native handoff, rotating sessions, ledger and one Groq adapter. Related code is colocated in app.py/db.py instead of introducing extra service layers. |
| Desktop | Native sessions/keychain boundary, account/balance/usage, opt-in managed setup, one processed WAV, durable request IDs and explicit charged fresh retries. Local/BYOK does not make background service calls. |
| Infrastructure | Independent Terraform roots, private PostgreSQL, managed identities, migration/maintenance jobs and protected delivery/plan workflows. Definitions validated locally; no Azure plan/apply or GitHub deployment run. |
| Verified locally | 17 PostgreSQL tests, including a non-superuser PG16 bootstrap; 500 frontend tests; 383 native Rust tests passed with three existing ignored tests; typecheck/lint/production build; non-root Linux container readiness against PostgreSQL; Terraform fmt/validate and workflow lint. |
| Local running API | http://127.0.0.1:18080/docs, with live/ready checks passing. The ignored apps/backend/.env uses that local port and has no Google/Groq credentials. |
| External gates | Create/configure the Google Web OAuth client and Groq key; allowlist/grant pilot accounts; test native sign-in/keychain and real Hindi/English/Hinglish quality/latency; review actual Azure target/cost/plan before deployment. |
| Payments | Still disabled and deliberately deferred. No checkout or live charges have been performed. |

Implementation simplifications: the committed processing marker also serves as
the reservation state; timeout outcomes are terminal failures with a distinct
error code and retained cost estimate. Maintenance locks each expired request
for conditional settlement instead of adding a worker queue. These retain
at-most-one dispatch per request and never automatically re-charge a failed key.
Bootstrap explicitly grants migration-role inheritance to the private operator
for PostgreSQL 16; that membership is never granted to the runtime role.

To run the desktop against the local API, set
`VITE_CLOUD_BASE_URL=http://127.0.0.1:18080` in the PowerShell process launching
`npm run tauri:dev`. Google/Groq setup and pilot enablement are documented in
[backend setup](../../../apps/backend/README.md). The browser-only Vite preview
does not provide native authentication or OS-keychain access.

---

## 1. Decisions and scope

| Area | Decision |
| --- | --- |
| Repository | Same public repository: ContextGridTechnologies/vaak. Public server code is authorized; deployed secrets remain private. |
| Product | Optional managed mode. Installing, local use, and BYOK do not require a Vaak account. |
| Login | Google, opening the system browser. No password database. |
| Customer price | USD 1 = 100 minutes. Initial USD 5 recharge = 500 minutes. No subscription. |
| Unit | Integer milliseconds in the wallet; integer cents for checkout. |
| Charging rule | Proposed v1 rule: round each successful submitted recording up to a whole second; minimum one second. Display this before paid use. Failed requests do not consume customer credits. |
| Initial speech | Propose Groq whisper-large-v3-turbo, subject to a Hindi/English/Hinglish quality and latency gate. One provider and one server-selected model. |
| Initial audio | Batch dictation using the existing processed 16 kHz mono PCM WAV. |
| Hosting | Azure Container Apps, not an Azure Managed Applications Marketplace package. |
| Database | One small Azure PostgreSQL Flexible Server; one schema and one Alembic migration chain. |
| Payment | International USD checkout; provider must onboard an India-based seller. Selection and live integration deferred by user. |
| First validation | Small private pilot using auditable administrative test-credit grants, with purchases disabled. |
| Excluded initially | Managed streaming, rewrite/LLM features, teams, organizations, sync, multiple speech providers, public API keys, subscriptions, Redis/Celery, AKS, audio object storage. |

Do not turn the old conceptual "sync" onboarding mode into an accidental promise. Keep unfinished modes unavailable. The existing website/docs contain USD 1 per 60 minutes and USD 5 per 300 minutes; update those to the user's current price when integrating managed mode.

The backend provides account identity, balance, transcription, usage, and eventual checkout. A new web dashboard is unnecessary for the first version: the existing desktop Settings/Home surfaces show account, balance, usage, and the recharge action.

## 2. Existing code to reuse

| Existing file | Reuse / required change |
| --- | --- |
| apps/desktop/src/config/app-env.ts | Existing cloudBaseUrl parser reads VITE_CLOUD_BASE_URL, but the URL currently has no functional managed backend consumer. |
| apps/desktop/src/vite-env.d.ts | Existing public build variable declaration. |
| apps/desktop/src/features/onboarding/onboardingContent.ts | Existing managed card is marked Coming soon; activate only after managed acceptance gates pass. |
| apps/desktop/src/features/onboarding/OnboardingFlow.tsx | Reuse existing mode selection; Google sign-in belongs to managed mode. |
| apps/desktop/src/lib/tauri/onboarding.ts | Existing local / sync / managed mode type. |
| apps/desktop/src-tauri/src/storage/local_settings.rs | Already accepts managed mode. |
| apps/desktop/src/hooks/audioProcessing.ts | Reuse createWavBlob and the joined processedAudio. Current output is 16 kHz, mono, 16-bit PCM WAV. |
| apps/desktop/src/lib/tauri/providers.ts | Existing transcribeRecording invocation boundary. Add an optional persisted managed request ID. |
| apps/desktop/src-tauri/src/commands/mod.rs | Existing transcribe_recording command; enforce native window permissions here. |
| apps/desktop/src-tauri/src/providers/speech/mod.rs | Branch managed routing BEFORE provider_key/config/model lookup, otherwise managed incorrectly requires a BYOK key. |
| apps/desktop/src-tauri/src/providers/mod.rs | Preserve TranscriptResult and extend it with optional managed request / charged duration / balance fields. |
| apps/desktop/src-tauri/src/providers/credentials.rs | Reuse the installed keyring crate, with a separate cloud-account namespace. |
| apps/desktop/src-tauri/src/storage/dictation_records.rs | Existing SQLite JSON payload can hold optional managed request metadata, with serde defaults for older records. |
| apps/desktop/src/features/dictation/hooks/useDictationLoop.ts | Currently sends segments with Promise.all and forces English in the batch path. Managed sends one joined WAV and defaults to language autodetection. |
| apps/desktop/src/features/home/HomePanel.tsx | Activity retry must use the same managed request identity; preserve insertion-failure transcripts. |
| apps/desktop/src/features/settings/speech-provider/onboardingProviderVerification.ts | Provider verification must not silently trigger a paid managed transcription. |
| apps/desktop/src-tauri/build.rs | Add new commands to APP_COMMANDS and compile the trusted cloud URL into Rust. |
| apps/desktop/src-tauri/capabilities/main.json | Account/login/checkout available only to the main window. |
| apps/desktop/src-tauri/capabilities/voice-capsule.json | Permit only the dictation commands the capsule actually needs. |
| .github/workflows/desktop-release.yml | Supply the same VITE_CLOUD_BASE_URL to every supported desktop build. |

Inspiration from D:\CopilotGTM\copilot-backend is limited to: request-scoped database sessions, thin HTTP routes, service-owned transactions, Alembic discipline, frozen uv builds, non-root containers, Key Vault, and OIDC deployment.

Reference locations: README.md, src/infra/database/sessions.py, src/api/routers/users/auth_handler.py, src/api/routers/healthcheck.py, src/infra/config/configs/, migrations/master_migrations/, Dockerfile, infra/terraform/azure/. Do not copy its private code, tenant IDs, state, secrets, multi-tenant database architecture, workers, vector setup, AKS stack, or permissive PostgreSQL firewall.

## 3. Folder structure and ownership

Create files when their task starts, rather than adding empty directories or placeholder adapters.

~~~text
apps/
  desktop/                            existing application
    src/lib/tauri/cloud.ts             typed account/wallet/native-command bridge
    src/features/settings/managed/
      ManagedAccount.tsx              sign-in, balance, usage and recharge action
    src-tauri/src/cloud.rs             native sessions, login, HTTP and managed transcription
  website/                            existing static HTML/CSS; no new frontend framework
  backend/
    pyproject.toml                    bounded direct dependencies and uv package configuration
    uv.lock                           committed reproducible dependency resolution
    .python-version                   3.12
    .env.example                      names and harmless local defaults
    .dockerignore
    Dockerfile
    compose.yaml                      local/test PostgreSQL only
    alembic.ini
    README.md                         local commands and backend operations
    src/vaak_backend/
      __init__.py
      main.py                         lifespan, routers, health, request IDs and safe errors
      config.py                       typed configuration and startup validation
      db.py                           engine/session creation and transaction contexts
      models.py                       the single application's SQLAlchemy tables
      auth.py                         Google handoff, app sessions and auth dependency
      credits.py                      reserve/settle/release/grant operations
      transcription.py                WAV validation, request state and endpoints
      payments.py                     added with gateway integration, not a fake ready gateway
      maintenance.py                  expiration, reconciliation and explicit CLI actions
      providers/groq.py               one concrete HTTP speech adapter
    migrations/
      env.py
      versions/0001_accounts_credits_transcription.py
      versions/0002_payments.py        added only with the chosen payment provider
    tests/test_backend.py             unittest; real PostgreSQL and mocked external HTTP
infra/terraform/
  bootstrap/                          separate Azure Blob state storage
    versions.tf
    main.tf
    variables.tf
    outputs.tf
  azure/                              one flat application root; no generic module library
    versions.tf
    providers.tf
    variables.tf
    network.tf
    database.tf
    secrets.tf
    app.tf
    jobs.tf
    outputs.tf
    backend.hcl.example
    envs/pilot.tfvars.example
.github/workflows/
  backend-ci.yml                      backend unit/integration checks and container build
  backend-deploy.yml                  manually started, protected environment deployment
  infra-plan.yml                      fmt/validate; trusted cloud planning separately gated
docs/superpowers/plans/
  2026-10-18-managed-cloud-backend.md   this plan
~~~

Also modify .gitignore, README.md, docs/ARCHITECTURE.md, docs/SECURITY.md, docs/POSITIONING.md, docs/ROADMAP.md, apps/website/index.html, apps/website/privacy.html, and apps/website/verify.mjs as the corresponding behavior becomes real.

Do not add a root Python environment, duplicate the desktop's audio processor, add an admin UI, or create abstract repositories/provider registries for one implementation.

## 4. End-to-end flow

~~~mermaid
flowchart LR
  D[Vaak desktop / Rust] -->|Google browser sign-in| G[Google]
  G -->|OIDC callback| A[FastAPI on Container Apps]
  A -->|one-use handoff| D
  D -->|WAV + app access token + request ID| A
  A -->|reserve / settle credits| P[(Private PostgreSQL)]
  A -->|single transcription call| S[Speech provider]
  S --> A
  A -->|normalized transcript + balance| D
  J[Scheduled maintenance job] --> P
  K[Key Vault] --> A
~~~

Customer data path: audio stays in application memory while forwarding; no backend audio filesystem/blob retention. A successful transcript is cached in PostgreSQL for 15 minutes to recover a lost HTTP response without another speech call. That cache can remain in database backups until backup expiry; say so in the privacy text. Retain usage/account/payment metadata separately from transcript text.

The desktop keeps its existing local audio/history behavior. Do not silently change local retention while describing cloud retention.

## 5. Google login and app sessions

Use a backend-mediated Google Web OAuth/OIDC application. This puts the Google client secret and Google callback on the server and requires no Google SDK or secret in the desktop.

1. Rust binds a listener on 127.0.0.1 with an OS-assigned port and a fixed /callback path. Do not bind 0.0.0.0.
2. Rust generates a high-entropy verifier, stores it only in native memory, and derives the S256 challenge. Existing uuid v4 randomness, sha2 and base64 can generate a 64-character verifier from two UUIDs without adding an entire OAuth framework.
3. POST /v1/auth/google/start receives the challenge and loopback URI. Validate the literal host, HTTP scheme, port 1024..65535, fixed path, and absence of userinfo/query/fragment. Do not accept arbitrary web redirects.
4. Server creates a five-minute login attempt, random state and nonce, and returns the Google authorization URL and flow ID. Store state/nonce hashes; only openid email profile scopes.
5. The system browser visits Google. Google's authorized callback is the stable HTTPS API URL /v1/auth/google/callback.
6. Callback consumes the OAuth state exactly once, exchanges the Google code server-side, and verifies the signed ID token using Google's verifier: issuer, audience, expiry, nonce and email_verified. Identify the account by Google sub, not email.
7. Backend issues a random 60-second, one-use application handoff code, stores only its hash, and redirects the browser to the previously validated loopback URI with flow ID, state and handoff code. Never place app access/refresh tokens in the redirect.
8. Rust checks the expected state and flow ID, then POSTs the code plus verifier to /v1/auth/google/exchange. Backend checks the challenge and consumes the code atomically.
9. Backend returns opaque app access and refresh tokens generated with secrets.token_urlsafe(32). Store only SHA-256 token hashes in PostgreSQL. Access expires in 15 minutes, refresh in 30 days.
10. Keep the access token in Rust memory, refresh token in OS keychain, and no tokens in React/localStorage, analytics or logs. Rotate refresh tokens; reuse of a revoked refresh token revokes its family and requires sign-in again.
11. Logout revokes the server session and removes only the cloud keychain entry. Local/BYOK settings and keys survive.

Use httpx for token exchange and google-auth for signed ID-token verification. Run blocking Google verification in a thread rather than blocking the ASGI event loop. Use fixed Google endpoints; do not accept token/JWKS endpoints supplied by a caller. No Google refresh token or Gmail/Drive permission is needed.

Bound auth/start by IP, expire attempts, and cap active attempts per IP. Login errors show a small static completion/error page with no third-party assets, Cache-Control: no-store and Referrer-Policy: no-referrer; suppress callback query strings in access logs.

## 6. PostgreSQL schema

All timestamps are TIMESTAMPTZ in UTC, IDs are UUID unless indicated, and FKs have explicit supporting indexes. Use TEXT with CHECK constraints for small evolving status sets. Do not create PostgreSQL extensions or a tenant database.

| Table | Essential columns and constraints |
| --- | --- |
| users | id PK; google_sub TEXT UNIQUE NOT NULL; email TEXT NOT NULL; display_name nullable; status CHECK(active,billing_hold,disabled); created_at, last_login_at. Email is not an automatic account-linking key. |
| auth_attempts | id PK; state_hash UNIQUE; nonce_hash; desktop_challenge; loopback_uri; ip_hash; created_at; expires_at; oauth_consumed_at; authenticated_user_id FK nullable; handoff_hash UNIQUE nullable; handoff_expires_at; handoff_consumed_at. Index expires_at and (ip_hash,created_at). |
| auth_sessions | id PK; user_id FK; family_id UUID; access_hash UNIQUE; refresh_hash UNIQUE; access_expires_at; refresh_expires_at; revoked_at; replaced_by FK nullable. Keep rotated rows until family expiry to detect reuse. |
| wallet_accounts | user_id PK/FK; balance_ms BIGINT; reserved_ms BIGINT CHECK >= 0; updated_at. Ordinary reservations require balance_ms-reserved_ms >= requested_ms. |
| wallet_entries | id PK; user_id FK; kind CHECK(grant,reserve,settle,release,refund,adjustment); balance_delta_ms BIGINT; reserved_delta_ms BIGINT; operation_key TEXT UNIQUE; transcription_id FK nullable; payment_id FK added in payment migration; created_at. Index (user_id,created_at,id). |
| transcription_requests | id PK; user_id FK; idempotency_key UUID; fingerprint TEXT; duration_ms BIGINT; charge_ms BIGINT; status CHECK(reserved,processing,succeeded,failed,unknown); provider/model; dispatch_attempts CHECK 0..1; deadline_at; result_text nullable; result_expires_at nullable; provider_estimated_cost_usd NUMERIC(18,8) NOT NULL; provider_cost_usd NUMERIC(18,8) nullable; provider_request_id nullable; error_code nullable; created_at, completed_at. UNIQUE(user_id,idempotency_key). |
| payment_orders, phase 2 | id PK; user_id FK; offer_id; amount_minor INTEGER; currency TEXT; credit_ms BIGINT; provider; provider_order_id UNIQUE; status CHECK(created,pending,paid,failed,partially_refunded,refunded,disputed); refunded_minor CHECK between 0 and amount_minor; created_at. |
| payment_events, phase 2 | provider + event_id composite PK; order_id FK; kind; payload_hash; processed_at. Store normalized references, not complete sensitive webhook bodies. |

Add a partial unique index on transcription_requests(user_id) WHERE status IN ('reserved','processing') for one active request per account. Index active deadlines and expired cached results for maintenance.

For normal usage, available_ms = max(0, balance_ms - reserved_ms). Allow balance_ms to become negative only through a verified refund/chargeback adjustment, and put that account on billing_hold in the same transaction. This avoids silently forgiving a chargeback after the customer has already used the minutes. No negative balance through dictation or ordinary grants.

Database permissions: API/maintenance role gets the minimum DML rights; migration role owns schema changes. No database admin credentials in the running API. Use small pools (initial pool_size=5, max_overflow=0), one Uvicorn worker per container, and no transaction held during an external HTTP request.

Implement a one-time bootstrap-db maintenance subcommand for the private migration job: create the fixed migration/application roles and schema, grant DML on existing objects plus ALTER DEFAULT PRIVILEGES for future migration-owned tables, and revoke unnecessary PUBLIC schema creation. Read initial admin/application passwords only from job secret references; never interpolate passwords into shell commands. Run migrations as the migration owner. Each job/app receives its own DATABASE_URL reference. Bootstrap credentials are never assigned to the API identity.

## 7. Credit accounting and idempotency

The catalog is server-owned. Initial offer:

~~~json
{"id":"usd_5_500m","amountMinor":500,"currency":"USD","creditMs":30000000}
~~~

Client-supplied price, balance, model, duration or credit amount never establishes billing truth.

Charging math and executable expectations:

~~~python
def charge_ms(frame_count: int, sample_rate: int = 16000) -> int:
    if frame_count <= 0 or sample_rate != 16000:
        raise ValueError("invalid audio duration")
    seconds = (frame_count + sample_rate - 1) // sample_rate
    return seconds * 1000

assert charge_ms(1600) == 1000
assert charge_ms(16000) == 1000
assert charge_ms(16001) == 2000
assert 5 * 100 * 60 * 1000 == 30_000_000
~~~

Reservation, successful settlement and release are distinct ledger effects:

~~~text
grant USD 5:           balance +30,000,000; reserved +0
reserve 12 seconds:    balance +0;          reserved +12,000
settle success:       balance -12,000;     reserved -12,000
release failed call:  balance +0;          reserved -12,000
~~~

Use a transaction and a row lock on wallet_accounts. Every wallet update, ledger insert and request transition commits together. Each action has a unique operation key, for example grant:pilot:<operator-reference>, reserve:<request-id>, settle:<request-id>, release:<request-id>.

Core reservation guard, checked by RETURNING:

~~~sql
UPDATE wallet_accounts
SET reserved_ms = reserved_ms + :charge_ms, updated_at = now()
WHERE user_id = :user_id
  AND balance_ms - reserved_ms >= :charge_ms
RETURNING balance_ms, reserved_ms;
~~~

Before mutating the wallet, read/lock an existing request for the same (user_id,idempotency_key). Same fingerprint returns its current/cached outcome; a different fingerprint is 409. Fingerprint includes SHA-256 of actual audio bytes, requested language and the fixed managed model/version. Recheck after taking the global reservation lock; on a uniqueness race roll back the entire attempted reservation and read the winning request, rather than returning an unhandled integrity error.

Inside the short reservation transaction, take one shared transaction-scoped PostgreSQL advisory lock before counting active global requests. Pilot limit is two globally, one per user. Use that same lock in every reserve path and retain row locks for account updates. The global lock serializes a few short SQL statements, not provider HTTP calls; document the ceiling with a vaak: comment and replace with per-slot rows if reservation contention becomes measurable.

Dispatch at most once for each request ID:
- Commit reserved -> processing and dispatch_attempts=1 before making the external call.
- Call the speech provider outside the transaction.
- Success changes processing -> succeeded and settles once; cache the result and return it.
- A known failure releases once and records failed.
- An uncertain timeout/crash records unknown; do not automatically resubmit the same audio.
- Deadline is 90 seconds; maintenance releases abandoned reservations only after deadline plus a 30-second grace. Late success must use a conditional state update; it cannot settle after release.
- The provider may have billed an uncertain request. Absorb that uncertain provider cost; do not claim exactly-once external execution. Customer retries with the old ID retrieve its state, never silently create another paid request.
- A deliberate fresh retry gets a new ID, a clear user action, and another reservation.

A successful result whose 15-minute cache has expired returns a stable result_expired outcome and retained usage metadata. It must not silently transcribe/charge again. The desktop retains the result it already received.

Scheduled maintenance every five minutes uses FOR UPDATE SKIP LOCKED for expiration and unique operation keys for release. It also clears expired result_text, expired login attempts and expired session families. Results stop being served at 15 minutes; routine physical deletion occurs on the next five-minute run, and backups have their own retention. Alert on a failed cleanup run. Reconcile ledger sums against wallet snapshots; report mismatch and block further affected-account spending until reviewed. Never "fix" money by overwriting the snapshot silently.

## 8. Audio, provider and API contracts

Limits for v1:
- Authenticate before buffering audio. Stream and stop reading beyond 10 MiB; Content-Length alone is insufficient.
- Accept only RIFF PCM WAV, one channel, 16-bit, 16 kHz; duration >0 and <=300 seconds.
- Use Python wave plus actual bytes/frame-length checks; reject truncated data and oversized or inconsistent headers. Do not trust a renderer duration or MIME label.
- No arbitrary remote audio URLs, no transcoder, no ffmpeg and no Python multipart dependency for incoming audio.
- One joined processed WAV per managed capture, with auto language by default. Permit explicit en/hi only if the UI exposes that choice.
- Backend ignores caller-selected provider/model; the versioned managed model is server-controlled.
- Initial provider HTTP timeout: connect 5 seconds, total 60 seconds; no automatic retry of a potentially billable POST.
- Per-user request limit: 10 starts/minute, plus active request caps. Persist recent-start checks in PostgreSQL so replicas cannot multiply quotas.
- Reserve a conservative provider-cost estimate against a configured UTC-day budget under the global reservation lock. Include the provider's minimum billable duration. Sum estimates for reserved and dispatched requests plus actual known costs using the greater value for each request; unknown dispatches retain their estimate. A confirmed pre-dispatch failure can clear its estimate. A request spanning UTC midnight remains attributed to its reservation day. Dispatch is disabled when remaining budget is insufficient.

The billed duration is the WAV actually submitted after existing voice/silence processing, rounded by section 7; it is not microphone wall-clock recording time. Show that distinction in usage. A successful provider response containing empty/invalid transcript text is a no_transcript failure: release customer credits while retaining its provider-cost estimate.

Versioned endpoints:

| Method / path | Contract |
| --- | --- |
| GET /health/live | Process alive; no internals or secret configuration. |
| GET /health/ready | Database reachable and migration revision current; otherwise 503. |
| GET /v1/capabilities | Managed availability, payments availability, price, duration limits and supported model/version. |
| POST /v1/auth/google/start | desktopChallenge + loopbackUri -> flowId + state + authorizationUrl. |
| GET /v1/auth/google/callback | Google browser callback; issues one-use app handoff only. |
| POST /v1/auth/google/exchange | flowId + handoffCode + verifier -> app session tokens. |
| POST /v1/auth/refresh | refreshToken -> rotated native session. |
| POST /v1/auth/logout | Revoke current app session/family as documented. |
| GET /v1/me | ID, name, email, account status; never token hashes. |
| GET /v1/wallet | balanceMs, reservedMs, availableMs and price. |
| GET /v1/usage | Owner-only cursor pagination; maximum 50 records; no other account's history. |
| POST /v1/transcriptions | Authorization bearer, Idempotency-Key UUID, optional language query, body audio/wav. |
| GET /v1/transcriptions/{requestId} | Owner-only status/result; accepts the persisted client request UUID. |
| POST /v1/billing/checkouts, phase 2 | offerId + idempotency key -> fixed-provider HTTPS checkout URL and orderId. |
| GET /v1/billing/orders/{orderId}, phase 2 | Owner-only server-verified payment state. |
| POST /v1/billing/webhooks/{provider}, phase 2 | Provider signature verification over bounded raw body, no app bearer token. |

Use the Idempotency-Key as the request UUID scoped to the authenticated user, so the desktop can poll after losing the very first POST response. Return 202 for still-processing duplicates, 200 for success and stable terminal errors otherwise.

Success maps to the existing camelCase TranscriptResult, with providerId="vaak", model="managed-v1", text, durationMs, providerRequestStartedAt, providerResponseReceivedAt, providerEvents=[]; add optional requestId, chargedMs and balanceMs. Server provider/model remain internal usage fields.

Errors: structured {error:{code,message,requestId,retryable}}. Use 401 session_expired, 402 insufficient_credits, 409 idempotency_conflict/request_in_progress/result_expired, 413 audio_too_large, 415 unsupported_audio, 422 invalid_audio, 429 rate_limited with Retry-After, 502 provider_failed and 503 managed_unavailable. Avoid telling the user to retry an ambiguous billable POST; return request status and polling instructions.

No browser CORS is needed for the native API client. Restrict forwarded proxy headers to trusted hosting behavior. Do not trust arbitrary X-Forwarded-For as the rate-limit identity.

## 9. Desktop integration and configuration

Add apps/desktop/src-tauri/src/cloud.rs rather than scattering authenticated HTTP and tokens across React.
- Own app-session memory, keychain persistence, the bounded loopback listener, refresh and request polling here.
- Reuse installed reqwest, tokio, keyring, serde, sha2, base64 and uuid. Add tokio's net feature for the listener. Check existing browser-opening support before adding a dependency.
- Add commands cloud_account, cloud_login, cloud_logout, cloud_wallet, cloud_usage and, only in phase 2, cloud_checkout. Register in lib.rs, build.rs, command policy and capability files together.
- The native speech::transcribe boundary recognizes provider_id "vaak" before BYOK credential/config validation. Add managed handling to status checks as well.
- Pass the stable managed request UUID through transcribe_recording and persist it in the existing dictation record before dispatch. Updating an old record's missing field is compatible through serde defaults.
- Retain the same record for a response recovery, insertion retry or app restart. Distinguish reinsert from re-transcribe. Reinsert uses the already retained transcript and costs zero.
- Managed useDictationLoop and HomePanel retry submit processedAudio once; BYOK retains its current segment behavior.
- A managed account check verifies login/balance without secretly spending money. An explicit paid audio test must disclose its charge.
- Insufficient credits keeps the recording locally according to existing history rules and offers recharge or mode change. Do not overwrite transcript/history on a billing error.
- Disabled/unconfigured service hides or disables managed actions with a useful reason; local/BYOK remains usable.
- Login/checkout buttons have loading, cancellation and error states, keyboard access, visible focus and announced balance/error changes.

VITE_CLOUD_BASE_URL is a public, build-time API URL. Rust must consume the same value at compile time, with cargo:rerun-if-env-changed=VITE_CLOUD_BASE_URL in build.rs. Production allows HTTPS to the intended API host; allow loopback HTTP only in development. Never accept an arbitrary renderer-provided destination and attach app tokens to it.

Proposed stable public endpoint: https://api.vaak.dev, subject to ownership/DNS verification before deployment. A build-variable change requires a desktop release; choosing a stable hostname avoids rebuilds for Container Apps hostname changes.

Keep bearer traffic in Rust. No broad CSP connect-src wildcard. If an existing renderer path actually requires API access, add only the exact API origin. Hosted checkout opens in the system browser after Rust verifies the returned provider URL against the configured allowlist.

## 10. Infrastructure, secrets and deployment

Use a separate Vaak Azure resource group, state key, identities and database. No Copilot production resources or credentials are reused.

| Resource | Pilot shape / reason |
| --- | --- |
| Container Apps environment | Workload-profiles environment supporting Consumption; VNet integrated, public HTTPS API ingress. |
| API app | One Uvicorn worker, 0.25 vCPU / 0.5 GiB initial sizing, min replicas 0, max 2. Measure cold starts and memory before changing. |
| VNet | Proposed 10.77.0.0/16; check address conflicts first. ACA subnet 10.77.0.0/24; PostgreSQL delegated subnet 10.77.1.0/28. |
| PostgreSQL | Version 16, proposed B_Standard_B1ms, 32 GiB storage, seven-day backups, no HA for private pilot. Verify regional SKU/quota before apply. |
| DB networking | Private VNet integration and private DNS ending .postgres.database.azure.com, linked to the VNet. No public allow-all firewall or NAT gateway for an assumed requirement. |
| Key Vault | RBAC + soft delete; managed identity references. Secret values provisioned outside Git. |
| Container image | Public GHCR image pinned by digest; no build-time secrets. Avoid an ACR fixed cost unless GHCR proves unsuitable. |
| Migration job | Manually triggered Container Apps Job on the same network/image, migration-only identity/secrets. |
| Maintenance job | Scheduled Container Apps Job every five minutes, DML identity, same image. |
| Logs | Bounded retention and ingestion budget, structured metadata only. No raw bodies, authorization headers, Google codes or transcript text. |
| State | Independent Azure Blob backend, lease locking, versioning and OIDC/RBAC. State/plans treated as secret-bearing artifacts. |

Consumption free grants do not make PostgreSQL, storage, networking, secrets and logging free. PostgreSQL is the main standing cost. Before paid launch, estimate region-specific total cost and decide whether min replicas=1 is worth removing cold starts.

Terraform roots:
- bootstrap/ creates the separate remote-state resources. Initially keep bootstrap state protected locally, then migrate it into its own state key; application state uses a different key. Do not commit either.
- azure/ owns network, DB, identities, secret references, jobs, app configuration and scaling.
- GitHub deployment owns API and job image revisions only. Terraform ignore_changes is restricted to those image fields, never the whole template/environment.
- Commit provider lockfile, examples and nonsecret resource configuration. Ignore .terraform/, *.tfstate*, real *.tfvars, saved plans and backend.hcl.
- sensitive=true redacts display but does not remove values from state. If a database password is generated/managed by Terraform, protect it as a state secret; do not claim all secrets are absent from state.

Configuration names, with examples only:
~~~text
APP_ENV=development
PUBLIC_BASE_URL=http://127.0.0.1:8000
DATABASE_URL=postgresql+asyncpg://vaak:vaak@127.0.0.1:5432/vaak
GOOGLE_CLIENT_ID=<set outside Git for deployed environments>
GOOGLE_CLIENT_SECRET=<Key Vault reference in Azure>
GOOGLE_REDIRECT_URI=http://127.0.0.1:8000/v1/auth/google/callback
GROQ_API_KEY=<Key Vault reference in Azure>
MANAGED_ENABLED=false
PAYMENTS_ENABLED=false
PILOT_USER_IDS=<explicit operator-controlled allowlist>
DAILY_PROVIDER_BUDGET_USD=<explicit operator-set limit required to enable managed>
~~~

Keep customer price and supported audio limits in server code initially rather than adding unnecessary configuration knobs. Readiness requires valid enabled-feature configuration; production startup refuses localhost callback URLs or missing spend limits when managed is enabled.

Deployment sequence:
1. Local/PR checks build the container without cloud credentials.
2. Trusted workflow_dispatch runs against a protected Vaak environment; GitHub OIDC identity scoped to this repo, ref/environment and Vaak resources.
3. Push immutable image digest, update the migration job image and run migrations once; wait for successful completion.
4. Update maintenance image and API image to that digest.
5. Verify ready endpoint, deployed digest, Google flow, a test-credit transcription and wallet ledger.
6. If application verification fails, restore the previous API digest. Use backward-compatible expand migrations; no automatic destructive schema downgrade.
7. Keep purchases and public managed access disabled until their gates pass.

A first deployment can create the app disabled/unready before migrations, run the migration job, then deploy the serving revision. Do not run Alembic concurrently in every API replica startup.

First establish the origin endpoint and TLS. Add verified custom-domain DNS/certificate afterward; do not introduce proxy/certificate ambiguity into bootstrap. Verify POST timeouts and response sizes through the eventual domain/proxy before desktop release.

Actual cloud resource creation, production changes and live charges are distinct execution steps, outside this planning task.

## 11. Payments: boundary defined, provider deferred

Do not research or select a gateway as a prerequisite to the remaining work. Selection requirements are recorded: India-based seller onboarding, international USD checkout, legitimate sale of non-transferable service credits, refunds, signed webhooks, settlement currency/fees and small USD 5 transaction economics.

Before selection, PAYMENTS_ENABLED=false; the UI does not present a usable purchase button or imply live billing is ready. Pilot grants use a CLI requiring an explicit user ID, credit amount, reason and unique reference, never a public grant endpoint.

When the user resumes payments:
1. Verify provider eligibility for this exact product and account, currencies, settlement, and credit/refund terms using official documentation.
2. Implement only that provider in payments.py; do not build an abstract payment framework or support three gateways.
3. Checkout accepts only offerId, generates/reuses an idempotent server order, and derives price/currency/credits from the catalog.
4. A browser return URL is a status page, never proof of payment.
5. Validate webhook signature using raw bytes, bound body size, deduplicate provider event IDs, and fetch/validate canonical provider order/payment state before granting.
6. Match our order ID, merchant account, amount, currency and completed state; atomically mark paid, append one grant ledger entry and increase wallet balance.
7. Persist all independent event IDs but make the grant operation unique by payment order. Two different success events cannot grant twice.
8. Handle out-of-order success/failure/refund events from provider truth, not arrival order.
9. For partial refunds, compute the cumulative revoked credit target from total refunded_minor, then subtract prior revocations; do not round each event independently. Full USD 5 refund revokes exactly 30,000,000 ms.
10. Refund/chargeback can produce a billing_hold when credits have been spent. Prevent new reservations on held accounts and serialize adjustment against wallet activity.
11. Acknowledge successful processing only after commit; return retryable failure on transient DB errors.
12. Sandbox tests and one deliberately authorized live checkout/refund are the final gates before enabling purchases.

Revalidate the daily speech budget independently of payments: a successful recharge does not bypass the provider-spend kill switch.

## 12. Implementation tasks and verification

Complete tasks in order. Keep commits limited to the files for each coherent task; do not auto-push or mix existing unrelated edits.

### Task 1 — Contract, price and backend package

Files: apps/backend/pyproject.toml, .python-version, .env.example, README.md, compose.yaml; root .gitignore; docs/POSITIONING.md and docs/ROADMAP.md.

- [ ] Check git status, read root README/AGENTS, and confirm there are no backend files to reuse.
- [ ] Create the uv package with the stack above; pin compatible versions through uv.lock. No imported Copilot pyproject or production IDs.
- [ ] Add only local PostgreSQL to compose.yaml, a healthcheck and a named volume; bind its development port to 127.0.0.1.
- [ ] Add Python/uv/Terraform local artifacts to .gitignore while preserving .env.example and *.tfvars.example.
- [ ] Document the authoritative price and the disabled-payments pilot boundary.

Commands from apps/backend after creating the package:
~~~powershell
uv sync
docker compose up -d --wait
uv run python -c "import fastapi, sqlalchemy, asyncpg, httpx; print('backend dependencies ready')"
~~~
Expected: healthy local PostgreSQL; printed dependency message. No cloud resources.

### Task 2 — Lifespan, database and first migration

Files: src/vaak_backend/{main,config,db,models}.py, __init__.py, alembic.ini, migrations/env.py, migrations/versions/0001_accounts_credits_transcription.py, tests/test_backend.py.

- [ ] Add a unittest health check asserting live=200 and ready=503 before DB/migrations are available.
- [ ] Implement one engine/client per process in FastAPI lifespan and deterministic shutdown; create request-scoped sessions with explicit commit/rollback.
- [ ] Define the six initial tables and indexes from section 6; do not create payment tables before phase 2.
- [ ] Configure Alembic with the same settings/model metadata and apply the initial revision.
- [ ] Test clean database upgrade and ready=200, then test that an outdated schema remains unready.

Commands from apps/backend:
~~~powershell
uv run alembic upgrade head
uv run python -m unittest discover -s tests -p "test_*.py" -v
uv run uvicorn vaak_backend.main:app --host 127.0.0.1 --port 8000
~~~
Expected: one migration head, passing health/schema checks, no migration-on-request behavior. Use an explicitly separate test database; refuse to reset a non-test database.

### Task 3 — Wallet and recovery invariants

Files: src/vaak_backend/credits.py, maintenance.py, tests/test_backend.py.

- [ ] Add frame-boundary assertions from section 7 and a real-Postgres race: two concurrent 60-second reservations against 100 seconds yield exactly one success.
- [ ] Add ledger tests for grant/reserve/settle/release and duplicate operation keys; assert both snapshot and sum of ledger deltas.
- [ ] Implement the guarded UPDATE, row locks, transaction-scoped global reservation lock and operation-key uniqueness.
- [ ] Add deadline/late-response tests proving one release, no late double settlement and no negative reserved amount.
- [ ] Add the explicit maintenance CLI: grant --user-id UUID --credit-ms N --reference TEXT --reason TEXT, expire, and reconcile. Grant requires positive bounded integers and a unique reference.
- [ ] Implement five-minute maintenance semantics and nonzero exit/report on a reconciliation mismatch.

Minimal reusable assertion helper in tests/test_backend.py:
~~~python
def assert_wallet_invariant(balance_ms, reserved_ms, entry_deltas):
    assert reserved_ms >= 0
    assert sum(delta[0] for delta in entry_deltas) == balance_ms
    assert sum(delta[1] for delta in entry_deltas) == reserved_ms
~~~

Run the unittest command above against PostgreSQL, not a SQLite substitute. Expected: no duplicate debit/grant, no ordinary overspend, every state transition reconciles.

### Task 4 — Google sign-in and native session handling

Files: src/vaak_backend/auth.py, main.py, tests/test_backend.py; apps/desktop/src-tauri/src/{cloud,lib}.rs, src/commands/mod.rs, build.rs, Cargo.toml, capabilities/main.json; apps/desktop/src/lib/tauri/cloud.ts.

- [ ] Add mocked-Google tests for valid claims and rejection of wrong audience/issuer/nonce, expired token, unverified email and a substituted Google sub.
- [ ] Add tests for bad loopback URI, expired state, replayed callback, wrong verifier and consumed handoff.
- [ ] Implement the eleven-step flow in section 5; no Google tokens in desktop redirects.
- [ ] Add refresh-family rotation/replay and logout tests.
- [ ] Implement native loopback, keychain session, refresh and typed bridge; register commands/policies/allowlists together.
- [ ] Manually verify browser cancellation, account switching, logout and restart without exposing tokens in renderer devtools/logs.

Expected: Google account becomes a Vaak account; only native code possesses the app session; local mode still works without login. Google project/client configuration is a separate setup action, not credentials committed to the repo.

### Task 5 — Audio endpoint and one speech provider

Files: src/vaak_backend/transcription.py, providers/groq.py, main.py, tests/test_backend.py.

- [ ] Add in-memory wave fixtures using the stdlib; test valid frames, zero frames, truncated PCM, stereo, wrong rate/bit depth, >300 seconds and upload >10 MiB.
- [ ] Implement authenticated bounded body reading and frame-derived duration/fingerprint.
- [ ] Add MockTransport cases for provider success, 400/401/429/500, timeout and malformed response.
- [ ] Wire reserve -> committed processing -> one provider call -> conditional settlement/cache.
- [ ] Test same-key concurrent POSTs make one mocked provider call, mismatched payload=409, owner-only polling and expired-result behavior.
- [ ] Test provider timeout/crash recovery releases customer credits without automatically redispatching.
- [ ] Implement per-user start limits, global active cap and conservative provider-spend budget; disabled service makes zero vendor calls.

All tests use real PostgreSQL for transactions and httpx.MockTransport for external HTTP. Expected: exactly one vendor dispatch per request ID; no customer debit on failed/unknown outcomes. Do not treat this as a claim of exactly-once behavior at an external service.

### Task 6 — Managed desktop dictation, balance and retry

Files: apps/desktop/src-tauri/src/{cloud,config,lib}.rs, providers/{mod.rs,speech/mod.rs}, commands/mod.rs, storage/dictation_records.rs, build.rs, capabilities/{main,voice-capsule}.json; src/lib/tauri/{cloud,providers}.ts; src/features/dictation/hooks/useDictationLoop.ts; src/features/home/HomePanel.tsx; src/features/settings/speech-provider/onboardingProviderVerification.ts; src/features/settings/managed/ManagedAccount.tsx; onboardingContent.ts and OnboardingFlow.tsx in src/features/onboarding/; corresponding existing tests.

- [ ] Add a managed-route regression that succeeds without a BYOK key; retain existing local provider tests.
- [ ] Persist request identity before native dispatch and recover it after a simulated lost response/restart.
- [ ] Branch all three transcribeRecording caller paths correctly; managed capture/retry sends one joined WAV with language auto.
- [ ] Distinguish reinsert, poll existing request, and explicit fresh transcription in the activity UI.
- [ ] Add account/balance/recent usage to existing Settings; no new dashboard route is required.
- [ ] Keep managed enrollment behind API capability/allowlist until the pilot is ready; purchases remain disabled.
- [ ] Verify main/capsule command restrictions and the compiled trusted URL.
- [ ] Run existing frontend and Rust checks, then manually dictate Hindi, English and Hinglish into another application.

Commands from repository root:
~~~powershell
npm run typecheck
npm run lint
npm test
npm run build
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
~~~
Expected: existing regressions pass; managed test asserts one request for a multi-segment recording and zero charge for insertion retry. Extend existing test files instead of adding a second frontend test framework.

### Task 7 — Container, CI and infrastructure definitions

Files: apps/backend/{Dockerfile,.dockerignore}; infra/terraform/bootstrap/*.tf; infra/terraform/azure/*.tf and examples; .github/workflows/{backend-ci,backend-deploy,infra-plan}.yml.

- [ ] Build a small multi-stage uv image with frozen lockfile, non-root runtime, one worker and no application secrets.
- [ ] Add CI PostgreSQL service and the same unittest command. Fork PRs receive no cloud identity or deployment secrets.
- [ ] Define separate state bootstrap and flat Azure application roots following section 10.
- [ ] Set private DB networking, app/migration/maintenance identities and job commands; no public database firewall exception.
- [ ] Add manually triggered protected deployment with OIDC, migration wait, image digest pinning and verified rollback target.
- [ ] Supply VITE_CLOUD_BASE_URL consistently to desktop release builds; do not put server credentials into VITE_ variables.
- [ ] Run local syntax/build checks before requesting any cloud execution.

Commands from repository root:
~~~powershell
docker build -t vaak-backend:check apps/backend
terraform -chdir=infra/terraform/bootstrap fmt -check
terraform -chdir=infra/terraform/bootstrap init -backend=false
terraform -chdir=infra/terraform/bootstrap validate
terraform -chdir=infra/terraform/azure fmt -check -recursive
terraform -chdir=infra/terraform/azure init -backend=false
terraform -chdir=infra/terraform/azure validate
~~~
Expected: container builds and both Terraform roots validate. Provider schemas/versions are locked during implementation. A real terraform plan needs selected subscription/region and authenticated remote-state access; validate alone does not establish deployability or cost.

### Task 8 — Private pilot and documentation

Files: README.md, docs/{ARCHITECTURE,SECURITY,POSITIONING,ROADMAP}.md; apps/backend/README.md; apps/website/{index.html,privacy.html,verify.mjs}; deployment configuration from Task 7.

- [ ] Review a concrete region-specific terraform plan and cost estimate, then obtain authorization for that exact deployment.
- [ ] Deploy a disabled instance, run migrations, configure Google and speech secrets, verify TLS/DNS, then enable only allowlisted pilot accounts.
- [ ] Give explicit auditable test credits through the maintenance CLI.
- [ ] Run 20 representative Hindi/English/Hinglish samples across short/long clips; record transcript correctness, end-to-end median/p95 latency, failure rate and actual provider cost.
- [ ] Set the go/no-go thresholds before the run: proposed zero duplicate debit, zero leaked account data, successful recovery tests, acceptable Hinglish transcription by user review, and a user-accepted measured latency. Do not invent a promised p95 before measurement.
- [ ] Confirm stopping/timeout/restart, exhausted credits, provider failure, app offline, disabled managed service and BYOK fallback.
- [ ] Verify backup restoration into an isolated test DB and reconcile the restored ledger; do not restore over the live database.
- [ ] Update privacy/copy to match actual cloud behavior and 100-minutes-per-dollar pricing; keep purchases described as unavailable until phase 2.
- [ ] Run the website's existing static verification.

Command from repository root:
~~~powershell
node apps/website/verify.mjs
~~~
Expected: website/docs checks pass, no obsolete price or unsupported live-purchase claim. Record pilot measurements before deciding to spend effort on expansion.

### Task 9 — Paid checkout, only after provider selection resumes

Files: src/vaak_backend/payments.py, models.py, main.py, maintenance.py, migrations/versions/0002_payments.py, tests/test_backend.py; native cloud checkout command/bridge; ManagedAccount.tsx; docs/site pricing/privacy.

- [ ] Select the India-available provider against section 11 requirements and verify account eligibility.
- [ ] Add the payment schema, one concrete checkout/webhook implementation and fixed catalog.
- [ ] Test forged signature, wrong amount/currency/account, duplicate order events with different event IDs, out-of-order notifications, DB rollback/retry, partial refund and chargeback after spend.
- [ ] Verify the exact grant invariant: one completed USD 5 order contributes exactly +30,000,000 ms, regardless of webhook replay.
- [ ] Complete sandbox checkout/refund and only then seek authorization for one concrete live charge/refund.
- [ ] Enable purchases only after payment state, grant, refund, desktop balance and disclosure checks pass together.

No mocked adapter is evidence that live billing works. Until this task passes, the deliverable is a functioning private managed pilot.

## 13. Operational checks and release gates

Metrics: authenticated active users, completed requests, failed/unknown requests, delivered audio seconds, customer charged seconds, reserved balance, provider estimated/actual USD, payment gross/fees/refunds and reconciliation failures. Requests at Cloudflare are not a proxy for human product usage.

Log request IDs, state changes, durations, status codes and provider request IDs. Avoid raw audio, transcript, payment card details, authorization headers, login query strings and full webhook bodies. Keep successful request metadata so usage is observable rather than inferring activity from error logs.

Required acceptance:
- [ ] Local/BYOK works when API, Google and payment provider are offline.
- [ ] Google login/revoke/replay tests pass and account ownership is enforced.
- [ ] Row-lock concurrency, ledger reconciliation and request replay checks pass on PostgreSQL.
- [ ] A lost response does not cause another automatic speech call/debit.
- [ ] No secrets in Git, container layers, desktop VITE variables or renderer storage.
- [ ] Terraform uses separate Vaak state/resources and private DB networking.
- [ ] Migration, maintenance, backup restoration and image rollback are demonstrated.
- [ ] Real Hindi/English/Hinglish behavior and provider cost are measured.
- [ ] Purchases stay disabled until Task 9, including gateway eligibility and refund validation.

Use Azure budget alerts for notification, not as a hard spending cap. The application's reservation budget and kill flags prevent new provider dispatch. Keep MANAGED_ENABLED=false as a tested kill switch while local/BYOK remains available.

## 14. Economics and external prerequisites

At the user's rate, customer revenue is USD 0.60 per audio hour. Groq's currently documented turbo rate is USD 0.04/hour with a ten-second minimum per request. These are vendor facts to recheck before launch, not a margin guarantee. Very short dictations, provider retries, gateway fixed fees, USD conversion, taxes, standing database cost and support materially affect net income.

Charge customers according to the disclosed actual-audio rounding rule, while recording the provider's minimum-billed duration separately. Sending one joined WAV per capture avoids multiplying vendor minimums by VAD segment count. If short-clip economics fail, revisit the offer openly before paid launch rather than silently changing credit deductions.

External setup required before an actual deployment: selected Azure subscription/region and budget, DNS ownership of the API hostname, dedicated Google OAuth client/consent configuration, speech-provider account/key/quotas, GitHub deployment environment/OIDC permission, and later an eligible payment merchant account. These are explicit deployment inputs; none blocks local package/schema/desktop work.

## 15. Primary references

Reviewed for this plan; recheck unstable limits/pricing during implementation:
- [Google server-side OAuth flow and secret handling](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Google OpenID Connect token claims and validation](https://developers.google.com/identity/openid-connect/openid-connect)
- [Azure Container Apps Consumption billing](https://learn.microsoft.com/en-us/azure/container-apps/billing)
- [Container Apps custom VNet environments](https://learn.microsoft.com/en-us/azure/container-apps/custom-virtual-networks)
- [PostgreSQL Flexible Server private networking](https://learn.microsoft.com/en-us/azure/postgresql/network/concepts-networking-private)
- [Azure PostgreSQL pricing](https://azure.microsoft.com/en-us/pricing/details/postgresql/flexible-server/)
- [Terraform Azure Blob backend and locking](https://developer.hashicorp.com/terraform/language/backend/azurerm)
- [PostgreSQL explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html)
- [Groq speech-to-text models, billing minimums and supported audio](https://console.groq.com/docs/speech-to-text)
- [Vite environment variables are public build-time configuration](https://vite.dev/guide/env-and-mode)
