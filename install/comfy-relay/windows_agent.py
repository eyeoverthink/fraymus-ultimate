"""Fraymus Ultimate (agent tools, stage 3): the Windows half of fraymus_comfy_relay (see relay.py).

Runs on FRAYMUS-HOME as the logged-in user (pythonw, started from the Startup folder). It only makes outgoing
connections to 127.0.0.1: to the relay's back port (WSL localhost forwarding, 127.0.0.1:18188) and, when the relay
asks, to ComfyUI at 127.0.0.1:8188. It listens on nothing. The token is read from relay.token next to this file.
"""
from __future__ import annotations

import asyncio
import os
import sys

RELAY = (os.environ.get("RELAY_HOST", "127.0.0.1"), int(os.environ.get("RELAY_PORT", 18188)))
TARGET = (os.environ.get("TARGET_HOST", "127.0.0.1"), int(os.environ.get("TARGET_PORT", 8188)))
POOL = int(os.environ.get("RELAY_POOL", 4))
TOKEN_FILE = os.environ.get("RELAY_TOKEN_FILE", os.path.join(os.path.dirname(os.path.abspath(__file__)), "relay.token"))


async def pipe(reader, writer):
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except (ConnectionError, asyncio.CancelledError):
        pass
    finally:
        try:
            writer.close()
        except Exception:  # noqa: BLE001
            pass


async def one_slot(token: bytes, relay=RELAY, target=TARGET) -> bool:
    """Open one idle back connection and serve one tunnelled connection on it. False if the relay is unreachable."""
    try:
        r, w = await asyncio.open_connection(*relay)
    except OSError:
        return False
    w.write(b"NOMADRELAY1 " + token + b"\n")
    await w.drain()
    try:
        ok = await asyncio.wait_for(r.readline(), 10)
    except (asyncio.TimeoutError, ConnectionError):
        w.close()
        return False
    if ok.strip() != b"OK":
        w.close()
        return False
    go = await r.read(1)  # waits while idle
    if go != b"G":
        w.close()
        return True
    try:
        tr, tw = await asyncio.open_connection(*target)
    except OSError:
        w.write(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        w.close()
        return True
    asyncio.ensure_future(asyncio.gather(pipe(r, tw), pipe(tr, w)))
    return True


async def slot_loop(token: bytes, relay=RELAY, target=TARGET):
    backoff = 1.0
    while True:
        ok = await one_slot(token, relay, target)
        if ok:
            backoff = 1.0
        else:
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30.0)


async def main():
    with open(TOKEN_FILE, "rb") as f:
        token = f.read().strip()
    await asyncio.gather(*(slot_loop(token) for _ in range(POOL)))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        sys.exit(0)
