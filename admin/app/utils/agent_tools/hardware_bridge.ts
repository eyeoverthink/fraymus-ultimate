/**
 * Fraymus Ultimate (agent tools, stage 4): hardware_bridge, MQTT and serial, reporting only what is really there.
 *
 *  - detect: is an MQTT broker reachable at MQTT_URL (a real MQTT CONNECT / CONNACK, not just an open port), and
 *    which serial devices this container can see (/dev/ttyUSB*, /dev/ttyACM*, plus SERIAL_DEVICES).
 *  - mqtt_publish: QoS 0 publish, only under the topic prefixes in MQTT_PUBLISH_PREFIXES (default "nomad/").
 *  - mqtt_subscribe: listen on a topic filter for up to 10 s and return what arrived (read only).
 *  - serial_list: the serial devices visible to NOMAD. Reading and writing a port needs a device passed through to
 *    the container; with none present the tool says so.
 *
 * A minimal MQTT 3.1.1 client (CONNECT, PUBLISH QoS 0, SUBSCRIBE, DISCONNECT); no new dependency.
 */
import net from 'node:net'
import { readdir } from 'node:fs/promises'
import type { ToolResult } from './agent_loop.js'
import { truncate } from './agent_loop.js'

export function encodeLength(n: number): Buffer {
  const out: number[] = []
  do {
    let b = n % 128
    n = Math.floor(n / 128)
    if (n > 0) b |= 0x80
    out.push(b)
  } while (n > 0)
  return Buffer.from(out)
}

const str = (s: string) => {
  const b = Buffer.from(s, 'utf8')
  const len = Buffer.alloc(2)
  len.writeUInt16BE(b.length)
  return Buffer.concat([len, b])
}

const packet = (type: number, body: Buffer) =>
  Buffer.concat([Buffer.from([type]), encodeLength(body.length), body])

export const mqttPackets = {
  connect: (clientId: string, keepAlive = 30) =>
    packet(
      0x10,
      Buffer.concat([
        str('MQTT'),
        Buffer.from([4, 0x02, keepAlive >> 8, keepAlive & 0xff]),
        str(clientId),
      ])
    ),
  publish: (topic: string, payload: string) =>
    packet(0x30, Buffer.concat([str(topic), Buffer.from(payload, 'utf8')])),
  subscribe: (id: number, filter: string) =>
    packet(0x82, Buffer.concat([Buffer.from([id >> 8, id & 0xff]), str(filter), Buffer.from([0])])),
  disconnect: () => Buffer.from([0xe0, 0x00]),
}

/** Pure: split complete MQTT packets off the front of a buffer. */
export function readPackets(buf: Buffer): {
  packets: Array<{ type: number; body: Buffer }>
  rest: Buffer
} {
  const packets: Array<{ type: number; body: Buffer }> = []
  let i = 0
  while (i + 2 <= buf.length) {
    let mult = 1
    let len = 0
    let j = i + 1
    let done = false
    while (j < buf.length && j < i + 5) {
      const b = buf[j++]
      len += (b & 0x7f) * mult
      mult *= 128
      if (!(b & 0x80)) {
        done = true
        break
      }
    }
    if (!done || j + len > buf.length) break
    packets.push({ type: buf[i], body: buf.subarray(j, j + len) })
    i = j + len
  }
  return { packets, rest: buf.subarray(i) }
}

export function parseMqttUrl(url: string | undefined): { host: string; port: number } | null {
  if (!url) return null
  try {
    const u = new URL(url)
    if (u.protocol !== 'mqtt:' && u.protocol !== 'tcp:') return null
    return { host: u.hostname, port: Number(u.port) || 1883 }
  } catch {
    return null
  }
}

type Session = {
  send: (b: Buffer) => void
  next: (type: number, timeoutMs: number) => Promise<Buffer | null>
  onPublish: (fn: (topic: string, payload: string) => void) => void
  close: () => void
}

