"""Audio handling for transcription without a Cloud Storage bucket.

Synchronous Recognize takes at most 1 minute (and 10 MB) per request, so a recording is converted to 16 kHz mono
16-bit WAV with ffmpeg and cut into pieces of at most MAX_PIECE_S seconds, each cut made at the quietest moment
near the end of a piece so words are not split. 55 s of this WAV is about 1.8 MB."""
import array
import io
import shutil
import subprocess
import sys
import wave
from pathlib import Path

SAMPLE_RATE = 16000
MAX_PIECE_S = 55
MIN_PIECE_S = 40  # look for the quietest moment between 40 s and 55 s into a piece
_WINDOW_S = 0.1


class AudioError(Exception):
    """The audio cannot be read (not retryable: the agent should record again)."""


def ffmpeg_path() -> str | None:
    return shutil.which("ffmpeg")


def to_wav(src: Path, timeout_s: int = 180) -> bytes:
    """Any audio ffmpeg reads (M4A/AAC from the phone, WAV, ...) -> 16 kHz mono 16-bit WAV bytes."""
    exe = ffmpeg_path()
    if not exe:
        raise FileNotFoundError("ffmpeg is not installed")
    flags = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}
    try:
        p = subprocess.run(
            [exe, "-nostdin", "-hide_banner", "-loglevel", "error", "-i", str(src),
             "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-sample_fmt", "s16", "-f", "wav", "pipe:1"],
            capture_output=True, timeout=timeout_s, check=False, **flags)
    except subprocess.TimeoutExpired as e:
        raise AudioError("audio conversion timed out") from e
    if p.returncode != 0 or len(p.stdout) <= 44:
        raise AudioError("audio could not be decoded")
    return p.stdout


def _pcm(wav_bytes: bytes) -> tuple[array.array, int]:
    try:
        with wave.open(io.BytesIO(wav_bytes)) as w:
            if w.getsampwidth() != 2 or w.getnchannels() != 1:
                raise AudioError("expected 16-bit mono WAV")
            rate = w.getframerate()
            samples = array.array("h")
            samples.frombytes(w.readframes(w.getnframes()))
    except (wave.Error, EOFError) as e:
        raise AudioError("audio could not be read") from e
    if sys.byteorder == "big":
        samples.byteswap()
    return samples, rate


def duration_ms(wav_bytes: bytes) -> int:
    samples, rate = _pcm(wav_bytes)
    return round(len(samples) * 1000 / rate)


def _wav(samples: array.array, rate: int) -> bytes:
    buf = io.BytesIO()
    data = samples if sys.byteorder == "little" else array.array("h", samples)
    if sys.byteorder == "big":
        data.byteswap()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(data.tobytes())
    return buf.getvalue()


def _quietest(samples: array.array, start: int, end: int, win: int) -> int:
    """Start of the quietest window in [start, end) (energy = mean absolute amplitude, every 4th sample)."""
    best, best_at = None, end
    for at in range(start, max(start, end - win), win):
        chunk = samples[at:at + win:4]
        e = sum(abs(x) for x in chunk) / max(1, len(chunk))
        if best is None or e < best:
            best, best_at = e, at + win // 2
    return best_at


def split_wav(wav_bytes: bytes, max_s: int = MAX_PIECE_S, min_s: int = MIN_PIECE_S) -> list[bytes]:
    """Pieces of at most `max_s` seconds, each a WAV of its own, cut at quiet moments."""
    samples, rate = _pcm(wav_bytes)
    total, cap, low, win = len(samples), max_s * rate, min_s * rate, max(1, int(_WINDOW_S * rate))
    pieces, at = [], 0
    while total - at > cap:
        cut = _quietest(samples, at + low, at + cap, win)
        cut = min(max(cut, at + low), at + cap)
        pieces.append(_wav(samples[at:cut], rate))
        at = cut
    if total - at > 0:
        pieces.append(_wav(samples[at:], rate))
    return pieces


def sniff_container(head: bytes) -> str | None:
    """The kind of audio file from its first bytes: 'mp4' (M4A/MP4 AAC), 'adts' (raw AAC) or None."""
    if len(head) >= 12 and head[4:8] == b"ftyp":
        return "mp4"
    if len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xF6) == 0xF0:
        return "adts"
    return None
