# Optional managed dictation backend

Python 3.12, FastAPI, PostgreSQL 16, SQLAlchemy async, and Alembic. This service
does not participate in local or BYOK dictation. Managed mode defaults off;
production purchases stay disabled. The [Dodo sandbox guide](../../docs/DODO_PAYMENTS_PLAN.md)
covers a one-time USD 5 pack of 500 credits on a separate local database.

## Source layout

```text
src/vaak_backend/
  main.py                  ASGI entry point
  api/
    application.py         Pool lifetime, middleware and safe error handlers
    dependencies.py        Service wiring and authenticated account dependency
    routers/               System, auth, account and raw-WAV HTTP handlers
    schemas/               Typed request/response contracts, camelCase on the wire
  service/
    auth.py                Google handoff and opaque session lifecycle
    wallet.py              Credit grants, wallet locks and immutable ledger writes
    transcription.py       Admission, usage, single vendor dispatch and settlement
    maintenance.py         Expired reservations, sessions and cached-text cleanup
  domain/
    models/                SQLAlchemy account, wallet and transcription tables
    audio.py               PCM validation, measured duration and canonical WAV
    policy.py              Fixed pilot price and audio limits
    errors.py              Stable failures shared by services and HTTP handlers
    clock.py               Aware UTC timestamps
  infra/
    config.py              Server-only settings and fail-closed feature validation
    database.py            Bounded async engine and schema readiness
    security.py            One-way token hashing
    bootstrap.py           Explicit operator-only database role provisioning
  maintenance.py           Operator/scheduled CLI entry point
migrations/                Versioned, self-contained Alembic revisions
tests/                     API contracts and real PostgreSQL regression checks
```

This follows Copilot backend's `api → service → domain/infra` organization.
Routes validate HTTP inputs and delegate business operations to concrete services;
services do not import FastAPI or transport schemas. Domain models have no API
or infrastructure imports. Models stay SQLAlchemy Core tables so transaction and
migration behavior stay consistent without introducing another ORM dependency.

The app creates one database engine and one HTTP pool. Services acquire short
transactions on demand, commit a reservation before vendor HTTP, and settle using
the same account-locked ledger implementation as operator commands. No repository
interface, service base class, worker queue or cross-project dependency is needed
for this pilot.

## Development checks

Run from `apps/backend` after `uv sync --frozen` (includes the locked Ruff dev dependency):

```powershell
uv run --frozen ruff check .
uv run --frozen ruff format --check .
# Use the disposable test cluster described in Verify below.
$env:TEST_DATABASE_URL='postgresql+asyncpg://vaak:vaak@127.0.0.1:55432/vaak_test'
$env:VAAK_TEST_DISPOSABLE_CLUSTER='1'
uv run --frozen python -m unittest discover -s tests -v
```

Use `uv run --frozen ruff check --fix .` and `uv run --frozen ruff format .` to
apply lint fixes and formatting. Ruff uses Python 3.12, a 100-column target,
import sorting, naming, bugbear, upgrade and security checks, following Copilot's
rule families. Both checks run in backend CI alongside the database tests and
image build. Production images use `--no-dev` and do not install Ruff.

Database tests reset tables and migration tests reset cluster-wide role passwords.
CI rejects an entirely skipped suite. `/docs` exposes the typed OpenAPI contract,
including bearer auth, the raw `audio/wav` upload and stable sanitized errors.

## Run locally

