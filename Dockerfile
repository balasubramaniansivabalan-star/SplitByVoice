# SplitByVoice: plain HTML/CSS/JS front end served by a small standard-library Python server.
FROM python:3.12-slim

WORKDIR /app

# Optional: bake in local open-source Whisper (CPU) for server-side transcription.
#   INSTALL_WHISPER=true STT_PROVIDER=local docker compose up --build
# Default (false): no extra packages; the page uses the browser's speech recognition (Chrome/Edge).
ARG INSTALL_WHISPER=false
RUN if [ "$INSTALL_WHISPER" = "true" ]; then \
      pip install --no-cache-dir --no-deps faster-whisper==1.2.1 && \
      pip install --no-cache-dir "ctranslate2>=4.5" tokenizers huggingface_hub tqdm numpy ; \
    fi

COPY . .

ENV HOST=0.0.0.0 \
    PORT=8000 \
    STT_PROVIDER=browser \
    PYTHONUNBUFFERED=1

EXPOSE 8000
CMD ["python", "app.py"]
