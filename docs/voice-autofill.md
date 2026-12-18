# Voice notes: recording, transcription and form suggestions

The Sales Officer can record **either** a customer conversation (only after the customer agrees to a notice) **or**
their own dictation after the visit. The server transcribes it with Google Speech-to-Text V2 (`chirp_3`). Gemini
(through Vertex AI) then suggests values for four fields of the meeting form. The SO taps **Fill the form** once to
put them into the empty fields, then checks and edits them in the form. Nothing is filled in by itself, and the form
never waits for a recording.

**Both recording modes are off by default.** While they are off, the app has no Voice card; the form fields
(including the *Purpose of visit* added in 1.6.0) are typed as usual.

**New entry always opens empty (1.6.0).** A form left half-filled is not lost: when the SO comes back to New entry,
or the app starts again, it is put aside, and a banner offers *Restore* (what is in the form then is put aside in
its place) or *Discard* (its photos and recordings are deleted, after a confirmation).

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
   - asks Gemini for structured suggestions: for each field the final value, the other values said for it
     (`alternatives`), a confidence, and a one-line `note` for the SO;
   - validates every value:
     - the quoted excerpt must really be in the transcript. A phone number may instead appear in digits anywhere in
       the transcript;
     - phone numbers must pass the app's phone rules;
     - when more than one number was said, the chosen one is kept and marked for checking, and the others are
       offered as alternatives. If Gemini chose none, the field stays blank but the numbers heard are still offered;
     - unknown fields are dropped.
7. **Review (app 1.8.0; Edit and other values from 1.8.1).**
   - The Voice card lists what was heard for each field, with one **Fill the form** button and **Not now**.
   - Under the list: **Fill the form**, then **Edit** and **Not now**. **Edit** turns every field in the card into
     an edit box at once, holding the heard value. The SO corrects what is wrong and taps Fill the form; **Cancel**
     drops the changes. A changed value needs no check, and it replaces text the SO had typed in that field. A box
     left as it was is no change. Emptying a box leaves that field out.
   - Gemini's note shows in amber under the value (for example, that the customer corrected the SO's read-back).
     Other values that were heard show as *Also heard* chips; one tap puts that value in instead.
   - Fill puts the heard values into the **empty** fields only (the phone as 10 digits). A field the SO already typed
     is kept; under it the app shows *Voice heard: … · Use*, and Use puts the heard value in.
   - Each filled field is marked *From voice note – check it* (*check the number with the customer* when the number
     was corrected, said in words, or another number was heard) until the SO edits it. The *Also heard* chips stay
     under the field, and a tap swaps the value. The SO can also edit in the normal form fields.
   - One **Undo** puts back what the fields held before. A field the SO changed after the fill keeps the SO's text.
   - Nothing is filled in by itself, and the review is saved with the draft, so it survives the app closing.
8. **Late results.**
   - The server never changes an entry because of a recording.
   - A result that arrives after Submit is marked *Arrived after submit – not applied*.
   - At `POST /entries`, the server only links the recording to the new entry (`recordings.entry_id`).

## The form's fields

Form version `sankalp-entry-2` (app 1.6.0) has four fields. It has no loan fields.

| Field id | On the form | What Gemini is asked for |
|---|---|---|
| `person_name` | Name of person met | The customer's full name, never the agent's |
| `phone` | Mobile (WhatsApp) number | The 10-digit number, digits only |
| `purpose` | Purpose of visit (required, up to 150 characters) | One English line, at most 12 words, like a subject line |
| `description` | Meeting discussion (required, up to 2,000 characters) | A detailed English summary in plain sentences: needs, loan amount, work and income, property, existing loans, documents asked for, next steps, as far as each was said |

- Recordings from app 1.5.0 keep form version `sankalp-entry-1` (name, phone, description), so a purpose is never
  suggested for them. Their description is now also a detailed summary.
- Every value still needs a quoted excerpt that is really in the transcript. For the purpose and the discussion the
  excerpt is the sentence the value is mainly based on. A phone number written in digits in the transcript is proof
  by itself.