From this directory, install [uv](https://docs.astral.sh/uv/), then:

```powershell
Copy-Item .env.example .env
docker compose up -d postgres
uv sync --frozen
uv run python -m alembic upgrade head
uv run python -m uvicorn vaak_backend.main:app --host 127.0.0.1 --port 8000 --no-access-log --no-proxy-headers
```

Compose exposes PostgreSQL on `127.0.0.1:5432` only. Its development password is
not suitable for hosted deployments. Keep `.env` and all credential values out
of source control. Set `PUBLIC_BASE_URL` to the backend's actual origin; the
Supabase callback is derived as `<PUBLIC_BASE_URL>/v1/auth/google/callback`.
Outside local development the public origin must use HTTPS.

`GET /health/live` checks the process. `GET /health/ready` checks database
connectivity and the exact Alembic revision. Deployment must run migrations as
a separate job before sending traffic to a new revision.

## Connect the desktop locally

From the repository root, launch the native app in a second PowerShell window:

```powershell
$env:VITE_CLOUD_BASE_URL='http://127.0.0.1:8000'
npm run tauri:dev
```

Use the backend's actual port if it differs. For local development, both
`npm run tauri:dev` and `npm run tauri dev` pass the public `VITE_CLOUD_BASE_URL`
from Vite's development settings to the native Rust build. You can set it in
`apps/desktop/.env.development.local`. An explicit shell value takes precedence,
including an empty value to disable Managed Vaak. Restart the dev command after
changing the URL. Set it separately for production builds, which require an
HTTPS origin and must never embed server credentials.
Open Settings â†’ Speech provider â†’ Set up Managed Vaak. The service remains
available for Google sign-in once Supabase is configured below. Transcription
stays unavailable until the provider key, an allowlisted account and test credits
are configured. The browser-only Vite preview cannot access
the native keychain or perform desktop authentication.

## Google login through Supabase Auth

Supabase brokers Google identity; Vaak keeps its existing account IDs, credit
ledger and revocable desktop sessions. No Supabase SDK, service-role key, Google
secret or Supabase token is bundled into desktop. Only hosted HTTPS
`*.supabase.co` project origins are supported by backend and native URL validation.

1. Create a Supabase project for Vaak and copy its **Project URL** and
   **publishable** API key (`sb_publishable_...`) into the ignored backend `.env`:
   ```dotenv
   PUBLIC_BASE_URL=http://127.0.0.1:18080
   SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
   SUPABASE_PUBLISHABLE_KEY=sb_publishable_REPLACE
   MANAGED_ENABLED=false
   PAYMENTS_ENABLED=false
   ```
   Use the actual backend port. Legacy anon JWT keys, secret keys and service-role
   keys are not accepted. The existing `DATABASE_URL` remains the application
   database; using Supabase Auth does not move wallets into Supabase.
2. In Google Cloud, create an OAuth **Web application** client. Its authorized
   redirect URI is `https://YOUR_PROJECT_REF.supabase.co/auth/v1/callback`.
   Configure the consent screen and add pilot Google accounts as test users
   while the Google app is in testing.
3. In Supabase **Authentication → Sign In / Providers → Google**, enable Google
   and save that Google client ID and secret. Keep nonce checking enabled.
   Only Google is needed for this pilot.
4. In Supabase **Authentication → URL Configuration**, set the Site URL to your
   backend origin and add this Redirect URL (replace the origin/port as needed):
   ```text
   http://127.0.0.1:18080/v1/auth/google/callback\?state=*
   ```
   The backslash escapes the literal `?` in Supabase's glob pattern. Only the
   random state value varies; keep the callback host and path fixed. Add a
   separate HTTPS entry for the deployed backend before testing production.
5. Apply `uv run --frozen python -m alembic upgrade head`, restart the API and
   launch the native desktop app with the matching `VITE_CLOUD_BASE_URL`.
   `/v1/capabilities` now returns `loginEnabled: true`, even with
   `managedEnabled: false`. Open Managed Vaak and **Sign in with Google**.
   Check the account email/name and sign out. No speech key or test credit is
   required for this login-only check.

The browser and native handoff use two independent S256 PKCE proofs:

1. Desktop binds literal `127.0.0.1` on a random port and sends
   `{desktopChallenge,loopbackUri}` to `POST /v1/auth/google/start`.
   Only `http://127.0.0.1:<1024..65535>/callback` is accepted.
2. Backend stores five-minute state and a temporary server-side provider verifier,
   then returns `{flowId,state,authorizationUrl}`. Desktop opens the hosted
   Supabase authorization URL in the system browser.
3. Supabase verifies Google and redirects a PKCE code to the backend. Backend
   claims state once, erases the stored verifier, exchanges the code with Supabase
   and calls `/auth/v1/user` with the resulting access token. Only its verified
   Google `identities[].identity_data` is used; editable `user_metadata` is ignored.
   Google `sub` preserves the existing Vaak account and wallet. Email changes
   update the profile without merging accounts by email.
4. Backend redirects to desktop loopback with only `flowId`, `state` and a
   60-second one-use `handoffCode`. Desktop validates flow/state and submits its
   verifier to `/v1/auth/google/exchange`.
5. Desktop stores Vaak's refresh token in the OS keychain. Access lasts 15 minutes;
   refresh rotates within an absolute 30-day family lifetime. Replay or logout
   revokes the family. The server stores Vaak token hashes only.

Supabase/Google credentials are never returned to desktop. Supabase access and
refresh tokens are not persisted by Vaak; Supabase is used at sign-in, while
Vaak session revocation and account disabling remain local to this backend.
Revision `0002_supabase` preserves accounts, credit history and Vaak sessions,
but in-flight direct-Google browser logins must restart.
The migration renames the login proof column. An API built for `0001_managed`
cannot serve the new schema. Coordinate that cutover separately and only use
automatic image rollback when the previous images support the target schema.
Never automatically downgrade the database during image rollback.

Setup references: [Google provider](https://supabase.com/docs/guides/auth/social-login/auth-google),
[PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow),
[redirect patterns](https://supabase.com/docs/guides/auth/redirect-urls).

Unauthenticated login starts are capped at ten per socket peer per minute, with
1,000 outstanding flows globally. Proxy headers are deliberately not trusted;
behind a proxy this conservative cap may aggregate users. Use a dedicated,
trusted ingress admission policy before expanding the pilot.

## Enable a pilot account

After configuring and testing Supabase Google login, set `ASSEMBLYAI_API_KEY`, a positive Decimal
`DAILY_PROVIDER_BUDGET_USD`, and `MANAGED_ENABLED=true`, while keeping
`PILOT_USER_IDS` empty. Restart the backend. This makes desktop sign-in available
but admits nobody to transcription. Sign in with Google, then obtain the account
UUID from the native `cloud_account` response or, as the private DB operator:

```sql
SELECT id, email FROM users ORDER BY created_at DESC LIMIT 20;
```

Add only the intended UUID to the comma-separated `PILOT_USER_IDS`, grant test
credits below, restart the backend and refresh the desktop balance. An empty
allowlist admits nobody to speech requests. Keep `PAYMENTS_ENABLED=false` outside
the isolated Dodo sandbox. `MANAGED_ENABLED=false` disables paid transcription;
Google sign-in remains available when Supabase is configured.

Current native builds post PCM16 mono at 16 kHz to `POST /v1/transcriptions/live`
while recording. After capture, the desktop saves the request UUID locally
before closing the HTTP body. FastAPI forwards each chunk to AssemblyAI Sync
and returns one final transcript. It reserves up to 60 seconds (or the lower
available balance in whole seconds)
before sending audio and charges only measured audio on success. If the upload
exceeds the reservation the request fails and the desktop keeps the recording.
A disconnected upload or an eight-second gap in incoming audio releases the
credit hold.
The request UUID can retrieve a settled result via `GET /v1/transcriptions/{id}`.

Set `MANAGED_CONCURRENCY_LIMIT` to raise the default of 2, up to 20. Verify that
the hosted ingress forwards chunks before EOF and measure desktop
release-to-insert latency before increasing the pilot. Use the same request ID
for status recovery. The older WAV route remains available for clients using
`GROQ_API_KEY`.

```powershell
uv run python -m vaak_backend.maintenance grant --user-id <UUID> --credit-ms 30000000 --reference pilot-2026-10-user1 --reason "Approved pilot test credit"
```

The reference is globally idempotent. Reusing it with different terms fails.
Each grant is bounded to 30,000,000 ms, with a required reference and reason.
There is no payment provider adapter, checkout endpoint, or credit-grant HTTP
endpoint. Reconciliation never rewrites financial history; a mismatch persists
a billing hold on the affected account until an operator investigates it.

## Managed audio contract

All account and audio routes require `Authorization: Bearer <accessToken>`.
`GET /v1/capabilities` is public and advertises enablement, price, model and the
five-minute limit. `GET /v1/wallet` returns integer `balanceMs`, `reservedMs`,
and `availableMs`. Its `liveEligible` flag includes the one-second credit minimum
for live dictation. The `batchEligible` flag checks account and provider access
for saved WAVs independently of balance. Compare `availableMs` with the full
rounded cost before upload. The server rechecks credit and capacity on admission.
`GET /v1/usage?limit=20&cursor=...` lists only that owner's records, newest first,
bounded to 50 items. It returns `items` and `nextCursor`.

`POST /v1/transcriptions?language=auto` accepts raw `audio/wav`, not multipart.
`Idempotency-Key` must be a UUID and is the public `requestId`. Language is
`auto`, `en`, or `hi`. Authentication and pilot eligibility precede upload
buffering. Uploads are bounded to 10 MiB and validated as complete mono PCM16
16 kHz WAV, greater than zero and at most 300 seconds. Only measured frames are
canonically re-encoded and forwarded; raw audio is never persisted. Actual
frame duration is reported; customer credit rounds up to whole seconds.

One global admission transaction lock enforces the configured active request limit,
one per user, ten starts per user per minute, and the daily provider budget.
A partial unique index also enforces the per-user active limit. Wallet row
locks prevent overspending. Ledger entries record both balance and reservation
deltas with unique operation keys. No transaction spans vendor HTTP.

The service commits the reservation before one provider POST. The WAV route
uses Groq's `whisper-large-v3-turbo`. A duplicate key returns
`202 {requestId,status}` while processing or the cached camelCase result for
15 minutes. Changing a WAV payload or changing the route or language for an
existing key returns 409. The live route uses a fresh key per capture.
Owner-only `GET /v1/transcriptions/{requestId}` polls the same record. After text
expires the key remains terminal and cannot cause another dispatch.

Success settles once. Empty text, malformed responses, provider errors and
timeouts release once. Unknown provider cost is absorbed; conservative budget
estimates remain counted, with a ten-second provider minimum at $0.04/hour.
`actual_cost_usd` stays null unless verified actual cost becomes available.
Abandoned reservations expire after a 90-second deadline plus 30-second grace;
late results cannot debit after release. Schedule this every five minutes:

```powershell
uv run python -m vaak_backend.maintenance run
```

`expire` and `reconcile` also work separately. Reconciliation exits nonzero on
mismatch. Cleanup expires OAuth attempts/session families and erases cached
transcripts; request/ledger metadata is retained for idempotency and audit.

Errors use `{error:{code,message,requestId,retryable}}`, including 401, 402,
409, 413, 415, 422, 429, 502 and 503. Admission errors include `Retry-After`
where applicable. Do not enable access logs: callback URLs contain one-use
secrets. Application code never logs audio, transcript, token, or provider body.

## Least-privilege database roles

For a fresh hosted database, set `DATABASE_URL` to an administrator URL only in
the private operator shell, and supply strong `VAAK_MIGRATION_DB_PASSWORD` and
`VAAK_API_DB_PASSWORD` environment variables (at least 20 characters each).

```powershell
uv run python -m vaak_backend.maintenance bootstrap-db
# Set DATABASE_URL to the vaak_migrator URL, then:
uv run python -m alembic upgrade head
# Set DATABASE_URL back to the administrator URL, then:
uv run python -m vaak_backend.maintenance bootstrap-db
```

The first bootstrap creates fixed `vaak_migrator` and `vaak_api` roles and
default grants. On PostgreSQL 16, a non-superuser role creator receives role
administration rights without inherited object privileges. Bootstrap explicitly
grants migration-role inheritance to the private operator so it can manage
default and existing table grants; the API never receives that membership.
The migration role creates/owns tables. The second bootstrap
grants existing tables and restricts ledger updates/deletes, user/account
deletes, and Alembic marker writes. Deploy the API and maintenance job with
the `vaak_api` URL, and only the migration job with `vaak_migrator`. Neither
role is superuser or can create databases/roles; API cannot create schema
objects. Never give the running API administrator credentials. Bootstrap is
operator-only, changes role passwords on rerun, and must target a dedicated DB.

## Verify

Use a dedicated disposable **local PostgreSQL cluster**. Migration tests change
the passwords of `vaak_api` and `vaak_migrator` across every database in the
cluster. A second database in the developer cluster would share those roles.
Use a loopback URL ending in `_test` without query parameters. For example, run
this in a separate shell and wait until PostgreSQL is ready.

```powershell
docker run --rm -p 127.0.0.1:55432:5432 -e POSTGRES_USER=vaak -e POSTGRES_PASSWORD=vaak -e POSTGRES_DB=vaak_test postgres:16
```

In a test-only shell run the suite against that cluster.

```powershell
$env:TEST_DATABASE_URL='postgresql+asyncpg://vaak:vaak@127.0.0.1:55432/vaak_test'
$env:VAAK_TEST_DISPOSABLE_CLUSTER='1'
uv run --frozen python -m unittest discover -s tests -v
```

Tests use real PostgreSQL transactions/locks and real Alembic migrations.
Supabase, AssemblyAI and Groq HTTP calls are mocked in the suite.
They cover money races and ledger replay, in-flight and completed idempotency,
account isolation, upload validation, Supabase PKCE/state/identity/handoff replay,
refresh reuse, provider failure/timeout/malformed results, reservation recovery,
readiness/model parity, and reconciliation holds.
