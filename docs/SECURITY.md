# Security And Privacy

## Security Model

Vaak must be safe for local-first use before cloud features exist.

The core rule is simple: local BYO-model usage should not require Vaak servers.

## Secrets

BYO provider API keys must be stored using OS-backed secure storage where
available:

- Windows Credential Manager.
- macOS Keychain.
- Linux Secret Service if Linux support is added.

Do not store provider keys in:

- browser localStorage
- logs
- crash reports
- synced settings
- plaintext config files

## Data Handling

Local mode:

- Audio is sent only to the selected transcription provider.
- Transcript text is sent only to the selected rewrite provider.
- Original captured audio and transcripts may be retained locally for activity
  history and playback; they are not uploaded to a Vaak server in local mode.
- Raw transcripts should not be synced by default.
- Focused app context should be minimized.

Managed cloud mode:

- The user must be signed in.
- Requests are processed by Vaak servers.
- Usage must be metered.
- Provider keys are server-side and owned by Vaak.
- Logs must redact user content unless explicit diagnostic mode exists.

The managed pilot uses Google identity through Supabase Auth and separate,
revocable Vaak sessions. Supabase verifies Google; the API exchanges a server-bound
PKCE code and fetches the verified Google identity from Supabase Auth. Editable
user metadata never links accounts. Provider tokens stay in server memory; a
temporary PKCE verifier is erased when the callback is claimed.
Vaak session revocation/account disabling remain local to the Vaak backend. Refresh tokens belong in the native OS keychain, not React storage.
Server-side session tokens are stored as hashes. The OAuth browser handoff is
short-lived, single-use and bound to a native challenge and loopback listener.

Audio is validated and forwarded in memory; the backend does not intentionally
retain audio files. Successful transcript responses are cached for 15 minutes so
a lost response can be recovered without another speech call. The five-minute
maintenance job clears expired text; backups retain historical data according to
the configured backup schedule. This is not a zero-retention guarantee. Usage
and credit-ledger records are retained separately for accounting and support.

Never pass a renderer-selected destination to the authenticated HTTP client.
The managed API URL is a public build configuration. Google OAuth secrets live
in Supabase's provider settings; speech-provider keys stay on the Vaak server.
Neither belongs in the `VITE_` namespace.

Credit changes require one database transaction containing both the ledger entry
and wallet update. A unique request ID protects against duplicate transcription
and debit. An uncertain provider timeout must not trigger an automatic fresh
billable request. PostgreSQL stays private in the Azure deployment, and the API
does not receive schema-owner credentials.

## Logging

Never log:

- API keys
- authorization headers
- raw audio
- full transcripts by default
- focused-field contents by default

Allowed logs:

- provider id
- stage name
- status code
- latency
- redacted error class
- request id

## Abuse And Cost Controls

Before managed cloud launch, implement:

- user quotas
- fair-use limits
- rate limits
- request size limits
- provider timeout limits
- billing status checks
- basic anomaly detection

These controls are part of profitability, not optional infrastructure polish.

## Open-Source Trust Rules

- Make local-only behavior clear in docs.
- Make network calls visible in code paths.
- Keep provider interfaces understandable.
- Avoid hidden telemetry.
- Make telemetry opt-in if added.
- Keep usage analytics and crash reports independently controllable.