- **Reasoning over the whole conversation (December 2026).** Gemini is told to read the whole transcript first and
  work out each field the way an experienced loan officer who heard it would:
  - who is speaking: the agent greets, introduces themselves and reads values back; the customer answers. The
    agent's own name, the company, or a relative who is only mentioned is never the contact name;
  - speech-recognition mistakes are read past using the context ("home lone", "twenty five lack"), and numbers and
    amounts said in words in any Indian language or English are understood ("இருபது லட்சம்", "pachees lakh",
    "double nine");
  - corrections and changes of mind: the latest corrected or confirmed fact wins for every field: the number,
    the spelling of a name, the loan amount, the income, the purpose (first a flat, then building on their own
    plot). Only the final facts are used, and the note says what changed;
  - the customer is the authority on their own details. When the SO reads a number back wrongly and the customer
    corrects it, the customer's number wins, even if the SO repeats the wrong one afterwards;
  - a clear "yes / correct" after a read-back settles it, and partial corrections ("the last digits are 210") are
    applied;
  - in a dictation the SO's latest correction wins;
  - for the WhatsApp number, a separate WhatsApp number the customer gives (a son's, say) wins over their own mobile;
  - a field is left empty only when it was not mentioned and cannot be worked out; otherwise Gemini gives its best
    value with the alternatives and a note;
  - names are written as on a form (English letters, each word capitalised, first name and surname joined, no
    Sir / Anna / ji); the purpose is one line from the customer's final decision, with the amount; the discussion
    is written for the loan officer who follows up, with amounts the Indian way (Rs. 20 lakh, Rs. 30,000 a month).
  Tested live with made-up conversations in Tamil, Tanglish, English and Hindi: a wrong read-back, a number said in
  Tamil words and then corrected, a son's WhatsApp number, a change of plan with the amount and the income
  corrected, the agent's own name and the husband's name as traps, a name given in parts, the agent's dictation
  with a self-correction, no number said, and a prompt injection. Each time the right final values were chosen.
- **Server clean-up of Gemini's answer.** Invisible characters (zero-width spaces Gemini sometimes puts before
  "₹") are removed from every value, and an amount's ₹ sign (once garbled by Gemini as "‹") is written as "Rs.". In the meeting discussion, sentences that only say what was not discussed
  ("No other details about income were discussed") and sentences that repeat a mobile number are dropped.
- A brief Gemini overload (seen when several recordings are read at once) is tried once more in the same call
  after 2 seconds, so the transcript is not thrown away and the job does not go back in the queue.
- Gemini runs at its **default temperature**. With temperature 0 and the answer schema, Gemini 3 often garbled the
  quoted Tamil words (4 of 6 calls in a test, all 6 fine at the default), so no field could be proved.
- If a quoted excerpt still cannot be found (seen with Malayalam), the server asks Gemini once more and keeps, field
  by field, whichever answer could be proved. It never asks a third time.
- Long discussions are cut at 2,000 characters, at the end of a sentence.
- `purpose` is a column of `sankalp_entries` (migration `c8e2f4a6b0d3`). Entries from older apps and bulk uploads
  without a *Purpose of visit* column have none. The admin entry page, the call screen and the document viewer
  show it; the call sheet puts it in front of the SO description.

## No bucket, and only the approved regions

- **No Cloud Storage bucket.** Google's `BatchRecognize` reads audio only from a bucket, so the server uses
  synchronous `Recognize` with the audio sent inline. Each request is limited to 1 minute of audio, so longer
  recordings are split on the server. `BatchRecognize` can be added later if a bucket is approved.
