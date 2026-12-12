"""Relay + agent end to end on local sockets: a fake ComfyUI, the relay, and the Windows agent's slot loop."""
import asyncio
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import relay  # noqa: E402
import windows_agent  # noqa: E402

TOKEN = b"t" * 40


async def fake_comfy(reader, writer):
    await reader.readuntil(b"\r\n\r\n")
    body = b'{"system":{"comfyui_version":"test"}}'
    writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(body) + body)
    await writer.drain()
    writer.close()


async def http_get(port):
    r, w = await asyncio.open_connection("127.0.0.1", port)
    w.write(b"GET /system_stats HTTP/1.1\r\nHost: x\r\n\r\n")
    await w.drain()
    data = await asyncio.wait_for(r.read(), 5)
    w.close()
    return data


class RelayTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.comfy = await asyncio.start_server(fake_comfy, "127.0.0.1", 0)
        self.comfy_port = self.comfy.sockets[0].getsockname()[1]
        self.relay = relay.Relay(TOKEN, wait_s=1.0)
        self.front, self.back = await self.relay.serve(0, 0, "127.0.0.1")
        self.front_port = self.front.sockets[0].getsockname()[1]
        self.back_port = self.back.sockets[0].getsockname()[1]
        self.tasks = []

    async def asyncTearDown(self):
        for t in self.tasks:
            t.cancel()
        for s in (self.comfy, self.front, self.back):
            s.close()

    def agent(self, token=TOKEN, n=2):
        for _ in range(n):
            self.tasks.append(asyncio.ensure_future(windows_agent.slot_loop(
                token, ("127.0.0.1", self.back_port), ("127.0.0.1", self.comfy_port))))

    async def test_request_reaches_comfy_through_the_tunnel(self):
        self.agent()
        await asyncio.sleep(0.2)
        for _ in range(3):  # slots are replaced after each use
            data = await http_get(self.front_port)
            self.assertIn(b"200 OK", data)
            self.assertIn(b"comfyui_version", data)
            await asyncio.sleep(0.1)

    async def test_no_agent_means_503(self):
        data = await http_get(self.front_port)
        self.assertIn(b"503", data)

    async def test_wrong_token_is_refused(self):
        self.agent(token=b"x" * 40, n=1)
        await asyncio.sleep(0.2)
        self.assertEqual(self.relay.idle.qsize(), 0)
        data = await http_get(self.front_port)
        self.assertIn(b"503", data)

    async def test_comfy_down_means_502(self):
        self.comfy.close()
        await self.comfy.wait_closed()
        self.agent(n=1)
        await asyncio.sleep(0.2)
        data = await http_get(self.front_port)
        self.assertIn(b"502", data)


if __name__ == "__main__":
    unittest.main()
