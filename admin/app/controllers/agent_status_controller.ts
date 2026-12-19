/**
 * Fraymus Ultimate (agent tools, stage 4): what the stage-4 tools can reach right now. Read only.
 *   GET /api/agent/status          MCP servers (available or why not), Mender, shell setting, hardware detect
 *   GET /api/agent/shell-receipts  the last shell receipts and whether the sha256 chain is intact
 */
import type { HttpContext } from '@adonisjs/core/http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import KVStore from '#models/kv_store'
import { mcpDiscovery } from '../utils/agent_tools/registry.js'
import { menderStatus } from '../utils/agent_tools/mcp_client.js'
import { detectHardware } from '../utils/agent_tools/hardware_bridge.js'
import { receiptDir, verifyReceipts } from '../utils/agent_tools/run_shell.js'
import { denyUnlessOperator } from '../utils/fraymus_mirror/operator_auth.js'
import { creationPath } from '../utils/open_creation/path.js'

const list = (v?: string) =>
  (v ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

export default class AgentStatusController {
  async status({ request }: HttpContext) {
    const force = request.input('refresh') === '1'
    const [mcp, mender, runShell] = await Promise.all([
      mcpDiscovery(force),
      menderStatus(),
      KVStore.getValue('ai.runShell'),
    ])
    const hardwareEnabled = process.env.HARDWARE_BRIDGE === '1'
    return {
      mcp: {
        configFound: mcp.configFound,
        problems: mcp.problems,
        servers: mcp.servers,
        tools: mcp.tools.map((t) => t.qualified),
      },
      mender,
      runShell: {
        enabled: runShell === true,
        image: process.env.RUN_SHELL_IMAGE || 'python:3-slim',
      },
      hardware: hardwareEnabled
        ? {
            enabled: true,
            ...(await detectHardware({
              mqttUrl: process.env.MQTT_URL || undefined,
              serialDevices: list(process.env.SERIAL_DEVICES),
            })),
          }
        : { enabled: false },
    }
  }

  async shellReceipts(ctx: HttpContext) {
    if (creationPath() === 'host') {
      const denied = denyUnlessOperator(ctx)
      if (denied) return denied
    }
    const { request } = ctx
    const limit = Math.min(200, Math.max(1, Number(request.input('limit')) || 20))
    let lines: string[] = []
    try {
      const text = await readFile(path.join(receiptDir(), 'receipts.jsonl'), 'utf8')
      lines = text.split('\n').filter(Boolean)
    } catch {
      return { count: 0, chainIntact: true, receipts: [] }
    }
    const bad = verifyReceipts(lines)
    return {
      count: lines.length,
      chainIntact: bad === -1,
      firstBadLine: bad === -1 ? null : bad + 1,
      receipts: lines.slice(-limit).map((l) => {
        const r = JSON.parse(l)
        return {
          ts: r.ts,
          command: r.command,
          exit_code: r.exit_code,
          timed_out: r.timed_out,
          duration_ms: r.duration_ms,
          command_sha256: r.command_sha256,
          stdout_sha256: r.stdout_sha256,
          receipt_sha256: r.receipt_sha256,
        }
      }),
    }
  }
}
