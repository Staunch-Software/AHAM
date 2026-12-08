"""Region check for voice recordings: the switch that turns live processing on.

    python -m app.recordings_check            # synthetic audio from Google Text-to-Speech (made-up script)
    python -m app.recordings_check --samples DIR   # your own synthetic recordings: DIR/ta-IN.m4a, DIR/en-IN.wav, ...
    python -m app.recordings_check --dry-run  # check only, never switch on

Steps, for SPEECH_LOCATION and GEMINI_LOCATION exactly as configured (never another region):
1. Configuration: project and both locations set, both in PROCESSING_ALLOWED_LOCATIONS, key file present, ffmpeg.
2. Locations API: SPEECH_MODEL (chirp_3) is offered for each of the six locales in SPEECH_LOCATION.
3. For each locale, the synthetic audio goes through Recognize (no Cloud Storage bucket) and Gemini, and the
   made-up name and number must come back.
Only when every locale passes is a row written to speech_checks, which switches live processing on. Output is
pass/fail only: no key, credential or transcript is printed.
"""
import argparse
import asyncio
import sys
from pathlib import Path

from app.core.config import get_settings
from app.services.recordings.forms import CURRENT_FORM_VERSION, LANGUAGES
from app.services.recordings.pipeline import config_problem, google_providers, process_audio
from app.services.recordings.speech import ProviderError

NAME, NUMBER = "Ravi Kumar", "9876543210"  # made up: never a real customer
SCRIPTS = {
    "en-IN": "My name is Ravi Kumar. My WhatsApp number is 98765 43210. I want a home loan to build a house on my plot.",
    "hi-IN": "मेरा नाम रवि कुमार है। मेरा व्हाट्सऐप नंबर 98765 43210 है। मुझे अपने प्लॉट पर घर बनाने के लिए होम लोन चाहिए।",
    "ta-IN": "என் பெயர் ரவி குமார். என் வாட்ஸ்அப் எண் 98765 43210. என் மனையில் வீடு கட்ட வீட்டுக் கடன் வேண்டும்.",
    "te-IN": "నా పేరు రవి కుమార్. నా వాట్సాప్ నంబర్ 98765 43210. నా ప్లాట్‌లో ఇల్లు కట్టడానికి హోమ్ లోన్ కావాలి.",
    "kn-IN": "ನನ್ನ ಹೆಸರು ರವಿ ಕುಮಾರ್. ನನ್ನ ವಾಟ್ಸಾಪ್ ನಂಬರ್ 98765 43210. ನನ್ನ ಸೈಟ್‌ನಲ್ಲಿ ಮನೆ ಕಟ್ಟಲು ಹೋಮ್ ಲೋನ್ ಬೇಕು.",
    "ml-IN": "എന്റെ പേര് രവി കുമാർ. എന്റെ വാട്സ്ആപ്പ് നമ്പർ 98765 43210. എന്റെ പ്ലോട്ടിൽ വീട് പണിയാൻ ഹോം ലോൺ വേണം.",
}
MIXED = ("ta-IN", "Sir, என் name ரவி குமார், my number 98765 43210, home loan வேணும்.")  # Tamil-English mix


def tts(text: str, locale: str) -> bytes:
    from google.cloud import texttospeech

    client = texttospeech.TextToSpeechClient()
    resp = client.synthesize_speech(
        input=texttospeech.SynthesisInput(text=text),
        voice=texttospeech.VoiceSelectionParams(language_code=locale),
        audio_config=texttospeech.AudioConfig(audio_encoding=texttospeech.AudioEncoding.LINEAR16, sample_rate_hertz=16000))
    return resp.audio_content


def sample(locale: str, text: str, samples: Path | None) -> tuple[bytes, str]:
    if samples:
        found = sorted(samples.glob(f"{locale}.*"))
        if not found:
            raise FileNotFoundError(f"no sample file {locale}.* in {samples}")
        return found[0].read_bytes(), found[0].suffix
    return tts(text, locale), ".wav"


def check_locale(label: str, locale: str, text: str, providers, samples: Path | None) -> bool:
    try:
        data, suffix = sample(locale, text, samples)
        result = process_audio(data, suffix, locale, CURRENT_FORM_VERSION, providers)
    except ProviderError as e:
        print(f"  {label:<14} FAIL  {e.code}")
        return False
    except Exception as e:  # noqa: BLE001
        print(f"  {label:<14} FAIL  {type(e).__name__}")
        return False
    got = {s["field_id"]: s["value"] for s in result.suggestions}
    number_ok = got.get("phone") == NUMBER
    name_ok = bool(got.get("person_name")) and "ravi" in got["person_name"].casefold()
    words = len(result.transcript.split())
    ok = words > 0 and number_ok
    print(f"  {label:<14} {'PASS' if ok else 'FAIL'}  transcript {words} words · number {'found' if number_ok else 'NOT found'}"
          f" · name {'found' if name_ok else 'not found (check the transliteration)'}"
          f" · purpose {'found' if got.get('purpose') else 'not found'}"
          f" · discussion {len((got.get('description') or '').split())} words")
    return ok


async def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--samples", type=Path, help="folder of your own synthetic recordings named <locale>.<ext>")
    ap.add_argument("--dry-run", action="store_true", help="check only, never switch live processing on")
    a = ap.parse_args()
    cfg = get_settings()
    print(f"Speech: {cfg.speech_model or '-'} in {cfg.speech_location or '(not set)'} · "
          f"Gemini: {cfg.gemini_model or '-'} in {cfg.gemini_location or '(not set)'} · "
          f"allowed: {cfg.processing_allowed_locations or '(none)'}")
    if problem := config_problem(cfg):
        print(f"Configuration: FAIL ({problem}). Live processing stays OFF.")
        return 1
    print("Configuration: OK")
    providers = google_providers(cfg)
    try:
        offered = providers.transcriber.supported_locales(list(LANGUAGES))
    except ProviderError as e:
        print(f"Locations API: FAIL ({e.code}). Live processing stays OFF.")
        return 1
    missing = [lc for lc, ok in offered.items() if not ok]
    print("Locations API: " + ("OK, all six locales offered" if not missing else f"FAIL, not offered: {', '.join(missing)}"))
    if missing:
        print("Live processing stays OFF (no other region is tried).")
        return 1
    print("Recognize + Gemini on synthetic audio:")
    passed = [lc for lc in LANGUAGES if check_locale(lc, lc, SCRIPTS[lc], providers, a.samples)]
    if not a.samples:
        check_locale("ta-IN (mixed)", MIXED[0], MIXED[1], providers, None)  # reported, not required
    if set(passed) != set(LANGUAGES):
        print(f"{len(passed)}/6 locales passed. Live processing stays OFF.")
        return 1
    if a.dry_run:
        print("All six passed (dry run: live processing not switched on).")
        return 0
    from app.core.db import SessionLocal
    from app.models import SpeechCheck

    async with SessionLocal() as s:
        s.add(SpeechCheck(speech_location=cfg.speech_location, speech_model=cfg.speech_model,
                          gemini_location=cfg.gemini_location, gemini_model=cfg.gemini_model, locales=passed))
        await s.commit()
    print(f"All six passed. Live processing is ON for {cfg.speech_location} / {cfg.gemini_location}.")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
