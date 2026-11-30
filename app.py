import json
import os
import socket
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).parent
WISPR_URL = "https://platform-api.wisprflow.ai/api/v1/dash/api"
MAX_BODY = 40 * 1024 * 1024  # base64 of Wispr's 25MB audio limit, with headroom


def load_env_file():
    """Load KEY=VALUE lines from a local .env file (if present) into os.environ."""
    env_path = ROOT / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def stt_provider():
    """'local' (default): free open-source Whisper on this machine. 'wispr': Wispr Flow API."""
    return os.environ.get("STT_PROVIDER", "local").strip().lower()


_local_stt = None


def get_local_stt():
    global _local_stt
    if _local_stt is None:
        os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
        import stt  # heavy import (CTranslate2/Whisper), only when the local provider is used
        _local_stt = stt
    return _local_stt


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, status, payload):
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        # Lets the front end detect that the transcription server is available
        # (on static hosting such as GitHub Pages this route doesn't exist, so it uses browser speech).
        if self.path.split("?")[0] == "/api/health":
            return self.send_json(200, {"ok": True, "provider": stt_provider()})
        return super().do_GET()

    def do_POST(self):
        if self.path != "/api/transcribe":
            return self.send_json(404, {"error": "Not found"})

        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self.send_json(400, {"error": "Audio missing or too large"})

        try:
            body = json.loads(self.rfile.read(length))
            audio = body["audio"]
        except (ValueError, KeyError):
            return self.send_json(400, {"error": "Expected JSON body with an 'audio' field"})

        if stt_provider() == "wispr":
            return self.transcribe_with_wispr(audio)
        try:
            language = body.get("language") if isinstance(body.get("language"), str) else None
            return self.send_json(200, get_local_stt().transcribe(audio, language))
        except Exception as err:
            return self.send_json(500, {"error": f"Local transcription failed: {err}"})

    def transcribe_with_wispr(self, audio):
        api_key = os.environ.get("WISPR_API_KEY")
        if not api_key:
            return self.send_json(500, {"error": "WISPR_API_KEY is not set. Add it to .env or the environment."})

        payload = json.dumps({
            "audio": audio,
            "language": ["en", "ta"],
            "context": {
                "app": {"type": "other"},
                "dictionary_context": ["SplitByVoice", "Tanglish", "rupees", "Rs"],
            },
        }).encode()
        request = urllib.request.Request(
            WISPR_URL,
            data=payload,
            method="POST",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                return self.send_json(200, response.read())
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", "replace")[:500]
            return self.send_json(err.code, {"error": f"Wispr API error {err.code}: {detail}"})
        except urllib.error.URLError as err:
            return self.send_json(502, {"error": f"Could not reach Wispr API: {err.reason}"})


class ExclusiveServer(ThreadingHTTPServer):
    """Refuse to share the port. With the default SO_REUSEADDR, Windows lets several servers
    bind the same port and requests can land on a stale copy of the app."""
    allow_reuse_address = False

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def start_server(preferred_port):
    for port in range(preferred_port, preferred_port + 10):
        try:
            return ExclusiveServer(("127.0.0.1", port), AppHandler), port
        except OSError:
            print(f"Port {port} is already in use (another server is running) - trying {port + 1}")
    raise SystemExit("No free port found. Stop the other servers and try again.")


if __name__ == "__main__":
    load_env_file()
    if stt_provider() == "wispr":
        print("Speech-to-text: Wispr Flow API")
        if not os.environ.get("WISPR_API_KEY"):
            print("Warning: WISPR_API_KEY is not set - transcription will fail until you add it to .env")
    else:
        print("Speech-to-text: local Whisper (open source) - loading model in the background...")
        get_local_stt().preload()
    server, port = start_server(int(os.environ.get("PORT", "8000")))
    print(f"SplitByVoice running at http://127.0.0.1:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
