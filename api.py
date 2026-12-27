import asyncio
import hmac
import logging
import os
import re
import time
import uuid
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager

from fastapi import (FastAPI, Header, Request, Security, WebSocket,
                     WebSocketDisconnect, WebSocketException)
from fastapi.responses import JSONResponse
from fastapi.security import HTTPBearer
from fastapi.staticfiles import StaticFiles
from faster_whisper.tokenizer import _LANGUAGE_CODES
from pydantic import BaseModel

from engine import BadAudio, Engine
from stream import stream

FORMATS = {"audio/wav": "wav", "audio/mpeg": "mp3", "audio/mp4": "mov",
           "audio/webm": "matroska", "audio/ogg": "ogg", "audio/flac": "flac"}
LIMIT = 24_000_000
logger = logging.getLogger("uvicorn.error")


class Transcript(BaseModel):
    text: str
    language: str
    model: str
    request_id: str


def matches(value, token):
    return isinstance(value, str) and hmac.compare_digest(value.encode(), token.encode())


def create_app(factory=Engine):
    @asynccontextmanager
    async def lifespan(app):
        token = os.getenv("STT_TOKEN", "")
        if not re.fullmatch(r"[a-zA-Z0-9_-]{32,128}", token):
            raise RuntimeError("Set STT_TOKEN to 32–128 base64url characters")
        app.state.token = token
        app.state.engine = await asyncio.to_thread(factory)
        app.state.live = app.state.uploads = 0
        app.state.starts = deque()
        with ThreadPoolExecutor(max_workers=1) as live, ThreadPoolExecutor(max_workers=1) as files:
            app.state.pools = (files, live)
            app.state.busy = [0, 0]
            yield
        app.state.engine = None

    app = FastAPI(title="Voice Notes STT", version="0.2.0", lifespan=lifespan)
    state = app.state

    async def infer(live, fn, *args):
        # Hold capacity until native inference finishes even on client cancellation.
        if state.busy[live] >= 2:
            raise OverflowError
        future = asyncio.get_running_loop().run_in_executor(state.pools[live], fn, *args)
        state.busy[live] += 1

        def release(done):
            state.busy[live] -= 1
            if not done.cancelled():
                done.exception()

        future.add_done_callback(release)
        return await asyncio.wait_for(asyncio.shield(future), 30 if live else 90)

    @app.middleware("http")
    async def headers(request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        if request.url.path not in ("/docs", "/redoc", "/docs/oauth2-redirect"):
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
        return response

    @app.get("/livez")
    async def livez():
        return {"live": True}

    @app.get("/readyz")
    async def readyz():
        ready = bool(state.engine)
        return JSONResponse({"ready": ready}, status_code=200 if ready else 503)

    @app.post("/v1/transcriptions", response_model=Transcript,
              openapi_extra={"requestBody": {"required": True, "content": {
                  kind: {"schema": {"type": "string", "format": "binary"}} for kind in FORMATS}}})
    async def transcribe(request: Request, x_language: str | None = Header(None),
                         credentials=Security(HTTPBearer(auto_error=False))):
        """Send raw audio bytes. Optional X-Language selects a Whisper language code."""
        rid = str(uuid.uuid4())
        headers = {"X-Request-Id": rid}

        def fail(status, code, **extra):
            return JSONResponse({"error": {"code": code}, "request_id": rid},
                                status_code=status, headers={**headers, **extra})

        if not credentials or not matches(credentials.credentials, state.token):
            return fail(401, "unauthorized", **{"WWW-Authenticate": "Bearer"})
        if x_language is not None and x_language not in _LANGUAGE_CODES:
            return fail(400, "invalid_language")
        fmt = FORMATS.get(request.headers.get("content-type", "").split(";")[0].strip().lower())
        if not fmt or request.headers.get("content-encoding"):
            return fail(415, "unsupported_media")
        if int(request.headers.get("content-length", "0")) > LIMIT:
            return fail(413, "audio_too_large")
        now = time.monotonic()
        while state.starts and now - state.starts[0] >= 60:
            state.starts.popleft()
        if len(state.starts) >= 30:
            return fail(429, "rate_limited", **{"Retry-After": "60"})
        if state.uploads >= 2:
            return fail(503, "busy", **{"Retry-After": "2"})
        state.starts.append(now)
        state.uploads += 1
        try:
            data = bytearray()
            async with asyncio.timeout(30):
                async for chunk in request.stream():
                    if len(data) + len(chunk) > LIMIT:
                        return fail(413, "audio_too_large")
                    data.extend(chunk)
            if not data:
                return fail(422, "invalid_audio")
            result = await infer(False, state.engine.upload, data, fmt, x_language)
            return JSONResponse({**result, "request_id": rid}, headers=headers)
        except BadAudio:
            return fail(422, "invalid_audio")
        except TimeoutError:
            return fail(504, "timeout")
        except OverflowError:
            return fail(503, "busy")
        except Exception as exc:
            logger.error("Upload %s failed (%s)", rid, type(exc).__name__)
            return fail(500, "transcription_failed")
        finally:
            state.uploads -= 1

    @app.websocket("/v1/live")
    async def microphone(ws: WebSocket):
        origin = ws.headers.get("origin")
        if origin and origin not in (f"http://{ws.headers['host']}", f"https://{ws.headers['host']}"):
            return await ws.close(1008)
        await ws.accept()
        try:
            msg = await asyncio.wait_for(ws.receive_json(), 5)
            if not isinstance(msg, dict) or not matches(msg.get("token"), state.token):
                raise ValueError
            language = msg.get("language") or None
            if language is not None and language not in _LANGUAGE_CODES:
                raise ValueError
        except (ValueError, TimeoutError, KeyError, TypeError):
            return await ws.close(1008, "Invalid token or language")
        except WebSocketDisconnect:
            return
        if state.live >= 2:
            return await ws.close(1013, "Live capacity reached")
        state.live += 1
        try:
            await ws.send_json({"type": "ready"})
            await stream(ws, lambda audio: infer(True, state.engine.transcribe, audio, language, True))
            await ws.close()
        except WebSocketDisconnect:
            pass
        except WebSocketException:
            raise
        except TimeoutError:
            await ws.close(1008, "Session timeout")
        except OverflowError:
            await ws.close(1013, "Model overloaded")
        except Exception as exc:
            logger.error("Live session failed (%s)", type(exc).__name__)
            await ws.close(1011, "Live transcription unavailable")
        finally:
            state.live -= 1

    app.mount("/", StaticFiles(directory="public", html=True))
    return app


app = create_app()
