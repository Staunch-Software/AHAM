"""Google Speech-to-Text V2 (chirp_3), called from the server with the service account (Application Default
Credentials). Only the configured regional endpoint is ever used: there is no fallback region."""
from typing import Protocol


class ProviderError(Exception):
    """A Google call failed. `kind`: retry (try again later) | action (the audio or language was refused: the agent
    should record again) | config (project, region, model or permissions: live processing is not available)."""

    def __init__(self, kind: str, code: str):
        super().__init__(code)
        self.kind, self.code = kind, code


def map_google_error(e: Exception, prefix: str) -> ProviderError:
    """Sorts a google-api-core / google-genai error into retry, action or config by its HTTP-like status."""
    code = getattr(e, "code", None)
    status = code() if callable(code) else code
    status = getattr(status, "value", status)  # grpc StatusCode -> (int, name)
    if isinstance(status, tuple):
        status = status[0]
    name = type(e).__name__
    grpc = {4: 504, 8: 429, 14: 503, 13: 500, 3: 400, 7: 403, 16: 401, 5: 404, 9: 400}
    http = grpc.get(status, status) if isinstance(status, int) and status < 100 else status
    if http in (408, 429, 500, 502, 503, 504) or name in ("RetryError", "DeadlineExceeded", "ServiceUnavailable",
                                                         "TooManyRequests", "ResourceExhausted", "InternalServerError"):
        return ProviderError("retry", f"{prefix}_unavailable")
    if http in (401, 403, 404) or name in ("PermissionDenied", "Unauthenticated", "NotFound", "DefaultCredentialsError"):
        return ProviderError("config", f"{prefix}_config")
    if http == 400 or name in ("InvalidArgument", "FailedPrecondition"):
        return ProviderError("action", f"{prefix}_rejected")
    return ProviderError("retry", f"{prefix}_error")  # unknown: network trouble is the usual cause


def map_sarvam_error(e: Exception, prefix: str) -> ProviderError:
    """Sorts a Sarvam SDK error into retry, action or config by its HTTP status."""
    status = getattr(e, "status_code", None)
    if status in (401, 402, 403, 404):
        return ProviderError("config", f"{prefix}_config")
    if status in (400, 413, 422):
        return ProviderError("action", f"{prefix}_rejected")
    return ProviderError("retry", f"{prefix}_unavailable" if status in (408, 429) or (status or 0) >= 500 else f"{prefix}_error")


class Transcriber(Protocol):
    location: str
    model: str

    def transcribe(self, pieces: list[bytes], language: str) -> str: ...


class GoogleTranscriber:
    def __init__(self, project: str, location: str, model: str):
        self.project, self.location, self.model = project, location, model
        self._client = None

    def _speech(self):
        if self._client is None:
            from google.api_core.client_options import ClientOptions
            from google.cloud.speech_v2 import SpeechClient

            self._client = SpeechClient(client_options=ClientOptions(api_endpoint=f"{self.location}-speech.googleapis.com"))
        return self._client

    def transcribe(self, pieces: list[bytes], language: str) -> str:
        from google.cloud.speech_v2.types import cloud_speech

        config = cloud_speech.RecognitionConfig(
            auto_decoding_config=cloud_speech.AutoDetectDecodingConfig(), language_codes=[language], model=self.model)
        recognizer = f"projects/{self.project}/locations/{self.location}/recognizers/_"
        parts = []
        for piece in pieces:
            try:
                resp = self._speech().recognize(
                    request=cloud_speech.RecognizeRequest(recognizer=recognizer, config=config, content=piece), timeout=120)
            except Exception as e:  # noqa: BLE001 - every Google error is sorted, never re-raised raw
                raise map_google_error(e, "speech") from None
            parts.extend(r.alternatives[0].transcript.strip() for r in resp.results if r.alternatives)
        return " ".join(p for p in parts if p)

    def supported_locales(self, locales: list[str]) -> dict[str, bool]:
        """From the Locations API: is self.model offered for each locale in self.location?"""
        from google.cloud.speech_v2.types import locations_metadata

        try:
            loc = self._speech().get_location(request={"name": f"projects/{self.project}/locations/{self.location}"})
        except Exception as e:  # noqa: BLE001
            raise map_google_error(e, "speech") from None
        meta = locations_metadata.LocationsMetadata.deserialize(loc.metadata.value)
        models = meta.languages.models  # locale -> ModelMetadata(model_features: model name -> features)
        return {lc: self.model in getattr(models.get(lc), "model_features", {}) for lc in locales}


class SarvamTranscriber:
    """Sarvam Saaras speech to text. Its synchronous endpoint takes at most 30 seconds of audio, so the pipeline cuts
    the recording into pieces of `max_piece_s`. `translate` mode writes everything in English (what the field values
    are picked from); `transcribe` keeps each language in its own script."""
    location = "sarvam"
    max_piece_s = 28
    min_piece_s = 18

    def __init__(self, api_key: str, model: str, mode: str = "translate"):
        self.model, self.api_key, self.mode = model, api_key, mode
        self._client = None

    def _sarvam(self):
        if self._client is None:
            from sarvamai import SarvamAI

            self._client = SarvamAI(api_subscription_key=self.api_key)
        return self._client

    def transcribe(self, pieces: list[bytes], language: str) -> str:
        parts = []
        for piece in pieces:
            try:
                resp = self._sarvam().speech_to_text.transcribe(
                    file=("piece.wav", piece, "audio/wav"), model=self.model, mode=self.mode, language_code=language)
            except Exception as e:  # noqa: BLE001 - every Sarvam error is sorted, never re-raised raw
                raise map_sarvam_error(e, "speech") from None
            parts.append((resp.transcript or "").strip())
        return " ".join(p for p in parts if p)
