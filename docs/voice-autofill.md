# Voice notes: recording, transcription and form suggestions

The Sales Officer can record **either** a customer conversation (only after the customer agrees to a notice) **or**
their own dictation after the visit. The server transcribes it with Google Speech-to-Text V2 (`chirp_3`). Gemini
(through Vertex AI) then suggests values for three fields of the meeting form. The SO accepts, edits or skips each
suggestion. Nothing is filled in by itself, and the form never waits for a recording.

**Both recording modes are off by default.** While they are off, the app looks exactly as it did before 1.5.0.

## What it does, step by step

1. **The lender turns a mode on.** In Admin → Settings → *Voice recordings (lender policy)*:
   - "Customer conversation recording (with consent)" and/or "Agent dictation after the visit";
   - the consent notice text and its version;
   - how many days the server keeps the audio (default 30).
2. **The SO opens New entry.** Each draft gets a fixed id when it starts. That id becomes the entry's
   `client_entry_id` at Submit, so a recording always belongs to the draft it was made for.
3. **Customer conversation only: consent.** The SO reads the notice and taps *Customer agreed* or *Customer declined*.
   The answer is saved either way (id, draft, purpose, notice version, device time) and sent to the server before any
   audio. If the customer declines, recording is hidden for that draft.
4. **Record.**
   - The SO picks the language: Tamil `ta-IN`, Indian English `en-IN`, Kannada `kn-IN`, Malayalam `ml-IN`, Telugu
     `te-IN` or Hindi `hi-IN`.
   - The audio is AAC/M4A, 16 kHz mono. It is saved in app-private storage, which Android backups don't include
     (`allowBackup: false`).
   - A recording is limited to 10 minutes.
   - If the app leaves the screen (a call, another app, the screen locking), the recording stops and what was recorded
     is kept. The SO can keep it or record again.
5. **Upload.** The upload is automatic and resumable. States: *Saved offline → Uploading → Transcribing → Ready to
   review*, or *Retry needed* / *Record again* / *Not available*.
6. **Server job.** The server:
   - checks the size and SHA-256;
   - converts the audio with ffmpeg and splits it into pieces of 55 seconds or less (cut at quiet moments);
   - sends each piece to synchronous `Recognize`;
   - asks Gemini for structured suggestions;
   - validates every value:
     - the quoted excerpt must really be in the transcript;
     - phone numbers must pass the app's phone rules;
     - two different numbers leave the field blank;
     - unknown fields are dropped.
7. **Review.**
   - For each field the SO sees: the value in the form, the suggestion, and the words it came from.
   - Accept, Edit or Skip. Replacing a value that is already in the form asks for confirmation first.
   - The decisions are saved with the draft, so they survive the app closing.
8. **Late results.**
   - The server never changes an entry because of a recording.
   - A result that arrives after Submit is marked *Arrived after submit – not applied*.
   - At `POST /entries`, the server only links the recording to the new entry (`recordings.entry_id`).

Form version `sankalp-entry-1` has three fields: `person_name` (contact name), `phone` (the mobile number, which is
also the WhatsApp number) and `description` (meeting description). It has no loan fields.

## No bucket, and India only

- **No Cloud Storage bucket.** Google's `BatchRecognize` reads audio only from a bucket, so the server uses
  synchronous `Recognize` with the audio sent inline. Each request is limited to 1 minute of audio, so longer
  recordings are split on the server. `BatchRecognize` can be added later if a bucket is approved.
- **No fallback region.**
  - `SPEECH_LOCATION` and `GEMINI_LOCATION` have no default, and both must be listed in
    `PROCESSING_ALLOWED_LOCATIONS`.
  - Live processing also stays **off** until `python -m app.recordings_check` has passed for exactly that location and
    those models.
  - Until then, uploads are kept and the phone shows *Not available*.
  - If Google refuses the region, the recording waits. The code never tries another region.

## Settings (`.env` / `.env.prod`)

```
GOOGLE_CLOUD_PROJECT=your-project-id
SPEECH_LOCATION=asia-south1
SPEECH_MODEL=chirp_3
GEMINI_LOCATION=asia-south1
GEMINI_MODEL=gemini-3.5-flash
PROCESSING_ALLOWED_LOCATIONS=asia-south1
# optional limits
MAX_RECORDING_BYTES=15728640
RECORDING_MAX_SECONDS=600
```

- `GOOGLE_APPLICATION_CREDENTIALS` is set by the compose files to `/run/secrets/gcp/gcp-sa.json`. The `secrets/`
  folder is mounted read-only and is git-ignored.
- Missing values switch live processing off. They never stop the server from starting.

## Google setup (you do this in the Google Cloud console)

1. Use your project with billing on. Set a budget alert (Billing → Budgets & alerts).
2. **APIs & Services → Library**, enable:
   - **Cloud Speech-to-Text API** (`speech.googleapis.com`);
   - **Vertex AI API** (`aiplatform.googleapis.com`);
   - **Cloud Text-to-Speech API** (`texttospeech.googleapis.com`). Only the check uses it, to make synthetic test
     audio.
