import io
import wave

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import api
import stream
from engine import BadAudio, decode, voice_end

TOKEN = "a" * 48
HEADERS = {"Authorization": "Bearer " + TOKEN, "Content-Type": "audio/wav"}


class Mock:
    def transcribe(self, audio, language, live):
        return {"text": "hello", "model": "tiny" if live else "small", "language": language or "en"}

    def upload(self, data, fmt, language):
        if data == b"invalid":
            raise BadAudio
        return self.transcribe(data, language, False)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("STT_TOKEN", TOKEN)
    with TestClient(api.create_app(Mock)) as c:
        yield c


def test_no_secret(monkeypatch):
    monkeypatch.delenv("STT_TOKEN", raising=False)
    with pytest.raises(RuntimeError), TestClient(api.create_app(Mock)):
        pass


@pytest.mark.parametrize("path", ["/", "/docs", "/livez", "/readyz", "/capture.js", "/app.mjs"])
def test_pages(client, path):
    assert client.get(path).status_code == 200


def test_private(client):
    assert client.get("/api.py").status_code == 404
    assert client.post("/v1/transcriptions").status_code == 401
    assert "audio/wav" in client.get("/openapi.json").text


@pytest.mark.parametrize("extra,body,status", [
    ({"Content-Type": "text/plain"}, b"x", 415),
    ({"X-Language": "xx"}, b"x", 400),
    ({}, b"", 422), ({}, b"invalid", 422),
    ({"Content-Length": "24000001"}, b"x", 413),
    ({"X-Language": "te"}, b"valid", 200),
])
def test_upload(client, extra, body, status):
    r = client.post("/v1/transcriptions", headers={**HEADERS, **extra}, content=body)
    assert r.status_code == status
    assert r.headers["x-request-id"] == r.json()["request_id"]
    if status == 200:
        assert r.json()["language"] == "te"


def test_rate(client):
    for i in range(31):
        r = client.post("/v1/transcriptions", headers=HEADERS, content=b"test")
    assert r.status_code == 429


def test_pcm():
    data = io.BytesIO()
    with wave.open(data, "wb") as w:
        w.setparams((1, 2, 16000, 0, "NONE", ""))
        w.writeframes(bytes(32000))
    pcm = decode(data.getvalue(), "wav")
    assert len(pcm) == 16000
    assert not voice_end(pcm)
    with pytest.raises(BadAudio):
        decode(b"garbage", "wav")


def test_auth(client):
    with pytest.raises(WebSocketDisconnect), client.websocket_connect("/v1/live") as ws:
        ws.send_json({"token": "bad"})
        ws.receive_json()


def test_origin(client):
    with pytest.raises(WebSocketDisconnect), client.websocket_connect(
        "/v1/live", headers={"origin": "https://example.org"}):
        pass


def test_live(client, monkeypatch):
    monkeypatch.setattr(stream, "voice_end", lambda data: len(data))
    with client.websocket_connect("/v1/live") as ws:
        ws.send_json({"token": TOKEN})
        assert ws.receive_json()["type"] == "ready"
        for _ in range(12):
            ws.send_bytes(bytes(1600))
        assert ws.receive_json()["type"] == "partial"
        ws.send_text("stop")
        assert ws.receive_json()["type"] == "final"
        assert ws.receive_json()["type"] == "done"


def test_silence(client):
    with client.websocket_connect("/v1/live") as ws:
        ws.send_json({"token": TOKEN})
        ws.receive_json()
        ws.send_bytes(bytes(1600))
        ws.send_text("stop")
        assert ws.receive_json()["type"] == "done"

def test_pause_commits_once(monkeypatch):
    import asyncio

    async def exercise():
        decisions = iter([3200, 3200, 0, 0, 0])
        monkeypatch.setattr(stream, "voice_end", lambda _: next(decisions))
        phrases = stream.Phrases()
        for _ in range(16):
            await phrases.feed(bytes(1600))
        await phrases.feed(b"", flush=True)
        assert len(phrases.finals) == 1
        assert len(phrases.finals[0]) == 12800

    asyncio.run(exercise())


def test_bad_frame(client):
    with pytest.raises(WebSocketDisconnect) as exc, client.websocket_connect("/v1/live") as ws:
        ws.send_json({"token": TOKEN})
        ws.receive_json()
        ws.send_bytes(b"x")
        ws.receive_json()
    assert exc.value.code == 1008
