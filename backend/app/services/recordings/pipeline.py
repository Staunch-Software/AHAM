"""One recording from audio to checked suggestions, and the switch that decides whether live processing may run.

Live processing runs only when every one of these holds; otherwise recordings wait as "unavailable":
- the Google project and both locations are set, and both locations are in PROCESSING_ALLOWED_LOCATIONS
  (the lender-approved regions; never a fallback);
- the service-account key file named by GOOGLE_APPLICATION_CREDENTIALS exists, and ffmpeg is installed;
- `python -m app.recordings_check` passed for exactly this speech location / model and Gemini location / model.
"""
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.models import SpeechCheck
from app.services.recordings import audio
from app.services.recordings.extract import Extractor, GeminiExtractor
from app.services.recordings.forms import LANGUAGES, form_fields
from app.services.recordings.speech import GoogleTranscriber, ProviderError, Transcriber
from app.services.recordings.validate import merge_answers, some_unbacked, validate_suggestions


@dataclass
class Providers:
    transcriber: Transcriber
    extractor: Extractor

    def info(self) -> dict:
        return {"speech_location": self.transcriber.location, "speech_model": self.transcriber.model,
                "gemini_location": self.extractor.location, "gemini_model": self.extractor.model}


@dataclass
class Result:
    transcript: str
    suggestions: list[dict]


def allowed_locations(cfg: Settings) -> set[str]:
    return {x.strip() for x in cfg.processing_allowed_locations.split(",") if x.strip()}


def config_problem(cfg: Settings) -> str | None:
    """Why live processing cannot run with this configuration (a short code), or None."""
    if not (cfg.google_cloud_project and cfg.speech_location and cfg.gemini_location):
        return "not_configured"
    allowed = allowed_locations(cfg)
    if cfg.speech_location not in allowed or cfg.gemini_location not in allowed:
        return "region_not_allowed"
    key = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "")
    if not key or not Path(key).is_file():
        return "no_credentials"
    if not audio.ffmpeg_path():
        return "no_ffmpeg"
    return None


async def verified(s: AsyncSession, cfg: Settings) -> bool:
    row = (await s.execute(select(SpeechCheck).where(
        SpeechCheck.speech_location == cfg.speech_location, SpeechCheck.speech_model == cfg.speech_model,
        SpeechCheck.gemini_location == cfg.gemini_location, SpeechCheck.gemini_model == cfg.gemini_model,
    ).order_by(SpeechCheck.checked_at.desc()).limit(1))).scalar_one_or_none()
    return bool(row) and set(LANGUAGES) <= set(row.locales)


def google_providers(cfg: Settings) -> Providers:
    return Providers(GoogleTranscriber(cfg.google_cloud_project, cfg.speech_location, cfg.speech_model),
                     GeminiExtractor(cfg.google_cloud_project, cfg.gemini_location, cfg.gemini_model))


_providers: Providers | None = None


async def live_providers(s: AsyncSession) -> tuple[Providers | None, str | None]:
    """The Google providers when live processing may run, else (None, reason)."""
    global _providers
    cfg = get_settings()
    if problem := config_problem(cfg):
        return None, problem
    if not await verified(s, cfg):
        return None, "region_not_verified"
    if _providers is None:
        _providers = google_providers(cfg)
    return _providers, None


def process_audio(data: bytes, suffix: str, language: str, form_version: str, providers: Providers) -> Result:
    """Blocking (run it in a thread): convert, cut, transcribe each piece, ask Gemini, check its answer."""
    with tempfile.TemporaryDirectory(prefix="rec-") as tmp:  # temporary pieces never outlive the job
        src = Path(tmp) / f"audio{suffix}"
        src.write_bytes(data)
        try:
            wav = audio.to_wav(src)
        except FileNotFoundError:
            raise ProviderError("config", "no_ffmpeg") from None
        except audio.AudioError:
            raise ProviderError("action", "audio_unreadable") from None
        pieces = audio.split_wav(wav)
    transcript = providers.transcriber.transcribe(pieces, language).strip()
    if not transcript:
        raise ProviderError("action", "no_speech")
    fields = form_fields(form_version)
    suggestions = validate_suggestions(providers.extractor.extract(transcript, fields, language), transcript, form_version)
    if some_unbacked(suggestions):  # one more answer, checked the same way (never more than two Gemini calls)
        again = validate_suggestions(providers.extractor.extract(transcript, fields, language), transcript, form_version)
        suggestions = merge_answers(suggestions, again)
    return Result(transcript, suggestions)
