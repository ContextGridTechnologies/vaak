# Local managed dictation implementation plan

Run the desktop app natively on Windows so it can use the microphone, global
hotkey, OS credential store, and focused text field. The desktop sends HTTP
audio to FastAPI on loopback. FastAPI uses local PostgreSQL for accounts and
credits, hosted Supabase for Google sign-in, and AssemblyAI for speech.

| Component | Local address or role |
| --- | --- |
| Tauri and Vite | Native window with Vite on port 1420 |
| FastAPI | `http://127.0.0.1:18080` |
| PostgreSQL 16 | Docker on `127.0.0.1:5432` |
| Hosted Supabase | Google sign-in and return to the local API |
| AssemblyAI | Backend-only transcription |

1. Check that Git ignores the backend `.env` and desktop `.env.local`. Keep
   credentials in the backend env file. Pass only the public API origin to
   the desktop process as `VITE_CLOUD_BASE_URL`.
2. Start PostgreSQL with `docker compose up -d postgres` from `apps/backend`
   if a local instance is needed. Apply `uv run --frozen alembic upgrade head`.
   Run FastAPI with `uv run --frozen uvicorn vaak_backend.main:app --host 127.0.0.1 --port 18080 --no-access-log --no-proxy-headers`.
   Set `PUBLIC_BASE_URL` to the same origin and check `/health/ready` and
   `/v1/capabilities`. Google sign-in can be tested with managed speech disabled.
3. From the repo root, set `$env:VITE_CLOUD_BASE_URL='http://127.0.0.1:18080'`
   and run `npm run tauri:dev`. In Managed Vaak, sign in through Google
   and verify the account appears in the native window. Close any installed
   Vaak instance before testing the shared global hotkey.
4. Allowlist that local account and grant test credit using the documented
   pilot flow. Focus a scratch text field, dictate a short phrase and confirm
   one final insertion, a single debit, and zero reserved credit. Compare the
   recording-stop and insertion-complete timestamps in the local history.
5. After the local flow passes, build and smoke-test the backend Dockerfile
   against local PostgreSQL. Run migrations as a separate command and pass
   env values at runtime. Check readiness and the container's runtime user.
   Production alignment follows in a separate deployment step.

[Backend setup and pilot commands](../../../apps/backend/README.md)
