"""One WebSocket session. Drafts coalesce while completed phrases keep FIFO order."""
import asyncio
import time
from collections import deque

import numpy as np
from fastapi import WebSocketDisconnect, WebSocketException

from engine import RATE, voice_end


class Phrases:
    def __init__(self):
        self.audio = np.zeros(RATE * 9, dtype=np.float32)
        self.n = self.checked = self.last_voice = self.last_draft = 0
        self.generation = 0
        self.closed = False
        self.finals = deque()
        self.changed = asyncio.Event()

    def commit(self):
        if self.last_voice:
            if len(self.finals) >= 4:
                raise WebSocketException(1013, "Model overloaded")
            self.finals.append(self.audio[:self.n].copy())
        self.generation += 1
        self.n = self.checked = self.last_voice = self.last_draft = 0
        self.changed.set()

    async def feed(self, data, flush=False):
        count = len(data) // 2
        self.audio[self.n:self.n+count] = np.frombuffer(data, dtype="<i2") / 32768.0
        self.n += count
        if self.n and (flush or self.n - self.checked >= RATE // 5):
            self.checked = self.n
            offset = max(0, self.n - RATE)
            end = await asyncio.to_thread(voice_end, self.audio[offset:self.n])
            if end:
                self.last_voice = max(self.last_voice, offset + end)
            if flush or self.n >= RATE * 8 or (
                    self.last_voice and self.n - self.last_voice >= RATE * 0.42):
                self.commit()
            elif not self.last_voice and self.n > RATE:
                self.audio[:RATE//3] = self.audio[self.n-RATE//3:self.n]
                self.n = self.checked = RATE//3
            elif self.last_voice and self.n - self.last_draft >= RATE * 0.6:
                self.changed.set()
        if flush:
            self.closed = True
            self.changed.set()

    async def write(self, ws, recognize):
        while True:
            await self.changed.wait()
            version = self.generation
            final = bool(self.finals)
            if final:
                audio = self.finals.popleft()
            elif self.closed:
                await ws.send_json({"type": "done"})
                return
            else:
                self.changed.clear()
                if not self.last_voice or self.n - self.last_draft < RATE * 0.6:
                    continue
                self.last_draft = self.n
                audio = self.audio[:self.n].copy()
            result = await recognize(audio)
            if final or version == self.generation:
                await ws.send_json({"type": "final" if final else "partial",
                                    "text": result["text"]})


async def receive(ws, phrases):
    start = time.monotonic()
    total = 0
    while True:
        message = await asyncio.wait_for(ws.receive(), 30)
        if message["type"] == "websocket.disconnect":
            raise WebSocketDisconnect()
        if message.get("text") == "stop":
            await phrases.feed(b"", flush=True)
            return
        data = message.get("bytes")
        if not data or len(data) > 3200 or len(data) % 2:
            raise WebSocketException(1008, "Expected mono PCM16")
        total += len(data)
        if total > (time.monotonic() - start + 2) * RATE * 2:
            raise WebSocketException(1008, "Invalid audio rate")
        await phrases.feed(data)


async def stream(ws, recognize):
    phrases = Phrases()
    tasks = [asyncio.create_task(receive(ws, phrases)),
             asyncio.create_task(phrases.write(ws, recognize))]
    try:
        async with asyncio.timeout(1800):
            await asyncio.gather(*tasks)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
