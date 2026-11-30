# SplitByVoice

Voice it and split it. A desktop-first prototype for recording groups and expenses in English, Tamil, and Tanglish.

## Run locally

```powershell
.\.venv\Scripts\python.exe app.py
```

Open <http://127.0.0.1:8000>.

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

The prototype uses browser storage for demo persistence and a mock speech/parser flow so it runs without Wispr or LLM credentials. The recording and review flow is intentionally adapter-ready: replace the sample transcript in `app.js` with a Wispr speech adapter and structured parser response when credentials are available.

## Included flow

- Home screen with the reference copy and voice entry
- Recording, cancel, stop, review, edit, and confirm states
- Group creation and expense recording
- Groups, group activity, balance, Friends, and Profile screens
- INR formatting and persisted demo data
- Responsive desktop-first layout with mobile reflow