async function mqttSession(
  target: { host: string; port: number },
  timeoutMs: number
): Promise<Session> {
  const sock = net.connect(target.port, target.host)
  sock.setTimeout(timeoutMs)
  let buf = Buffer.alloc(0)
  const waiting: Array<{ type: number; resolve: (b: Buffer | null) => void }> = []
  let publishFn: ((t: string, p: string) => void) | null = null
  sock.on('data', (d) => {
    const r = readPackets(Buffer.concat([buf, d]))
    buf = Buffer.from(r.rest)
    for (const p of r.packets) {
      const kind = p.type & 0xf0
      if (kind === 0x30) {
        const tl = p.body.readUInt16BE(0)
        const topic = p.body.subarray(2, 2 + tl).toString('utf8')
        const qos = (p.type >> 1) & 3
        publishFn?.(topic, p.body.subarray(2 + tl + (qos ? 2 : 0)).toString('utf8'))
        continue
      }
      const w = waiting.findIndex((x) => x.type === kind)
      if (w >= 0) waiting.splice(w, 1)[0].resolve(p.body)
    }
  })
  await new Promise<void>((resolve, reject) => {
    sock.once('connect', () => resolve())
    sock.once('error', reject)
    sock.once('timeout', () => reject(new Error(`no answer within ${timeoutMs} ms`)))
  })
  sock.on('error', () => undefined)
  return {
    send: (b) => sock.write(b),
    next: (type, ms) =>
      new Promise((resolve) => {
        const entry = { type, resolve }
        waiting.push(entry)
        setTimeout(() => {
          const k = waiting.indexOf(entry)
          if (k >= 0) {
            waiting.splice(k, 1)
            resolve(null)
          }
        }, ms)
      }),
    onPublish: (fn) => (publishFn = fn),
    close: () => {
      try {
        sock.write(mqttPackets.disconnect())
      } catch {}
      sock.destroy()
    },
  }
}

async function connected(
  target: { host: string; port: number },
  timeoutMs: number
): Promise<Session> {
  const s = await mqttSession(target, timeoutMs)
  s.send(mqttPackets.connect(`nomad-${Math.random().toString(36).slice(2, 10)}`))
  const ack = await s.next(0x20, timeoutMs)
  if (!ack) {
    s.close()
    throw new Error('no CONNACK (not an MQTT broker?)')
  }
  if (ack[1] !== 0) {
    s.close()
    throw new Error(`broker refused the connection (code ${ack[1]})`)
  }
  return s
}

export type BridgeDeps = {
  mqttUrl?: string
  publishPrefixes?: string[]
  serialDevices?: string[]
  listDev?: () => Promise<string[]>
  timeoutMs?: number
}

export async function listSerial(deps: BridgeDeps): Promise<string[]> {
  const names = await (deps.listDev ?? (() => readdir('/dev')))().catch(() => [] as string[])
  const found = names.filter((n) => /^tty(USB|ACM)\d+$/.test(n)).map((n) => `/dev/${n}`)
  return [...new Set([...found, ...(deps.serialDevices ?? []).filter(Boolean)])]
}

export async function detectHardware(deps: BridgeDeps) {
  const target = parseMqttUrl(deps.mqttUrl)
  let mqtt: Record<string, unknown>
  if (!target) {
    mqtt = {
      available: false,
      reason: deps.mqttUrl
        ? 'MQTT_URL is not an mqtt:// URL'
        : 'no MQTT broker configured (MQTT_URL unset)',
    }
  } else {
    const t = Date.now()
    try {
      const s = await connected(target, deps.timeoutMs ?? 3000)
      s.close()
      mqtt = { available: true, broker: `${target.host}:${target.port}`, ms: Date.now() - t }
    } catch (e) {
      mqtt = {
        available: false,
        broker: `${target.host}:${target.port}`,
        reason: (e as any)?.code ?? (e as Error).message,
      }
    }
  }
  const serial = await listSerial(deps)
  return {
    mqtt,
    serial: serial.length
      ? { available: true, devices: serial }
      : {
          available: false,
          reason: 'no serial devices visible to NOMAD (/dev/ttyUSB*, /dev/ttyACM*)',
        },
  }
}

