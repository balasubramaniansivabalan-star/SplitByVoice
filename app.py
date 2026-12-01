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
    """'local' (default): free open-source Whisper on this machine. 'wispr': Wispr Flow API.
    'browser': no server-side speech; the page uses the browser's own speech recognition."""
    return os.environ.get("STT_PROVIDER", "local").strip().lower()


_local_stt = None
_local_stt_error = None


def get_local_stt():
    """Import the local Whisper module, or return None (and remember why) if it isn't installed.
    The app must still start without it: the browser then falls back to its own speech recognition."""
    global _local_stt, _local_stt_error
    if _local_stt is None and _local_stt_error is None:
        os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
        try:
            import stt  # heavy import (CTranslate2/Whisper), only when the local provider is used
            _local_stt = stt
        except Exception as err:  # ImportError, missing DLLs, ...
            _local_stt_error = str(err) or err.__class__.__name__
    return _local_stt


def server_stt_status():
    """(available, reason) for server-side transcription. Never raises."""
    provider = stt_provider()
    if provider == "wispr":
        if not os.environ.get("WISPR_API_KEY"):
            return False, "WISPR_API_KEY not set"
        return True, ""
    if provider == "local":
        if get_local_stt() is None:
            return False, f"local Whisper not installed ({_local_stt_error})"
        return True, ""
    return False, "server speech-to-text disabled (STT_PROVIDER=browser)"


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
            available, reason = server_stt_status()
            # stt=False tells the page to use the browser's speech recognition instead.
            return self.send_json(200, {"ok": True, "provider": stt_provider(), "stt": available, "reason": reason})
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
        available, reason = server_stt_status()
        if not available:
            return self.send_json(503, {"error": f"Server speech-to-text is not available: {reason}"})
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


def start_server(host, preferred_port):
    for port in range(preferred_port, preferred_port + 10):
        try:
            return ExclusiveServer((host, port), AppHandler), port
        except OSError:
            print(f"Port {port} is already in use (another server is running) - trying {port + 1}")
    raise SystemExit("No free port found. Stop the other servers and try again.")


if __name__ == "__main__":
    load_env_file()  # optional: the app starts fine without a .env file
    available, reason = server_stt_status()
    if available and stt_provider() == "wispr":
        print("Speech-to-text: Wispr Flow API")
    elif available:
        print("Speech-to-text: local Whisper (open source) - loading model in the background...")
        get_local_stt().preload()
    else:
        print(f"Speech-to-text: browser speech recognition ({reason}). Use Chrome or Edge.")
    host = os.environ.get("HOST", "127.0.0.1")  # Docker sets HOST=0.0.0.0
    server, port = start_server(host, int(os.environ.get("PORT", "8000")))
    print(f"SplitByVoice running at http://localhost:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
