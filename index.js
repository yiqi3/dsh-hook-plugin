/** Host half of rule-guard: enforces configured rules before tool calls and serves the settings API. */
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_RULES, evaluateRules, readRulesFile, resolveCwd, RULES_PATH, statMtime, validateRules } from './rules.js'
import { GATES, installProgressGate, installWikiFirstGate } from './reminder.js'

export const name = 'rule-guard'
export const inject = ['webServer', 'workingDirectory']

const STATE_PATH = join(homedir(), '.dsh', 'rule-guard.json')
const MAX_HITS = 80
const MAX_BODY_BYTES = 64 * 1024

function loadEnabled() {
  try {
    const raw = JSON.parse(readFileSync(STATE_PATH, 'utf8'))
    return raw && typeof raw === 'object' && raw.enabled && typeof raw.enabled === 'object' ? raw.enabled : {}
  } catch {
    return {}
  }
}

function saveJson(path, value) {
  const tmp = `${path}.tmp-${process.pid}`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  renameSync(tmp, path)
}

function sendJson(response, status, payload) {
  response.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(payload))
}

function sameOrigin(request) {
  const origin = request.headers.origin
  const host = request.headers.host
  if (origin === undefined || host === undefined) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

async function readJsonBody(request, capBytes) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > capBytes) throw new Error('request body too large')
    chunks.push(buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function writeRulesText(text) {
  let raw
  try { raw = JSON.parse(text) } catch (error) { return { ok: false, error: `JSON 解析失败：${error.message}` } }
  const { rules, errors } = validateRules(raw)
  if (errors.length > 0) return { ok: false, error: errors.join('；') }
  if (rules.length === 0) return { ok: false, error: '至少需要一条规则' }
  saveJson(RULES_PATH, { version: 1, rules: raw.rules })
  return { ok: true, count: rules.length }
}

export function apply(ctx) {
  installWikiFirstGate(ctx)
  installProgressGate(ctx)
  let enabled = loadEnabled()
  let cache = readRulesFile()
  const hits = []
  const record = (rule, exec, reason) => {
    hits.push({ at: new Date().toISOString(), ruleId: rule.id, title: rule.title, tool: exec.name, action: rule.action, reason })
    if (hits.length > MAX_HITS) hits.splice(0, hits.length - MAX_HITS)
  }
  const currentRules = () => {
    const mtime = statMtime()
    if (mtime !== cache.mtimeMs) cache = readRulesFile()
    return cache
  }
  const statePayload = () => {
    const data = currentRules()
    return {
      rules: data.rules.map(rule => ({
        id: rule.id,
        title: rule.title,
        description: rule.description,
        action: rule.action,
        reason: rule.reason,
        match: rule.match,
        enabled: enabled[rule.id] !== false,
      })),
      gates: GATES,
      errors: data.errors,
      hits,
      path: RULES_PATH,
      source: JSON.stringify({ version: 1, rules: data.rules }, null, 2),
    }
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    const { rules } = currentRules()
    if (rules.length === 0) return next()
    const hit = evaluateRules(rules.filter(rule => enabled[rule.id] !== false), exec, resolveCwd(ctx, exec))
    if (hit === null) return next()
    record(hit.rule, exec, hit.reason)
    const decision = { kind: hit.rule.action, reason: hit.reason }
    if (hit.rule.action === 'ask') decision.displayReason = { en: 'Rule guard: user confirmation required.', zh: hit.reason }
    return decision
  })

  ctx.inject(['webServer'], host => {
    host.effect(() => host.webServer.register({
      kind: 'exact',
      path: '/rule-guard/state',
      handler: (request, response) => {
        if (request.method !== 'GET') { response.writeHead(405, { allow: 'GET' }); response.end(); return }
        sendJson(response, 200, statePayload())
      },
    }))
    host.effect(() => host.webServer.register({
      kind: 'exact',
      path: '/rule-guard/toggle',
      handler: async (request, response) => {
        if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); response.end(); return }
        if (!sameOrigin(request)) { response.writeHead(403); response.end(); return }
        let body
        try { body = await readJsonBody(request, MAX_BODY_BYTES) } catch { sendJson(response, 400, { error: 'invalid JSON body' }); return }
        const id = body && typeof body.id === 'string' ? body.id : ''
        const exists = currentRules().rules.some(rule => rule.id === id)
        if (!exists || typeof body.enabled !== 'boolean') { sendJson(response, 400, { error: 'unknown rule or invalid enabled flag' }); return }
        enabled = { ...enabled, [id]: body.enabled }
        saveJson(STATE_PATH, { enabled })
        sendJson(response, 200, { ok: true, id, enabled: body.enabled })
      },
    }))
    host.effect(() => host.webServer.register({
      kind: 'exact',
      path: '/rule-guard/action',
      handler: async (request, response) => {
        if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); response.end(); return }
        if (!sameOrigin(request)) { response.writeHead(403); response.end(); return }
        let body
        try { body = await readJsonBody(request, MAX_BODY_BYTES) } catch { sendJson(response, 400, { error: 'invalid JSON body' }); return }
        const id = body && typeof body.id === 'string' ? body.id : ''
        const action = body && body.action
        if (action !== 'deny' && action !== 'ask') { sendJson(response, 400, { error: 'action 只能是 deny 或 ask' }); return }
        let raw
        try { raw = JSON.parse(readFileSync(RULES_PATH, 'utf8')) } catch (error) { sendJson(response, 500, { error: `读取规则文件失败：${error.message}` }); return }
        const item = Array.isArray(raw.rules) ? raw.rules.find(rule => rule && rule.id === id) : undefined
        if (!item) { sendJson(response, 404, { error: 'unknown rule' }); return }
        item.action = action
        const { errors } = validateRules(raw)
        if (errors.length > 0) { sendJson(response, 400, { error: errors.join('；') }); return }
        saveJson(RULES_PATH, raw)
        cache = readRulesFile()
        sendJson(response, 200, statePayload())
      },
    }))
    host.effect(() => host.webServer.register({
      kind: 'exact',
      path: '/rule-guard/test',
      handler: async (request, response) => {
        if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); response.end(); return }
        if (!sameOrigin(request)) { response.writeHead(403); response.end(); return }
        let body
        try { body = await readJsonBody(request, MAX_BODY_BYTES) } catch { sendJson(response, 400, { error: 'invalid JSON body' }); return }
        const tool = body && typeof body.tool === 'string' && body.tool ? body.tool : 'bash'
        const command = body && typeof body.command === 'string' ? body.command : ''
        if (!command.trim()) { sendJson(response, 400, { error: '请填写要测试的命令' }); return }
        const cwd = body && typeof body.cwd === 'string' && body.cwd.startsWith('/') ? body.cwd : resolveCwd(ctx, { arguments: {} })
        const hit = evaluateRules(currentRules().rules.filter(rule => enabled[rule.id] !== false), { name: tool, arguments: { command, workdir: cwd } }, cwd)
        if (hit === null) { sendJson(response, 200, { blocked: false }); return }
        sendJson(response, 200, { blocked: true, id: hit.rule.id, title: hit.rule.title, action: hit.rule.action, reason: hit.reason })
      },
    }))
    host.effect(() => host.webServer.register({
      kind: 'exact',
      path: '/rule-guard/reset',
      handler: (request, response) => {
        if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); response.end(); return }
        if (!sameOrigin(request)) { response.writeHead(403); response.end(); return }
        saveJson(RULES_PATH, DEFAULT_RULES)
        enabled = {}
        saveJson(STATE_PATH, { enabled })
        cache = readRulesFile()
        sendJson(response, 200, statePayload())
      },
    }))
    host.effect(() => host.webServer.register({
      kind: 'exact',
      path: '/rule-guard/rules',
      handler: async (request, response) => {
        if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); response.end(); return }
        if (!sameOrigin(request)) { response.writeHead(403); response.end(); return }
        let body
        try { body = await readJsonBody(request, MAX_BODY_BYTES) } catch { sendJson(response, 400, { error: 'invalid JSON body' }); return }
        const text = body && typeof body.text === 'string' ? body.text : ''
        if (!text) { sendJson(response, 400, { error: '缺少 rules 文本' }); return }
        const result = writeRulesText(text)
        if (!result.ok) { sendJson(response, 400, { error: result.error }); return }
        cache = readRulesFile()
        sendJson(response, 200, statePayload())
      },
    }))
  })
}