"""Fraymus Ultimate (agent tools, stage 3): fraymus_comfy_relay, how NOMAD (in Docker inside WSL) reaches the ComfyUI
that listens on Windows loopback only (127.0.0.1:8188), without exposing ComfyUI anywhere.

WSL2 in NAT mode cannot connect to Windows' 127.0.0.1, and Windows Firewall drops connections from WSL to the host.
The other direction works: Windows reaches ports WSL publishes on 127.0.0.1 (localhost forwarding). So this is a
reverse tunnel:

  admin --(docker network)--> relay :8188  front, no host port
  Windows agent --(127.0.0.1:18188, forwarded to WSL loopback)--> relay :9188  back, token-authenticated
  Windows agent --> 127.0.0.1:8188 ComfyUI

The Windows agent (windows_agent.py) keeps a few idle back connections open. For each front connection the relay
takes one, sends "G", and pipes bytes both ways; the agent then connects to ComfyUI and pipes too. Nothing listens
on a LAN or tailnet address: the back port is published on WSL's 127.0.0.1 only, and the front port is not
published at all.
"""
from __future__ import annotations

import asyncio
import hmac
import os
import sys

FRONT_PORT = int(os.environ.get("RELAY_FRONT_PORT", 8188))
BACK_PORT = int(os.environ.get("RELAY_BACK_PORT", 9188))
TOKEN_FILE = os.environ.get("RELAY_TOKEN_FILE", "/run/relay/token")
WAIT_FOR_AGENT_S = float(os.environ.get("RELAY_WAIT_S", 5))
HELLO = b"NOMADRELAY1 "


def load_token(path: str = TOKEN_FILE) -> bytes:
    with open(path, "rb") as f:
        tok = f.read().strip()
    if len(tok) < 32:
        raise SystemExit("relay token missing or too short")
    return tok


async def pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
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


class Relay:
    def __init__(self, token: bytes, wait_s: float = WAIT_FOR_AGENT_S):
        self.token = token
        self.wait_s = wait_s
        self.idle: asyncio.Queue = asyncio.Queue()

    async def on_back(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            line = await asyncio.wait_for(reader.readline(), 10)
        except (asyncio.TimeoutError, ConnectionError):
            writer.close()
            return
        if not line.startswith(HELLO) or not hmac.compare_digest(line[len(HELLO):].strip(), self.token):
            writer.close()
            return
        writer.write(b"OK\n")
        await writer.drain()
        await self.idle.put((reader, writer))

    async def take_back(self):
        deadline = asyncio.get_running_loop().time() + self.wait_s
        while True:
            left = deadline - asyncio.get_running_loop().time()
            if left <= 0:
                return None
            try:
                reader, writer = await asyncio.wait_for(self.idle.get(), left)
            except asyncio.TimeoutError:
                return None
            if writer.is_closing() or reader.at_eof():
                continue  # the agent went away; try the next one
            return reader, writer

    async def on_front(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        back = await self.take_back()
        if back is None:
            writer.write(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            try:
                await writer.drain()
            finally:
                writer.close()
            return
        b_reader, b_writer = back
        try:
            b_writer.write(b"G")
            await b_writer.drain()
        except ConnectionError:
            writer.close()
            return
        await asyncio.gather(pipe(reader, b_writer), pipe(b_reader, writer))

    async def serve(self, front_port: int = FRONT_PORT, back_port: int = BACK_PORT, host: str = "0.0.0.0"):
        front = await asyncio.start_server(self.on_front, host, front_port)
        back = await asyncio.start_server(self.on_back, host, back_port)
        return front, back


async def main() -> None:
    relay = Relay(load_token())
    front, back = await relay.serve()
    print(f"relay up: front {FRONT_PORT}, back {BACK_PORT}", file=sys.stderr, flush=True)
    async with front, back:
        await asyncio.gather(front.serve_forever(), back.serve_forever())


if __name__ == "__main__":
    asyncio.run(main())
