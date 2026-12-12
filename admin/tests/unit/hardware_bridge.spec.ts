/**
 * Fraymus Ultimate (stage 4): hardware_bridge reports what is really there (MQTT broker, serial devices).
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import {
  detectHardware,
  encodeLength,
  hardwareBridge,
  mqttPackets,
  parseMqttUrl,
  readPackets,
} from '../../app/utils/agent_tools/hardware_bridge.js'

/** A minimal broker: CONNACK, SUBACK, and every PUBLISH echoed to subscribers (topic match exact or '#'). */
async function fakeBroker() {
  const subs: Array<{ sock: net.Socket; filter: string }> = []
  const published: string[] = []
  const all: net.Socket[] = []
  const srv = net.createServer((sock) => {
    all.push(sock)
    let buf = Buffer.alloc(0)
    sock.on('error', () => undefined)
    sock.on('data', (d) => {
      const r = readPackets(Buffer.concat([buf, d]))
      buf = Buffer.from(r.rest)
      for (const p of r.packets) {
        const kind = p.type & 0xf0
        if (kind === 0x10) sock.write(Buffer.from([0x20, 2, 0, 0]))
        if (kind === 0x80) {
          const tl = p.body.readUInt16BE(2)
          subs.push({ sock, filter: p.body.subarray(4, 4 + tl).toString() })
          sock.write(Buffer.from([0x90, 3, p.body[0], p.body[1], 0]))
        }
        if (kind === 0x30) {
          const tl = p.body.readUInt16BE(0)
          const topic = p.body.subarray(2, 2 + tl).toString()
          published.push(topic)
          for (const s of subs)
            if (s.filter === '#' || s.filter === topic)
              s.sock.write(Buffer.from([0x30, ...encodeLength(p.body.length), ...p.body]))
        }
      }
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as AddressInfo).port
  return {
    url: `mqtt://127.0.0.1:${port}`,
    published,
    close: () =>
      new Promise<void>((r) => {
        for (const s of all) s.destroy()
        srv.close(() => r())
      }),
  }
}

test('packet encoding and parsing', () => {
  assert.deepEqual([...encodeLength(321)], [0xc1, 0x02])
  const c = mqttPackets.connect('id')
  assert.equal(c[0], 0x10)
  const { packets, rest } = readPackets(
    Buffer.concat([mqttPackets.publish('a/b', 'hi'), Buffer.from([0x30])])
  )
  assert.equal(packets.length, 1)
  assert.equal(rest.length, 1)
  assert.deepEqual(parseMqttUrl('mqtt://broker:1884'), { host: 'broker', port: 1884 })
  assert.equal(parseMqttUrl('http://x'), null)
})

test('nothing present: detect says so honestly', async () => {
  const d = await detectHardware({ listDev: async () => ['tty', 'ttyS0', 'null'] })
  assert.equal(d.mqtt.available, false)
  assert.match(String(d.mqtt.reason), /no MQTT broker configured/)
  assert.equal(d.serial.available, false)
  const r = await hardwareBridge({ action: 'mqtt_publish', topic: 'nomad/x' }, {})
  assert.equal(r.ok, false)
  assert.match(r.content, /nothing was sent/)
})

test('a configured broker that is down is reported, not assumed', async () => {
  const d = await detectHardware({
    mqttUrl: 'mqtt://127.0.0.1:9',
    listDev: async () => [],
    timeoutMs: 1000,
  })
  assert.equal(d.mqtt.available, false)
})

test('a port that is not MQTT is not reported as a broker', async () => {
  const conns: net.Socket[] = []
  const srv = net.createServer((s) => {
    conns.push(s)
    s.end('HTTP/1.1 400\r\n\r\n')
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  try {
    const d = await detectHardware({
      mqttUrl: `mqtt://127.0.0.1:${(srv.address() as AddressInfo).port}`,
      listDev: async () => [],
      timeoutMs: 500,
    })
    assert.equal(d.mqtt.available, false)
  } finally {
    for (const c of conns) c.destroy()
    await new Promise<void>((r) => srv.close(() => r()))
  }
})

test('serial devices are listed when present', async () => {
  const d = await detectHardware({ listDev: async () => ['ttyUSB0', 'ttyACM1', 'ttyS3'] })
  assert.deepEqual((d.serial as any).devices, ['/dev/ttyUSB0', '/dev/ttyACM1'])
})

test('with a broker: detect, publish (allowed prefix only), subscribe round trip', async () => {
  const b = await fakeBroker()
  try {
    const deps = { mqttUrl: b.url, listDev: async () => [] as string[] }
    assert.equal((await detectHardware(deps)).mqtt.available, true)
    const refused = await hardwareBridge(
      { action: 'mqtt_publish', topic: 'home/door/open', payload: '1' },
      deps
    )
    assert.equal(refused.ok, false)
    assert.ok(!b.published.includes('home/door/open'))
    const sub = hardwareBridge({ action: 'mqtt_subscribe', topic: '#', wait_ms: 800 }, deps)
    await new Promise((r) => setTimeout(r, 200))
    const pub = await hardwareBridge(
      { action: 'mqtt_publish', topic: 'nomad/test', payload: 'ping' },
      deps
    )
    assert.equal(pub.ok, true)
    const got = JSON.parse((await sub).content)
    assert.deepEqual(got.messages, [{ topic: 'nomad/test', payload: 'ping' }])
  } finally {
    await b.close()
  }
})
