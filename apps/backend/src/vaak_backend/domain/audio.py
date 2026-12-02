"""Measure and canonicalize PCM audio before reserving paid transcription credit."""

import io
import wave

from .errors import DomainError


def validate_audio(body: bytes):
    """Return actual PCM duration and rounded customer charge, or reject input."""
    try:
        with wave.open(io.BytesIO(body), "rb") as audio:
            if (
                audio.getnchannels(),
                audio.getsampwidth(),
                audio.getframerate(),
                audio.getcomptype(),
            ) != (1, 2, 16000, "NONE"):
                raise ValueError("Expected mono PCM16 16 kHz WAV")
            frames = audio.getnframes()
            if not 0 < frames <= 16000 * 300:
                raise ValueError("Audio must be greater than zero and at most five minutes")
            # A forged WAV header must not under/overcharge truncated data. Read
            # exactly the declared PCM frames, then verify the bytes actually exist.
            samples = audio.readframes(frames)
            if len(samples) != frames * 2:
                raise ValueError("Truncated WAV data")
            canonical = io.BytesIO()
            with wave.open(canonical, "wb") as validated:
                validated.setnchannels(1)
                validated.setsampwidth(2)
                validated.setframerate(16000)
                validated.writeframes(samples)
            # Forward only measured PCM. Extra RIFF chunks or trailing bytes can
            # no longer make the vendor decode audio we did not reserve credit for.
            return (
                (frames * 1000 + 15999) // 16000,
                ((frames + 15999) // 16000) * 1000,
                canonical.getvalue(),
            )
    except (wave.Error, EOFError, ValueError, OverflowError) as exc:
        raise DomainError(
            422,
            "invalid_audio",
            "Expected a complete mono PCM16 16 kHz WAV, greater than zero and at most five minutes",
        ) from exc
