# SplitByVoice

Voice it and split it. A desktop-first prototype for recording groups and expenses in English, Tamil, and Tanglish.

**Live demo:** <https://balasubramaniansivabalan-star.github.io/SplitByVoice/> (open in Chrome or Edge and allow the microphone)

## Run with Docker (one command)

```bash
docker compose up --build
```

Open <http://localhost:8000>. No API keys and no `.env` file are needed: by default the app uses the
browser's built-in speech recognition (Chrome or Edge). Optional settings, all with safe defaults:

| Variable | Default | What it does |
| --- | --- | --- |
| `STT_PROVIDER` | `browser` | `browser`, `local` (open-source Whisper in the container) or `wispr` (Wispr Flow API) |
| `INSTALL_WHISPER` | `false` | Build arg; set `true` together with `STT_PROVIDER=local` to bake Whisper into the image |
| `WISPR_API_KEY` | empty | Only for `STT_PROVIDER=wispr`; if it is not set, the app falls back to browser speech |

Example with Whisper inside the container: `INSTALL_WHISPER=true STT_PROVIDER=local docker compose up --build`.

## Run locally without Docker

```powershell
python app.py
```

Open <http://127.0.0.1:8000>. The server uses only the Python standard library. If Whisper is not
installed (see below), or `WISPR_API_KEY` is missing, the app still starts and the page uses the
browser's speech recognition instead.

## Voice-to-text

The home screen mic records your voice and shows the transcript on the home card. The browser
converts the recording to 16 kHz WAV and posts it to `/api/transcribe` on `app.py`.

**Default: local open-source Whisper** (free, no API key, works offline after the first run).

```powershell
.\.venv\Scripts\python.exe -m pip install --no-deps faster-whisper==1.2.1
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

The first start downloads the model (~1.6 GB `large-v3-turbo` on an NVIDIA GPU, ~0.5 GB `small`
on CPU) into `%USERPROFILE%\.cache\huggingface`. It auto-detects English, Tamil, Hindi and other
Indian languages. Tune it in `.env` (see `.env.example`): `STT_MODEL`, `STT_DEVICE`, `STT_LANGUAGE`.

**Optional: Wispr Flow API**: set `STT_PROVIDER=wispr` and `WISPR_API_KEY=...` in `.env`
(key from <https://platform.wisprflow.ai>, requires approval).

**Live link / static hosting:** GitHub Pages has no Python server, so the page detects that and uses the browser's speech recognition.

## Included flow

- Home screen with voice entry (tap the mic, speak, tap Stop)
- Create a group and add people by voice, with an editable confirmation form
- Add an expense by voice: the confirmation form shows the voice transcript plus description, group, payer, equal split, date, category and amount
- Group screen: summary, **Activity** (you lent / you borrowed per expense), **Balance** per member, Settle up, Add Expense
- Friends screen: overall balance and what each friend owes you, across all groups
- Profile screen with a [user guide](user-guide.html), support contact, feedback link and log out
- INR formatting; data saved in the browser (localStorage)

## Project files

| File | Purpose |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | Front end: screens, voice recording, balances |
| `parser.js` | Turns a spoken sentence (English / Tamil / Tanglish) into a group or an expense |
| `app.py` | Python server: serves the app, `/api/health`, `/api/transcribe` |
| `stt.py` | Optional local Whisper speech-to-text |
| `user-guide.html` | User guide linked from the Profile screen |
| `Dockerfile`, `docker-compose.yml` | One-command start |
