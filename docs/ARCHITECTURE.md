# Vaak Architecture

## Target Shape

Vaak is a local-first desktop app with optional cloud services.

The core app pipeline is:

```text
hotkey/button
  -> capture focused field
  -> record audio
  -> transcribe audio
  -> rewrite transcript
  -> insert final text
```

The first complete product loop must run without login.

## Layers

### UI Layer

React/TypeScript owns:

- dictation controls
- provider settings
- local personalization UI
- status and error states
- onboarding and permissions UI

### Provider Layer

Provider clients own:

- transcription API calls
- rewrite/model API calls
- response normalization
- provider-specific errors

All providers should implement stable internal interfaces so users and
contributors can add more provider integrations without changing the dictation
pipeline.

### Storage Layer

Storage owns:

- non-secret local settings
- secure provider credentials
- local dictionary
- snippets
- style presets

Secrets must not be stored in plain browser localStorage.

### Native Capability Layer

Rust/Tauri owns:

- focused-field detection
- global hotkeys
- text insertion
- OS capability checks
- secure storage bridge where needed

### Optional Cloud Layer

The backend owns only optional functionality:

- auth
- sync
- managed provider usage
- usage metering
- billing
- teams

The initial managed implementation is deliberately smaller than that target:
Google login through Supabase Auth, a prepaid-credit ledger, managed dictation, and usage history.
It lives in `apps/backend/`, with one FastAPI process and one PostgreSQL schema.
Alembic migrations live beside the backend; Azure definitions live separately in
`infra/terraform/`. Sync, teams, managed rewriting and payment-provider selection
remain outside this first pilot.

Managed requests pass through Rust, keeping session tokens out of the React
renderer. The Rust client uses a compiled trusted service URL, stores its refresh
token in the OS credential store, and streams PCM audio over HTTP as the user
speaks. FastAPI relays it to AssemblyAI and returns the final transcript after
the desktop saves the request ID and closes the upload. The API reserves credits
transactionally, calls the provider outside the transaction, and settles the
measured duration or releases the hold. The saved request ID recovers a lost
response from the existing request.

## Provider Interfaces

Detailed provider planning lives in `docs/PROVIDER_STRATEGY.md`.
Model-call retry and provider-specific retry behavior live in
`docs/MODEL_CALLING_RETRY_BASE.md` and `docs/PROVIDER_SPECIFIC_RETRY.md`.

Initial conceptual interfaces:

```ts
type SpeechToTextProvider = {
  id: string;
  transcribe(input: TranscriptionInput): Promise<TranscriptResult>;
};

type TextRewriteProvider = {
  id: string;
  rewrite(input: RewriteInput): Promise<RewriteResult>;
};
```

Provider outputs must be normalized before the rest of the app sees them.

## Error Strategy

Errors should identify which stage failed:

- microphone permission
- audio recording
- focused-field capture
- transcription provider
- rewrite provider
- text insertion
- secure storage
- optional backend

The app should keep the raw transcript visible after rewrite or insertion
failure so users do not lose dictated content.

## Privacy Strategy

Default local mode:

- no account required
- no Vaak backend calls
- BYO keys stay local
- audio is sent only to the selected provider
- original captured audio is retained locally for dictation history/export
- processed audio artifacts are development-only and are not exposed in production activity history

Managed cloud mode:

- requires login
- uses Vaak-owned provider credentials
- meters usage
- must clearly disclose server processing
- uses a short server-side transcript cache to recover a lost response
- keeps billing metadata separate from transcript text

## Backend Boundary

Backend is not part of Milestone 1. Do not add backend dependency to the local
dictation path.

The backend separates `api/routers` and `api/schemas` from concrete `service/`
operations, `domain/models` and `infra/` resources. Routes delegate business
logic; services own short database transactions and never keep them open across
provider HTTP. Ruff lint and format checks run in backend CI.

See [backend setup](../apps/backend/README.md) for the source layout, configuration
and local checks.
Managed mode is an optional pilot and purchases remain disabled until a gateway
and its checkout/refund flow have been verified. Local provider errors must not
cause automatic switching to managed mode or unexpected credit spending.

## Agent Tool Platform

The voice-agent tool boundary and production connector manager are defined in
[Voice Agent Architecture](VOICE_AGENT_ARCHITECTURE.md) and
[MCP Platform Architecture](MCP_PLATFORM_ARCHITECTURE.md). MCP installation,
authorization, runtime, and agent binding belong to the Rust/Tauri core and
remain optional to the dictation path.