3. **IAM & Admin → Service accounts → Create**, for example `aham-voice`, and grant it:
   - **Cloud Speech Client** (`roles/speech.client`). If the check reports a permission error at the Speech step,
     use **Cloud Speech-to-Text Editor** (`roles/speech.editor`) instead.
   - **Vertex AI User** (`roles/aiplatform.user`). The console may now call it *Agent Platform User*.

   *These role names come from general knowledge. Google's access-control pages could not be read while this was
   written. The check below tells you if a permission is missing.*
4. On the service account, go to **Keys → Add key → JSON**. Save the file as `secrets/gcp-sa.json` in the repository
   folder (`C:\Staunch\AHAM\AHAM\secrets\gcp-sa.json`). Never paste it in chat, email or code, and never commit it.
5. Put the settings above in `.env` and restart: `docker compose -p aham up -d --build backend`.
6. Run the region check (below). When it passes, turn a recording mode on in Admin → Settings.

## Region check

```
docker compose -p aham exec backend python -m app.recordings_check            # check, and switch live processing on if all pass
docker compose -p aham exec backend python -m app.recordings_check --dry-run  # check only
docker compose -p aham exec backend python -m app.recordings_check --samples /path/in/container
```

- **Configuration.** Project, locations in the allowed list, key file present, ffmpeg present.
- **Locations API.** `chirp_3` is offered in `SPEECH_LOCATION` for all six locales.
- **Per locale.**
  - Synthetic audio is used: Google Text-to-Speech reads a made-up script with a name, a 10-digit number and a purpose.
    With `--samples DIR`, your own files named `<locale>.<ext>` (for example `ta-IN.m4a`) are used instead.
  - The audio goes through the real job path: ffmpeg, Recognize, Gemini, validation.
  - A locale passes when words come back and the number is found.
  - A Tamil–English mixed line is also tried. It is reported but not required.
- **Output.** Pass/fail only. The check never prints the key, a transcript or any credential.
- **Result.** It writes a row to `speech_checks` only when all six locales pass and it is not a dry run. That row is
  what switches live processing on, for that location and those models only. Changing a location or a model in
  `.env` switches it off again until the check passes for the new values.

## Database

Migration `f6a8c2e4b0d1_voice_recordings` (after `e5f7b1d3a9c8`) adds three tables:

- `recording_consents`;
- `recordings`: the job itself, with a lease, attempts and back-off;
- `speech_checks`.

The backend runs migrations on start. On the phone, the SQLite database moves to version 2 (tables `recordings` and
`consents`).

## Retention and logs

- The server deletes audio files older than the company's retention days. The temporary WAV pieces are deleted as soon
  as the job ends.
- `DELETE /recordings/{id}`, or Delete on the phone, removes the audio, transcript and suggestions, and keeps a
  tombstone.
- The phone deletes its copy once the entry is accepted and the recording has reached a final state.
- Logs hold only the recording id and the error type. They never contain audio, transcripts or phone numbers, and a
  test checks this.

## Tests

| Where | Command | What it covers |
|---|---|---|
| backend | `backend/.venv/Scripts/python.exe -m pytest tests/test_recordings.py` | Consent and policy; upload limits, resume and checksum; isolation between companies and SOs; the job (success, back-off, `needs_action`, `unavailable`, lease recovery, stale results, delete during processing); validation (excerpt, phone, two numbers, unknown fields, prompt injection, bad JSON); entry link and late results; retention; no data in logs; WAV split and ffmpeg conversion |
| mobile | `cd mobile && npx jest` | `recordingEngine.test.ts`: consent first, a declined consent sends no audio, resume after restart, offset correction, idempotent retry (one job), late result, refused, signed out, deletes. `suggestions.test.ts`: Accept, Edit and Skip, confirmation before replacing, protection of fields typed later, same value, results only for their own draft and never after submit |
| admin web | `cd admin-web && npx vitest run && npx tsc -b --noEmit` | The settings page compiles |

## What is mocked and what is live

- **Mocked in the tests:** Google Speech-to-Text and Gemini are replaced by fakes (`FakeTranscriber`,
  `FakeExtractor`). The tests prove the pipeline, states, validation and safety rules. They prove nothing about Google's
  accuracy.
- **Live:** only after the Google setup above, and only once `python -m app.recordings_check` has passed in the
  approved region. Until then, every recording ends as *Not available*, and that is the expected result.
- **On a phone:** record, play back, retake and delete; airplane mode, then reconnect; review and accept; submit before
  the result arrives.

## Not in this release

- Document scanning, OCR, identity checks and eligibility.
- `BatchRecognize` (needs a bucket).
- Recording while the app is in the background (needs a foreground service).
- Encrypting the audio with an app key. Protection today is app-private storage, no backups, and deletion once the work
  is done.
