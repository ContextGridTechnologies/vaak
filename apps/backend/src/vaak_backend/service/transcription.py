"""Owner-scoped usage and single-dispatch transcription orchestration.

Reservations commit before vendor HTTP. An uncertain provider outcome releases
customer credit without retrying a potentially billable POST.
"""

import asyncio
import hashlib
import json
import logging
import time
import uuid
from datetime import timedelta
from decimal import ROUND_CEILING, Decimal

import httpx
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from starlette.requests import ClientDisconnect

from vaak_backend.domain.audio import validate_audio
from vaak_backend.domain.clock import now
from vaak_backend.domain.errors import DomainError
from vaak_backend.domain.models import requests, users, wallets
from vaak_backend.domain.policy import MODEL
from vaak_backend.infra.database import Database

from .wallet import WalletService

LIVE_MAX_MS = 60_000
LIVE_UPLOAD_IDLE_SECONDS = 8
PCM_BYTES_PER_MS = 32
logger = logging.getLogger("uvicorn.error")


class TranscriptionService:
    """Own request admission, provider dispatch, result reuse and settlement."""

    def __init__(
        self, database: Database, wallet: WalletService, http: httpx.AsyncClient | None = None
    ):
        self.engine = database.engine
        self.settings = database.settings
        self.wallet = wallet
        self.http = http

    def check_enabled(self, user_id: uuid.UUID):
        """Reject non-pilot accounts before the API consumes any upload bytes."""
        if not self.settings.managed_for(user_id):
            raise DomainError(
                503, "managed_unavailable", "Managed transcription is not enabled for this account"
            )

    async def reserve(
        self, user_id, key, fingerprint, duration_ms, planned_charge_ms=None, *, live=False
    ):
        """Admit one paid dispatch atomically, or reuse the owner's existing key."""
        async with self.engine.begin() as conn:
            charge_ms = (
                planned_charge_ms
                if planned_charge_ms is not None
                else ((duration_ms + 999) // 1000) * 1000
            )
            # vaak: one global lock is sufficient for the bounded pilot. Replace
            # with a dedicated capacity/budget counter if throughput grows.
            await conn.execute(sa.text("SELECT pg_advisory_xact_lock(724203111)"))
            existing = (
                (
                    await conn.execute(
                        sa.select(requests).where(
                            requests.c.user_id == user_id, requests.c.idempotency_key == key
                        )
                    )
                )
                .mappings()
                .first()
            )
            if existing:
                if existing["fingerprint"] != fingerprint:
                    raise DomainError(
                        409,
                        "idempotency_conflict",
                        "This key belongs to different audio or options",
                    )
                return {**existing, "new": False}
            account = await self.wallet.lock_account(conn, user_id)
            billing_hold = await conn.scalar(
                sa.select(users.c.billing_hold).where(users.c.id == user_id)
            )
            if billing_hold:
                raise DomainError(503, "billing_hold", "Account credit needs operator review")
            if live:
                available_ms = account["balance_ms"] - account["reserved_ms"]
                charge_ms = min(LIVE_MAX_MS, (available_ms // 1000) * 1000)
                if charge_ms < 1000:
                    raise DomainError(
                        402, "insufficient_credits", "Not enough available transcription credit"
                    )
                # The schema requires a positive duration. During capture this is
                # the reserved upper bound, replaced on successful settlement.
                duration_ms = charge_ms
            if account["balance_ms"] - account["reserved_ms"] < charge_ms:
                raise DomainError(
                    402, "insufficient_credits", "Not enough available transcription credit"
                )
            active = (
                (
                    await conn.execute(
                        sa.select(requests.c.user_id).where(requests.c.status == "processing")
                    )
                )
                .scalars()
                .all()
            )
            if user_id in active or len(active) >= self.settings.managed_concurrency_limit:
                raise DomainError(
                    429, "concurrency_limit", "Managed transcription is busy", True, 5
                )
            recent = await conn.scalar(
                sa.select(sa.func.count())
                .select_from(requests)
                .where(
                    requests.c.user_id == user_id,
                    requests.c.created_at > now() - timedelta(minutes=1),
                )
            )
            if recent >= 10:
                raise DomainError(429, "rate_limit", "Too many transcription starts", True, 60)
            # Groq's ten-second minimum applies to provider cost, not user credit.
            rate = Decimal("0.30") if live else Decimal("0.04")
            estimate = (Decimal(max(duration_ms, 10000)) * rate / Decimal(3_600_000)).quantize(
                Decimal("0.0000000001"), rounding=ROUND_CEILING
            )
            day = now().replace(hour=0, minute=0, second=0, microsecond=0)
            spent = await conn.scalar(
                sa.select(
                    sa.func.coalesce(
                        sa.func.sum(
                            sa.func.greatest(
                                requests.c.estimated_cost_usd,
                                sa.func.coalesce(requests.c.actual_cost_usd, 0),
                            )
                        ),
                        0,
                    )
                ).where(requests.c.created_at >= day)
            )
            if (
                self.settings.daily_provider_budget_usd is None
                or spent + estimate > self.settings.daily_provider_budget_usd
            ):
                raise DomainError(
                    503,
                    "provider_budget",
                    "Managed transcription is temporarily unavailable",
                    True,
                    300,
                )
            request_id = uuid.uuid4()
            record = (
                (
                    await conn.execute(
                        insert(requests)
                        .values(
                            id=request_id,
                            user_id=user_id,
                            idempotency_key=key,
                            fingerprint=fingerprint,
                            status="processing",
                            duration_ms=duration_ms,
                            planned_charge_ms=charge_ms,
                            estimated_cost_usd=estimate,
                            deadline_at=now() + timedelta(seconds=90),
                        )
                        .returning(requests)
                    )
                )
                .mappings()
                .one()
            )
            await self.wallet.apply_entry(
                conn, user_id, f"reserve:{request_id}", 0, charge_ms, "transcription reservation"
            )
            # Commit this dispatch marker before returning to HTTP. A crashed process
            # must leave an expiring hold, never a job another worker redispatches.
            return {**record, "new": True}

    async def finish(self, request_id, result, error_code, *, measured_ms=None):
        """Conditionally settle once, or release once; a late result cannot debit."""
        async with self.engine.begin() as conn:
            record = (
                (
                    await conn.execute(
                        sa.select(requests).where(requests.c.id == request_id).with_for_update()
                    )
                )
                .mappings()
                .one()
            )
            if record["status"] != "processing":
                return dict(record)
            await self.wallet.lock_account(conn, record["user_id"])
            success = result is not None and now() <= record["deadline_at"] + timedelta(seconds=30)
            if measured_ms is not None and not 0 < measured_ms <= record["planned_charge_ms"]:
                raise ValueError("Measured duration is outside the reservation")
            charged = record["planned_charge_ms"] if success else 0
            if success and measured_ms is not None:
                charged = ((measured_ms + 999) // 1000) * 1000
            await self.wallet.apply_entry(
                conn,
                record["user_id"],
                f"finish:{request_id}",
                -charged,
                -record["planned_charge_ms"],
                "transcription settlement" if success else "transcription release",
            )
            if success:
                balance = await conn.scalar(
                    sa.select(wallets.c.balance_ms).where(wallets.c.user_id == record["user_id"])
                )
                result = {
                    **result,
                    "requestId": str(record["idempotency_key"]),
                    "chargedMs": charged,
                    "balanceMs": balance,
                }
            values = {
                "status": "succeeded" if success else "failed",
                "charged_ms": charged,
                "result": result if success else None,
                "error_code": None if success else (error_code or "reservation_expired"),
                "finished_at": now(),
                "cache_expires_at": now() + timedelta(minutes=15) if success else None,
            }
            if measured_ms is not None:
                values["duration_ms"] = measured_ms
                if success:
                    values["estimated_cost_usd"] = (
                        Decimal(max(measured_ms, 10000)) * Decimal("0.30") / Decimal(3_600_000)
                    ).quantize(Decimal("0.0000000001"), rounding=ROUND_CEILING)
            # Quotes are estimates. No provider invoice cost is available here.
            return dict(
                (
                    await conn.execute(
                        sa.update(requests)
                        .where(requests.c.id == request_id)
                        .values(**values)
                        .returning(requests)
                    )
                )
                .mappings()
                .one()
            )

    async def usage(self, user_id: uuid.UUID, limit: int = 20, cursor: str | None = None):
        """Page through only the authenticated owner's bounded usage metadata."""
        if not 1 <= limit <= 50:
            raise DomainError(422, "invalid_cursor", "Usage limit must be between 1 and 50")
        clauses = [requests.c.user_id == user_id]
        if cursor:
            try:
                cursor_id = uuid.UUID(cursor)
            except ValueError as exc:
                raise DomainError(422, "invalid_cursor", "Usage cursor is invalid") from exc
            async with self.engine.connect() as conn:
                previous = (
                    await conn.execute(
                        sa.select(requests.c.created_at, requests.c.id).where(
                            requests.c.user_id == user_id, requests.c.id == cursor_id
                        )
                    )
                ).first()
            if previous is None:
                raise DomainError(422, "invalid_cursor", "Usage cursor is invalid")
            clauses.append(
                sa.tuple_(requests.c.created_at, requests.c.id) < (previous.created_at, previous.id)
            )
        async with self.engine.connect() as conn:
            rows = (
                (
                    await conn.execute(
                        sa.select(requests)
                        .where(*clauses)
                        .order_by(requests.c.created_at.desc(), requests.c.id.desc())
                        .limit(limit + 1)
                    )
                )
                .mappings()
                .all()
            )
        return {
            "items": [
                {
                    "requestId": str(row["idempotency_key"]),
                    "status": row["status"],
                    "durationMs": row["duration_ms"],
                    "chargedMs": row["charged_ms"],
                    "createdAt": row["created_at"].isoformat(),
                }
                for row in rows[:limit]
            ],
            "nextCursor": str(rows[limit - 1]["id"]) if len(rows) > limit else None,
        }

    @staticmethod
    def result(record):
        """Reuse cached success or report a terminal outcome without another dispatch."""
        if record["status"] == "processing":
            return {"requestId": str(record["idempotency_key"]), "status": "processing"}
        if record["status"] == "succeeded":
            if record["result"] is not None and record["cache_expires_at"] > now():
                return record["result"]
            raise DomainError(
                409,
                "result_expired",
                "Transcription text expired; this request will not be sent again",
            )
        raise DomainError(
            502,
            record["error_code"] or "provider_failed",
            "Managed transcription failed; credit was released",
        )

    async def status(self, user_id: uuid.UUID, request_id: uuid.UUID):
        """Poll an owner-scoped request using its public idempotency UUID."""
        async with self.engine.connect() as conn:
            # The owner filter is the account isolation boundary. Request UUIDs
            # alone are never authorization for audio results or usage records.
            record = (
                (
                    await conn.execute(
                        sa.select(requests).where(
                            requests.c.user_id == user_id, requests.c.idempotency_key == request_id
                        )
                    )
                )
                .mappings()
                .first()
            )
        if record is None:
            raise DomainError(404, "request_not_found", "Transcription request not found")
        return self.result(record)

    async def transcribe_live(self, user_id, key, audio, language):
        """Forward raw PCM as it arrives and settle from the measured byte count."""
        if not self.settings.assemblyai_api_key:
            raise DomainError(
                503, "live_unavailable", "Managed live transcription is not configured"
            )
        fingerprint = hashlib.sha256(f"assemblyai-live:{language}".encode()).hexdigest()
        record = await self.reserve(user_id, key, fingerprint, LIVE_MAX_MS, live=True)
        if not record["new"]:
            return self.result(record)

        limit = record["planned_charge_ms"] * PCM_BYTES_PER_MS
        size = 0
        measured_ms = None
        last_audio_at = None
        upload_finished_at = None
        upload_finished_ns = None
        boundary = uuid.uuid4().hex
        config = json.dumps(
            {
                "sample_rate": 16000,
                "channels": 1,
                "language_codes": ["en", "hi"] if language == "auto" else [language],
            }
        )

        async def multipart_body():
            nonlocal size, measured_ms, last_audio_at, upload_finished_at, upload_finished_ns
            yield (
                f'--{boundary}\r\nContent-Disposition: form-data; name="config"\r\n'
                f"Content-Type: application/json\r\n\r\n{config}\r\n"
                f'--{boundary}\r\nContent-Disposition: form-data; name="audio"; filename="audio.pcm"\r\n'
                "Content-Type: audio/pcm\r\n\r\n"
            ).encode()
            async with asyncio.timeout(70):
                source = aiter(audio)
                while True:
                    try:
                        async with asyncio.timeout(LIVE_UPLOAD_IDLE_SECONDS):
                            chunk = await anext(source)
                    except StopAsyncIteration:
                        break
                    except TimeoutError as exc:
                        raise DomainError(
                            408, "upload_stalled", "Recording upload stopped receiving audio"
                        ) from exc
                    size += len(chunk)
                    if size > limit:
                        raise DomainError(
                            413, "audio_too_long", "Recording exceeded its available time"
                        )
                    if chunk:
                        last_audio_at = now()
                        yield chunk
            if size < 80 * PCM_BYTES_PER_MS or size % 2:
                raise DomainError(
                    422, "invalid_audio", "Expected at least 80 ms of complete PCM samples"
                )
            measured_ms = (size + PCM_BYTES_PER_MS - 1) // PCM_BYTES_PER_MS
            yield f"\r\n--{boundary}--\r\n".encode()
            # HTTPX resumed the iterator after writing the multipart trailer.
            upload_finished_at = now()
            upload_finished_ns = time.monotonic_ns()

        started = now()
        dispatch_ns = time.monotonic_ns()

        def log_failure(code: str) -> None:
            logger.warning(
                "managed_live_failure request=%s code=%s elapsed_ms=%d upload_complete=%s",
                record["id"],
                code,
                (time.monotonic_ns() - dispatch_ns) // 1_000_000,
                upload_finished_ns is not None,
            )

        try:
            async with asyncio.timeout(85):
                response = await self.http.post(
                    "https://sync.assemblyai.com/v1/transcribe/live",
                    headers={
                        "Authorization": self.settings.assemblyai_api_key,
                        "X-AAI-Model": "universal-3-6-pro",
                        "Content-Type": f"multipart/form-data; boundary={boundary}",
                    },
                    content=multipart_body(),
                )
            received_ns = time.monotonic_ns()
            received_at = now()
            response.raise_for_status()
            text = response.json()["text"]
            if (
                measured_ms is None
                or last_audio_at is None
                or upload_finished_at is None
                or upload_finished_ns is None
                or not isinstance(text, str)
                or not text.strip()
            ):
                raise ValueError("Missing completed audio or transcript")
        except ClientDisconnect as exc:
            log_failure("client_disconnected")
            await self.finish(record["id"], None, "client_disconnected")
            raise DomainError(400, "client_disconnected", "Recording upload disconnected") from exc
        except asyncio.CancelledError:
            log_failure("cancelled")
            await self.finish(record["id"], None, "client_disconnected")
            raise
        except DomainError as exc:
            log_failure(exc.code)
            await self.finish(record["id"], None, exc.code)
            raise
        except (httpx.HTTPError, TimeoutError, ValueError, KeyError, TypeError) as exc:
            code = (
                "provider_timeout"
                if isinstance(exc, (TimeoutError, httpx.TimeoutException))
                else "provider_failed"
            )
            log_failure(code)
            return self.result(await self.finish(record["id"], None, code))

        wait_ms = (received_ns - upload_finished_ns) // 1_000_000
        logger.info(
            "managed_live_timing request=%s last_audio_at=%s upload_finished_at=%s "
            "response_at=%s provider_wait_ms=%d",
            record["id"],
            last_audio_at.isoformat(),
            upload_finished_at.isoformat(),
            received_at.isoformat(),
            wait_ms,
        )
        result = {
            "providerId": "vaak",
            "model": MODEL,
            "text": text.strip(),
            "durationMs": measured_ms,
            "providerRequestStartedAt": started.isoformat(),
            "providerResponseReceivedAt": received_at.isoformat(),
            "providerEvents": [
                {
                    "providerId": "vaak",
                    "providerMode": "streaming",
                    "eventType": "backend_last_audio",
                    "completedAt": last_audio_at.isoformat(),
                },
                {
                    "providerId": "vaak",
                    "providerMode": "streaming",
                    "eventType": "provider_response_wait",
                    "metadata": {"serverRequestId": str(record["id"])},
                    "startedAt": upload_finished_at.isoformat(),
                    "completedAt": received_at.isoformat(),
                    "durationMs": wait_ms,
                },
            ],
        }
        return self.result(await self.finish(record["id"], result, None, measured_ms=measured_ms))

    async def transcribe(self, user_id: uuid.UUID, key: uuid.UUID, body: bytes, language: str):
        """Reserve measured audio once, then dispatch outside the committed transaction."""
        if not self.settings.groq_api_key:
            raise DomainError(
                503, "batch_unavailable", "Managed WAV transcription is not configured"
            )
        duration, charge, canonical_audio = validate_audio(body)
        fingerprint = hashlib.sha256(
            body + b"\0" + language.encode() + b"\0" + MODEL.encode()
        ).hexdigest()
        record = await self.reserve(user_id, key, fingerprint, duration, charge)
        if not record["new"]:
            return self.result(record)
        # The reservation transaction has committed. Do not add automatic POST
        # retries here: a lost response may already represent billable provider work.
        started = now()
        try:
            form = {"model": "whisper-large-v3-turbo", "response_format": "json"}
            if language != "auto":
                form["language"] = language
            response = await self.http.post(
                "https://api.groq.com/openai/v1/audio/transcriptions",
                headers={"Authorization": "Bearer " + self.settings.groq_api_key},
                data=form,
                files={"file": ("audio.wav", canonical_audio, "audio/wav")},
            )
            received = now()
            response.raise_for_status()
            text = response.json()["text"]
            if not isinstance(text, str) or not text.strip():
                raise ValueError("Empty transcript")
            result = {
                "providerId": "vaak",
                "model": MODEL,
                "text": text.strip(),
                "durationMs": duration,
                "providerRequestStartedAt": started.isoformat(),
                "providerResponseReceivedAt": received.isoformat(),
                "providerEvents": [],
            }
            record = await self.finish(record["id"], result, None)
        except asyncio.CancelledError:
            await self.finish(record["id"], None, "client_disconnected")
            raise
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            # Timeouts are uncertain vendor outcomes. Release customer credit,
            # retain estimated provider cost, and leave the key terminal forever.
            record = await self.finish(
                record["id"],
                None,
                "provider_timeout"
                if isinstance(exc, httpx.TimeoutException)
                else "provider_failed",
            )
        return self.result(record)
