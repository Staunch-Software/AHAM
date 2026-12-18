from functools import lru_cache

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=("../.env", ".env"), extra="ignore")

    app_env: str = "development"
    database_url: str = "postgresql+asyncpg://fieldsync:fieldsync_dev@localhost:5433/fieldsync"
    # ES256 private key that signs access tokens (app/security/jwt_keys.py): base64 of the PEM, one line. Required
    # outside development; without it, development signs with a temporary key made at start-up.
    jwt_private_key: str = ""
    access_token_minutes: int = 15
    refresh_token_days: int = 30
    storage_backend: str = "local"
    storage_root: str = "./data/storage"
    s3_bucket_name: str = ""
    s3_region: str = "ap-south-1"
    aws_access_key_id: str = ""
    aws_secret_access_key: str = ""
    s3_endpoint_url: str | None = None
    s3_use_ssl: bool = True
    file_url_secret: str = "dev-only-file-secret"
    file_url_ttl_seconds: int = 300
    tesseract_cmd: str = "tesseract"
    ocr_languages: str = "eng+hin+tel+kan"
    # OCR engine for attached documents. tesseract = local, free, lower accuracy on scans/handwriting.
    # google_documentai = Google Cloud Document AI; needs the GOOGLE_* values below plus a service-account key
    # (GOOGLE_APPLICATION_CREDENTIALS, read directly by the Google client library, not by this app).
    ocr_engine: str = "tesseract"
    google_cloud_project_id: str = ""
    google_documentai_location: str = "us"
    google_documentai_processor_id: str = ""  # general "Document OCR" processor
    google_documentai_id_processor_id: str = ""  # optional: pretrained "Identity Document OCR", used for kyc docs
    # Summarize each document's extracted text with Gemini on Vertex AI (reuses the GOOGLE_CLOUD_PROJECT_ID
    # and service-account credentials above, so no separate API key).
    summarize_documents: bool = False
    vertex_ai_location: str = "us-central1"
    document_gemini_model: str = "gemini-2.5-flash"
    max_upload_bytes: int = 15 * 1024 * 1024
    cors_origins: str = "http://localhost:5173"
    # Place names for coordinates. nominatim = free OpenStreetMap lookup (light use only: usage policy applies,
    # set a real contact in GEOCODER_USER_AGENT); google = Google Geocoding API (needs GOOGLE_MAPS_API_KEY); none = off.
    geocoder: str = "nominatim"
    geocoder_user_agent: str = "FieldSync/0.1 (set GEOCODER_USER_AGENT with a contact email)"
    google_maps_api_key: str = ""
    # Km from the SO's branch office to the meeting point (workers/distance.py). google = driving distance from the
    # Routes API (computeRoutes, billed as Compute Routes Essentials; needs GOOGLE_MAPS_API_KEY with the Routes API
    # enabled), with the straight line when Google finds no route; straight = the straight line only (free); none = off.
    distance_provider: str = "straight"
    # Voice recordings: Google Speech-to-Text V2 (chirp_3) and Gemini on Vertex AI, with one service account
    # (GOOGLE_APPLICATION_CREDENTIALS, read by the Google libraries themselves). Live processing stays off until the
    # project and both locations are set, both locations are in PROCESSING_ALLOWED_LOCATIONS (the lender-approved
    # regions) and `python -m app.recordings_check` has passed for that location. There is never a fallback region.
    google_cloud_project: str = ""
    speech_location: str = ""
    speech_model: str = "chirp_3"
    gemini_location: str = ""
    gemini_model: str = "gemini-3.5-flash"
    processing_allowed_locations: str = ""  # comma list, e.g. "asia-south1"
    # Which providers read voice notes: "google" (above) or "sarvam" (Saaras speech to text + sarvam-105b, key in
    # SARVAM_API_KEY). Sarvam has no region choice and no region check: use it to try it out (docs/voice-autofill.md).
    voice_provider: str = "google"
    sarvam_api_key: str = ""
    sarvam_stt_model: str = "saaras:v3"
    # "translate": Saaras writes the recording in English, and the field values are picked from that (sarvam-105b
    # understood Tamil text poorly: the agent's name for the customer's, 20 lakh for 25); "transcribe": original script
    sarvam_speech_mode: str = "translate"
    sarvam_llm_model: str = "sarvam-105b"
    max_recording_bytes: int = 15 * 1024 * 1024  # must fit through the proxy (Caddy request_body 16MB); 10 min of audio is ~5 MB
    recording_max_seconds: int = 600


    @model_validator(mode="after")
    def _production_secrets(self):
        """Refuse to run a non-development environment with default/short secrets."""
        if self.app_env != "development":
            weak = [n for n in ("file_url_secret",)
                    if len(getattr(self, n)) < 32 or getattr(self, n).startswith("dev-only")
                    or getattr(self, n).startswith("change-me")]
            if weak:
                raise ValueError(f"APP_ENV={self.app_env}: set strong (>=32 char) values for {', '.join(weak)}")
            if not self.jwt_private_key.strip():
                raise ValueError(f"APP_ENV={self.app_env}: set JWT_PRIVATE_KEY (an ES256 key; see docs/deployment.md)")
            from app.security.jwt_keys import parse_private_key  # here: that module reads these settings
            parse_private_key(self.jwt_private_key)
        if self.geocoder not in ("nominatim", "google", "none"):
            raise ValueError("GEOCODER must be nominatim, google or none")
        if self.ocr_engine not in ("tesseract", "google_documentai"):
            raise ValueError("OCR_ENGINE must be tesseract or google_documentai")
        if self.ocr_engine == "google_documentai" and not (self.google_cloud_project_id and self.google_documentai_processor_id):
            raise ValueError("OCR_ENGINE=google_documentai requires GOOGLE_CLOUD_PROJECT_ID and GOOGLE_DOCUMENTAI_PROCESSOR_ID")
        if self.summarize_documents and not self.google_cloud_project_id:
            raise ValueError("SUMMARIZE_DOCUMENTS=true requires GOOGLE_CLOUD_PROJECT_ID (Vertex AI runs in the same GCP project)")
        if self.distance_provider not in ("google", "straight", "none"):
            raise ValueError("DISTANCE_PROVIDER must be google, straight or none")
        if self.distance_provider == "google" and not self.google_maps_api_key:
            raise ValueError("DISTANCE_PROVIDER=google requires GOOGLE_MAPS_API_KEY (with the Routes API enabled)")
        if self.geocoder == "google" and not self.google_maps_api_key:
            raise ValueError("GEOCODER=google requires GOOGLE_MAPS_API_KEY")
        if self.geocoder == "nominatim" and self.app_env != "development" and (
            "@" not in self.geocoder_user_agent or "set GEOCODER_USER_AGENT" in self.geocoder_user_agent
        ):
            # OpenStreetMap's usage policy requires an identifying contact in the User-Agent.
            raise ValueError("GEOCODER=nominatim needs GEOCODER_USER_AGENT with a contact email, e.g. 'FieldSync/1.0 (ops@acme.com)'")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