- **Where it runs today (December 2026): speech in the US, Gemini in Mumbai.**
  - Google refuses project `aham-517106` the speech models in India: `chirp_3`, `long` and `short` in `asia-south1`
    (Mumbai) return *PermissionDenied … no longer generally available in region asia-south1*. `asia-southeast1`
    (Singapore) gives the same answer, and `asia-south2` (Delhi) has no Speech-to-Text at all.
  - `chirp_3` works in the `us` multi-region for all six locales, so speech runs there
    (`SPEECH_LOCATION=us`). **The customer's audio is processed in the US**; the consent notice must say so.
  - Gemini works in `asia-south1` and stays there (`GEMINI_LOCATION=asia-south1`), so the transcript is read in India.
  - To move speech back to India later: ask Google to enable `chirp_3` in `asia-south1` for the project, then set
    `SPEECH_LOCATION=asia-south1`, take `us` out of `PROCESSING_ALLOWED_LOCATIONS` and run the region check again.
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
SPEECH_LOCATION=us
SPEECH_MODEL=chirp_3
GEMINI_LOCATION=asia-south1
GEMINI_MODEL=gemini-3.5-flash
PROCESSING_ALLOWED_LOCATIONS=asia-south1,us
# optional limits
MAX_RECORDING_BYTES=15728640
RECORDING_MAX_SECONDS=600
```

- `GOOGLE_APPLICATION_CREDENTIALS` is set by the compose files to `/run/secrets/gcp/gcp-sa.json`. The `secrets/`
  folder is mounted read-only and is git-ignored.
- Missing values switch live processing off. They never stop the server from starting.

## Trying Sarvam instead of Google

Set `VOICE_PROVIDER=sarvam` and `SARVAM_API_KEY=...` in `.env`, then rebuild the backend
(`docker compose -p aham up -d --build backend`). Everything else is unchanged: the same prompt, the same validation,
the same app. Speech is Saaras (`saaras:v3`) and the field values come from `sarvam-105b` (low reasoning, JSON schema).

- **`SARVAM_SPEECH_MODE=translate` (default):** Saaras writes the recording in English and the values are picked from
  that text, which is also what is stored as the transcript and used to prove each quoted excerpt. `transcribe` keeps
  the original script, but `sarvam-105b` read Tamil text badly: the agent's name for the customer's, 20 lakh for 25,
  four blank fields. In a test on one real Tamil call (5 runs), `translate` gave the right name, amount and a
  flagged phone number every time, with the discussion filled 5 of 5.
- **Sarvam-only prompt rules** (`SARVAM_EXTRA` in `extract.py`): who the agent is, copy amounts as spoken, one
  continuous sentence as each excerpt (the model joined separate sentences, which failed the excerpt check), and the
  sample amounts are removed from the field guides (it copied "Rs. 20 lakh").
- JSON-object mode ran on into blank lines until the token limit (empty answer); a JSON schema does not.

- Sarvam's synchronous speech endpoint takes at most 30 seconds, so recordings are cut into pieces of 28 seconds or
  less (Google: 55).
- There is **no region setting and no `recordings_check` for Sarvam**: live processing needs only the key and ffmpeg.
  Where Sarvam processes the audio is a question for Sarvam; the consent notice must say who processes it.
- Set `VOICE_PROVIDER=google` to go back. Models: `SARVAM_STT_MODEL`, `SARVAM_LLM_MODEL`.

## Google setup (you do this in the Google Cloud console)

1. Use your project with billing on. Set a budget alert (Billing → Budgets & alerts).
2. **APIs & Services → Library**, enable:
   - **Cloud Speech-to-Text API** (`speech.googleapis.com`);
   - **Vertex AI API** (`aiplatform.googleapis.com`);
   - **Cloud Text-to-Speech API** (`texttospeech.googleapis.com`). Only the check uses it, to make synthetic test
     audio.
3. **IAM & Admin → Service accounts → Create**, for example `aham-voice`. Then grant it the roles on the
   **IAM & Admin → IAM** page (Grant access, with the service account's email as the new principal). The service
   account's own *Permissions* tab is the wrong place: it lets others use the account and gives the account nothing.
   - **Cloud Speech-to-Text Editor** (`roles/speech.editor`). *Cloud Speech Client* was not enough for the check's
     region lookup (`speech.locations.get`).
   - **Agent Platform User** (`roles/aiplatform.user`), formerly called *Vertex AI User*, for Gemini.

   The check below tells you if a permission is missing.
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

## Cost and speed (measured December 2026)

- **Cost.** Google's price page lists one price for Speech-to-Text V2 standard recognition in every region:
  **$0.016 per minute** for the first 500,000 minutes a month, billed per second. V2 has no free minutes. A 3-minute
  recording costs about $0.05, and the 10-minute limit about $0.16. Gemini is billed separately and did not change.
  Google's *dynamic batch* is $0.003 a minute but needs `BatchRecognize`, and so a bucket.
- **Speed, from an office PC in India.** One request takes about 0.6 s to Mumbai and 1.8 s to the US. Transcribing
  48 seconds of speech in the US took about 13 s (the very first call of a run took 63 s, within the 120 s request
  limit). The pieces of a recording are sent one after another, so a 3-minute recording is ready to review in about
  a minute and a 10-minute one in about 2½ minutes. The distance to the US adds about 5–15 s of that.
- **Quality** is the same model (`chirp_3`) wherever it runs.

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
| backend | `backend/.venv/Scripts/python.exe -m pytest tests/test_recordings.py` | Consent and policy; upload limits, resume and checksum; isolation between companies and SOs; the job (success, back-off, `needs_action`, `unavailable`, lease recovery, stale results, delete during processing); validation (excerpt, phone, a corrected read-back, two numbers, a number said in words, name alternatives, invisible characters, summary filler and numbers, unknown fields, prompt injection, bad JSON); one more Gemini answer when an excerpt cannot be read; one more try on a brief Gemini overload; entry link and late results; retention; no data in logs; WAV split and ffmpeg conversion |
| backend | `backend/.venv/Scripts/python.exe -m pytest tests/test_entry_purpose.py` | Purpose of visit saved and shown; older apps without it; 150-character limit; bulk upload column; form version 2 fields; purpose and discussion checked like the others; long discussion cut at a sentence |
| mobile | `cd mobile && npx jest` | `recordingEngine.test.ts`: consent first, a declined consent sends no audio, resume after restart, offset correction, idempotent retry (one job), late result, refused, signed out, deletes. `suggestions.test.ts`: Fill puts values only into empty fields (phone as 10 digits), typed fields are kept and offered as Use, Undo restores and keeps later edits, the field marks, Not now and Show, same value, nothing new to fill, an old 1.7.0 review is ignored, a value changed, picked or added in the card's edit mode (or left out by emptying it), a box left as heard is no change, the server's note and the other values heard, swapping to another value after Fill, the phone check on a number typed in the card, results only for their own draft and never after submit. `drafts.test.ts`: New entry opens empty, an unfinished form is put aside once, Restore keeps what was in the form, Discard |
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