const res = (ok: boolean, body: Record<string, unknown>, summary: string): ToolResult => ({
  ok,
  content: JSON.stringify(body),
  summary,
})

export async function hardwareBridge(
  args: Record<string, unknown>,
  deps: BridgeDeps
): Promise<ToolResult> {
  const action = String(args.action ?? 'detect')
  const timeoutMs = deps.timeoutMs ?? 3000
  if (action === 'detect') {
    const d = await detectHardware(deps)
    return res(
      true,
      d,
      `MQTT ${d.mqtt.available ? 'up' : 'none'}, serial ${d.serial.available ? (d.serial as any).devices.length : 0}`
    )
  }
  if (action === 'serial_list') {
    const devices = await listSerial(deps)
    return res(
      true,
      devices.length
        ? { devices }
        : {
            devices,
            note: 'No serial devices are visible to NOMAD. Say so; do not invent readings.',
          },
      `${devices.length} serial device(s)`
    )
  }
  if (action === 'mqtt_publish' || action === 'mqtt_subscribe') {
    const target = parseMqttUrl(deps.mqttUrl)
    if (!target)
      return res(
        false,
        {
          status: 'unavailable',
          message: 'No MQTT broker is configured. Tell the user; nothing was sent or read.',
        },
        'no MQTT broker'
      )
    const topic = String(args.topic ?? '').trim()
    if (!topic || topic.length > 200)
      return res(
        false,
        { status: 'error', message: 'topic is required (max 200 characters)' },
        'no topic'
      )
    if (action === 'mqtt_publish') {
      const prefixes = deps.publishPrefixes?.length ? deps.publishPrefixes : ['nomad/']
      if (/[#+]/.test(topic) || !prefixes.some((p) => topic.startsWith(p))) {
        return res(
          false,
          {
            status: 'refused',
            message: `Publishing is only allowed under: ${prefixes.join(', ')}`,
          },
          'topic not allowed'
        )
      }
      const payload = truncate(String(args.payload ?? ''), 4000)
      try {
        const s = await connected(target, timeoutMs)
        s.send(mqttPackets.publish(topic, payload))
        await new Promise((r) => setTimeout(r, 50))
        s.close()
        return res(
          true,
          { status: 'ok', topic, bytes: Buffer.byteLength(payload), qos: 0 },
          `published to ${topic}`
        )
      } catch (e) {
        return res(
          false,
          {
            status: 'unavailable',
            message: `MQTT broker not reachable: ${(e as any)?.code ?? (e as Error).message}. Nothing was sent.`,
          },
          'MQTT unavailable'
        )
      }
    }
    const waitMs = Math.min(10_000, Math.max(200, Number(args.wait_ms) || 3000))
    const max = Math.min(20, Math.max(1, Number(args.max_messages) || 10))
    try {
      const s = await connected(target, timeoutMs)
      const got: Array<{ topic: string; payload: string }> = []
      s.onPublish((t, p) => got.length < max && got.push({ topic: t, payload: truncate(p, 500) }))
      s.send(mqttPackets.subscribe(1, topic))
      const ack = await s.next(0x90, timeoutMs)
      if (!ack || ack[2] === 0x80) {
        s.close()
        return res(
          false,
          { status: 'error', message: 'the broker refused the subscription' },
          'subscribe refused'
        )
      }
      const until = Date.now() + waitMs
      while (Date.now() < until && got.length < max) await new Promise((r) => setTimeout(r, 50))
      s.close()
      return res(
        true,
        { status: 'ok', topic, waited_ms: waitMs, messages: got },
        `${got.length} message(s) on ${topic}`
      )
    } catch (e) {
      return res(
        false,
        {
          status: 'unavailable',
          message: `MQTT broker not reachable: ${(e as any)?.code ?? (e as Error).message}.`,
        },
        'MQTT unavailable'
      )
    }
  }
  return res(
    false,
    {
      status: 'error',
      message: 'action must be detect, serial_list, mqtt_publish or mqtt_subscribe',
    },
    'bad action'
  )
}
