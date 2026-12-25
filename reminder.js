/** Progress and deadline gates: silent tool calls need visible text, and each user message gets a renewable idle budget with a hard cap. */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { extname, isAbsolute, resolve } from 'node:path'

const PROGRESS_LIMIT_CALLS = 20
const IDLE_LIMIT_MS = 5 * 60_000
const HARD_LIMIT_MS = 20 * 60_000
const IDLE_REASON = '本轮已连续 5 分钟没有进展，判定失败并中止'
const HARD_REASON = '本轮已超过 20 分钟总时限，判定失败并中止'

/** Always-on gates enforced in hooks; not toggleable from the settings rule list. */
export const GATES = [
  { id: 'progress-calls', title: '连续 20 次工具调用没有可见文字就拦截', description: '主会话连续 20 次工具调用都没有给用户发出可见文字时，第 21 次工具调用直接拒绝，必须先发进度文字；发出文字后计数清零并继续当前任务；前 20 次命令会完整跑完，不打断。' },
  { id: 'deadline-idle', title: '5 分钟无进展判失败，有进展续期', description: '每条用户消息到达时开始计时；工具完成、模型推进或可见文字都算进展并续满 5 分钟。连续 5 分钟没有任何进展就判定失败并写入说明；有命令正在运行时不会判定，等命令跑完再算。' },
  { id: 'deadline-hard', title: '单条用户消息总硬顶 20 分钟', description: '无论进展如何，单条用户消息最多 20 分钟，到点判定失败并写入说明；同样不会打断正在运行的命令。主会话和所有子代理共用同一个计时。' },
  { id: 'subagent-pending', title: '子代理未完成不能提前收尾', description: '还有运行中的子代理时主会话想结束回合，会被送回提醒，要求等子代理完成并核实结果。' },
  { id: 'subagent-cap', title: '同时最多 4 个子代理', description: 'profile 的 maxActiveSubagents 限制为 4；除非用户主动要求调高。' },
  { id: 'wiki-first-call', title: '首次操作前先查知识库', description: '会话里第一次涉及代码的操作前必须先用 wiki 的 kb_* 工具查一次；编程模式下必须调用 kb_context 或 kb_graph（kb_project 只用于定位项目，不算完成）。查过一次后整个会话复用，不随轮次重置；需要新信息时再查一次。run_code、skill、ask_user_question、timeline_*、wiki 工具本身、读取 .git/repo-wiki-project-id 与文档/配置/规则/技能类文件的读写放行，子代理不拦。仓库没有 .git/repo-wiki-project-id 标识时不要求查库；连续拦 3 次仍未调 kb_* 才兜底放行，避免死循环。' },
]

/** Root-session id -> { lastVisibleAt, silentCalls, pendingResume, inFlight, deadlineAt, hardDeadlineAt, timer, expiredAt, expiredReason, lastUserId }. */
const budgets = new Map()
/** Root-session id -> { tried, denials }：知识库首查状态按会话保留，不随 turn/end 重置。 */
const wikiStates = new Map()

function service(ctx, name) {
  return (typeof ctx.get === 'function' ? ctx.get(name) : undefined) ?? ctx[name]
}

function headerOf(target) {
  return target && target.session ? target.session.header : target && target.header
}

function idOf(target) {
  return target && target.session ? target.session.id : target && target.id
}

function isSubagent(agent) {
  const header = headerOf(agent)
  return Boolean(header && (header.origin === 'subagent' || header.delegationDepth > 0))
}

/** Resolve the agent's preset id the same way coding-guard does. */
function presetOfAgent(ctx, agent) {
  try {
    const composed = service(ctx, 'agentPresets')?.composedPreset?.(agent.ctx)
    if (composed !== undefined) return composed
  } catch {
    // fall back to the session header below
  }
  return headerOf(agent)?.agentPreset
}

function rootIdOf(ctx, agent) {
  let current = agent
  const seen = new Set()
  while (current) {
    const id = idOf(current)
    if (!id || seen.has(id)) break
    seen.add(id)
    const parentId = headerOf(current) && headerOf(current).parentSession
    if (!parentId) break
    const parent = service(ctx, 'agents')?.get(parentId) ?? service(ctx, 'sessions')?.get(parentId)
    if (!parent) break
    current = parent
  }
  return idOf(current)
}

function newState() {
  return { lastVisibleAt: Date.now(), silentCalls: 0, pendingResume: false, inFlight: 0, deadlineAt: 0, hardDeadlineAt: 0, timer: undefined, expiredAt: 0, expiredReason: '', lastUserId: '' }
}

function stateOf(ctx, agent) {
  const rootId = rootIdOf(ctx, agent)
  let state = budgets.get(rootId)
  if (state === undefined) {
    state = newState()
    budgets.set(rootId, state)
  }
  return state
}

function wikiStateOf(ctx, agent) {
  const rootId = rootIdOf(ctx, agent)
  let state = wikiStates.get(rootId)
  if (state === undefined) {
    state = { tried: false, denials: 0 }
    wikiStates.set(rootId, state)
  }
  return state
}

function notice(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'rule-guard', form: 'notice', summary: text },
  }
}

function treeAgents(ctx, rootId) {
  const agents = service(ctx, 'agents')
  if (!agents || typeof agents.list !== 'function') return []
  return agents.list().filter(agent => rootIdOf(ctx, agent) === rootId)
}

function expire(ctx, rootId, reason) {
  const state = budgets.get(rootId)
  if (!state || state.expiredAt > 0) return
  state.deadlineAt = 0
  state.hardDeadlineAt = 0
  state.expiredAt = Date.now()
  state.expiredReason = reason
  if (state.timer !== undefined) {
    clearTimeout(state.timer)
    state.timer = undefined
  }
  // Never cancel here: an already-dispatched command may still be running. Mark the round failed,
  // let the in-flight tool finish, and let the next pre-step/pre-execute stop further work.
  const root = service(ctx, 'agents')?.get(rootId) ?? service(ctx, 'sessions')?.get(rootId)
  const session = root && root.session ? root.session : root
  if (session && typeof session.append === 'function') {
    try { session.append('user/message', notice(reason), { surfaceOp: 'append' }) } catch {}
  }
}

function armDeadline(ctx, rootId, state) {
  if (state.timer !== undefined) clearTimeout(state.timer)
  const target = state.hardDeadlineAt > 0 ? Math.min(state.deadlineAt || Infinity, state.hardDeadlineAt) : state.deadlineAt
  const remaining = Math.max(0, target - Date.now())
  state.timer = setTimeout(() => {
    const now = Date.now()
    // A running command is real work; do not fail the round while one is in flight.
    // post-execute will renew the window when it finishes (or expire then if the hard cap passed).
    if (state.inFlight > 0) return
    if (state.hardDeadlineAt > 0 && now >= state.hardDeadlineAt) expire(ctx, rootId, HARD_REASON)
    else if (state.deadlineAt > 0 && now >= state.deadlineAt) expire(ctx, rootId, IDLE_REASON)
    else armDeadline(ctx, rootId, state)
  }, remaining)
  if (typeof state.timer.unref === 'function') state.timer.unref()
}

function startBudget(ctx, agent, idleMs, hardMs, messageId = '') {
  const rootId = idOf(agent)
  const state = budgets.get(rootId) ?? newState()
  budgets.set(rootId, state)
  const now = Date.now()
  state.deadlineAt = now + idleMs
  state.hardDeadlineAt = now + hardMs
  state.lastVisibleAt = now
  state.silentCalls = 0
  state.pendingResume = false
  state.inFlight = 0
  state.expiredAt = 0
  state.expiredReason = ''
  state.lastUserId = messageId
  armDeadline(ctx, rootId, state)
}

/** Progress anywhere in the tree renews the idle window; it can never pass the hard cap. */
function renew(ctx, rootId, idleMs) {
  const state = budgets.get(rootId)
  if (!state || state.expiredAt > 0) return
  const now = Date.now()
  if (state.hardDeadlineAt > 0 && now >= state.hardDeadlineAt) { expire(ctx, rootId, HARD_REASON); return }
  state.deadlineAt = state.hardDeadlineAt > 0 ? Math.min(now + idleMs, state.hardDeadlineAt) : now + idleMs
  armDeadline(ctx, rootId, state)
}


const WIKI_ALLOW_PREFIXES = ['timeline_']
const WIKI_ALLOW_TOOLS = new Set(['skill', 'ask_user_question', 'run_code', 'cua_run_code'])

/** 放行不需要先查知识库的工具：执行入口、技能加载、提问与任务计划，以及 wiki 工具本身。 */
function wikiGateAllows(name) {
  if (name.startsWith('mcp__wiki__')) return true
  if (WIKI_ALLOW_TOOLS.has(name)) return true
  return WIKI_ALLOW_PREFIXES.some(prefix => name.startsWith(prefix))
}

/** 读项目标识文件是查知识库的准备步骤，直接放行，避免“提示先读、read 又被拦”的死循环。 */
function isWikiMarkerRead(exec) {
  if (exec.name !== 'read') return false
  const args = exec.arguments
  const raw = args && typeof args === 'object' ? args.file_path : ''
  if (typeof raw !== 'string' || raw.trim() === '') return false
  const filePath = raw.replace(/\\/g, '/')
  return filePath.split('/').pop() === 'repo-wiki-project-id' && (filePath.startsWith('.git/') || filePath.includes('/.git/'))
}

/** 本次工具调用实际使用的目录：优先工具参数里的绝对 workdir，否则会话工作目录。 */
function execCwd(ctx, exec) {
  let cwd = ''
  try {
    const workingDirectory = service(ctx, 'workingDirectory')
    cwd = workingDirectory && typeof workingDirectory.get === 'function' ? workingDirectory.get(exec.agent.session) : process.cwd()
  } catch {
    cwd = process.cwd()
  }
  if (exec.arguments && typeof exec.arguments === 'object' && typeof exec.arguments.workdir === 'string' && exec.arguments.workdir.startsWith('/')) cwd = exec.arguments.workdir
  if (typeof cwd !== 'string' || cwd === '') cwd = process.cwd()
  return cwd
}

/** 当前目录是否已在 Git 仓库内；无仓库时先让 git-init-missing 规则强制初始化，不拦成查知识库。 */
function cwdInGitWorkTree(ctx, exec) {
  const result = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: execCwd(ctx, exec), encoding: 'utf8', timeout: 2000 })
  return result.status === 0 && result.stdout.trim() === 'true'
}

/** 仓库是否已登记知识库项目标识（.git/repo-wiki-project-id）；未登记不要求查库。 */
function repoHasWikiProjectId(ctx, exec) {
  const cwd = execCwd(ctx, exec)
  const result = spawnSync('git', ['rev-parse', '--git-path', 'repo-wiki-project-id'], { cwd, encoding: 'utf8', timeout: 2000 })
  if (result.status !== 0) return false
  const found = result.stdout.trim()
  if (found === '') return false
  return existsSync(isAbsolute(found) ? found : resolve(cwd, found))
}

/** wiki 知识库 MCP 是否可用：没有配置或未连接时放行，避免提示模型去调不存在的工具。 */
function wikiToolsAvailable(ctx, agent) {
  // 连接器插件动态挂载的 wiki 不进入 mcpManager.list()（那是 profile 静态配置名单），
  // 先读 Host 工具注册表里实际存在的 mcp__wiki__* 名称；有就算可用，避免误判后直接放行。
  const tools = service(ctx, 'tools')
  try {
    if (tools && typeof tools.getAll === 'function') {
      const definitions = tools.getAll(agent)
      if (Array.isArray(definitions) && definitions.some((item) => typeof item?.name === 'string' && item.name.startsWith('mcp__wiki__'))) return true
    }
  } catch {
    // 注册表读取失败时退回旧判断，不因读取错误中断工具调用。
  }
  const manager = service(ctx, 'mcpManager')
  if (!manager || typeof manager.list !== 'function') return true
  let servers
  try {
    servers = manager.list()
  } catch {
    return true
  }
  if (!Array.isArray(servers)) return true
  const wiki = servers.find(server => server && server.name === 'wiki')
  return Boolean(wiki && wiki.status && wiki.status.state === 'connected')
}

const NON_CODE_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.rst', '.yml', '.yaml', '.toml', '.ini', '.conf'])

/** 文档、规则、技能等非代码文件路径判定。 */
function isNonCodePath(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return false
  const filePath = raw.replace(/\\/g, '/')
  const base = filePath.split('/').pop() || ''
  if (/\.rules\.json$|^rules(?:\.template)?\.json$/i.test(base)) return true
  if (filePath.includes('/skills/') || filePath.startsWith('skills/')) return true
  return NON_CODE_EXTENSIONS.has(extname(base).toLowerCase())
}

/** 读写/补丁目标都是非代码文件时放行，不强制先查知识库。 */
function isNonCodeFileOp(exec) {
  const args = exec.arguments
  if (exec.name === 'apply_patch') {
    const patch = args && typeof args === 'object' ? args.patch ?? args.input ?? '' : ''
    if (typeof patch !== 'string' || patch.trim() === '') return false
    const files = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(match => match[1].trim())
    return files.length > 0 && files.every(isNonCodePath)
  }
  if (!['read', 'write', 'edit'].includes(exec.name)) return false
  return Boolean(args && typeof args === 'object' && isNonCodePath(args.file_path))
}

/** 安装「首次涉及代码前先用知识库」闸门：根调用与 PTC 内部调用都检查，子代理不拦。 */
export function installWikiFirstGate(ctx) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!exec.agent || isSubagent(exec.agent)) return next()
    if (stateOf(ctx, exec.agent).expiredAt > 0) return next()
    const wiki = wikiStateOf(ctx, exec.agent)
    if (wiki.tried) return next()
    if (!cwdInGitWorkTree(ctx, exec)) return next()
    const coding = presetOfAgent(ctx, exec.agent) === 'coding'
    if (exec.name.startsWith('mcp__wiki__')) {
      if (!coding || exec.name === 'mcp__wiki__kb_context' || exec.name === 'mcp__wiki__kb_graph') wiki.tried = true
      return next()
    }
    if (wikiGateAllows(exec.name)) return next()
    // 读 .git/repo-wiki-project-id 是下一步调 kb_context 的准备，放行但不标记已查。
    if (isWikiMarkerRead(exec)) return next()
    if (isNonCodeFileOp(exec)) return next()
    if (!repoHasWikiProjectId(ctx, exec)) {
      wiki.tried = true
      return next()
    }
    // 知识库不可用时直接放行；可用时必须真调过 kb_* 才放行。
    if (!wikiToolsAvailable(ctx, exec.agent)) {
      wiki.tried = true
      return next()
    }
    // PTC 下 kb_* 是程序内绑定的工具，顶层工具列表里不一定看得到；
    // 连续拦 3 次仍没调就放行，避免死锁，但不会拦一次就放行。
    if (wiki.denials >= 3) {
      wiki.tried = true
      return next()
    }
    wiki.denials += 1
    return {
      kind: 'deny',
      reason: (coding
        ? '编程模式先查知识库：首次涉及代码前先用 kb_context（理解功能、定位代码）或 kb_graph（调用链、依赖、改动影响面）查一次；本会话查过且已知所需信息后不必再调，文档/配置/规则/技能类改动不需要查。不要急着直接 grep 或大范围搜索：'
        : '首次操作前先用知识库：按当前任务自行选择合适的 kb_* 工具查一次；本会话查过且已知所需信息后不必再调，文档/配置/规则/技能类改动不需要查，不要急着直接 grep 或大范围搜索：')
        + (coding
          ? `理解代码/定位问题用 kb_context；查调用链、依赖或改动影响面用 kb_graph；看 Git 变更影响用 kb_changes；收尾用 kb_session_close；维护一致性用 kb_maintenance。本次 ${exec.name} 已拦截。`
          : `理解代码/定位问题用 kb_context；查调用链、依赖或改动影响面用 kb_graph；确认项目或初始化用 kb_project（project_id 见仓库根的 .git/repo-wiki-project-id，读取该文件已放行）；看 Git 变更影响用 kb_changes；收尾用 kb_session_close；维护一致性用 kb_maintenance/其他。自己判断哪种能回答当前问题就用哪个，一次不够再换。本次 ${exec.name} 已拦截。`),
    }
  })
}
/** Install silent-call progress gate, renewable idle deadline, hard cap, and premature-finish gates. */
export function installProgressGate(ctx, progressLimitCalls = PROGRESS_LIMIT_CALLS, idleMs = IDLE_LIMIT_MS, hardMs = HARD_LIMIT_MS) {
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const state of budgets.values()) if (state.timer !== undefined) clearTimeout(state.timer)
      budgets.clear()
    })
  }
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    if (!agent || isSubagent(agent)) return
    if (!message || !message.source || message.source.kind !== 'user') return
    startBudget(ctx, agent, idleMs, hardMs, message.id ?? '')
  })
  ctx.on('agent/pre-step', ({ agent, messages }, next) => {
    const state = stateOf(ctx, agent)
    const human = messages.find(message => message && message.source && message.source.kind === 'user')
    const humanId = human ? human.id ?? '' : ''
    const freshUser = humanId !== '' ? state.lastUserId !== humanId : state.deadlineAt === 0 && state.expiredAt === 0
    // Only a new user message starts a new budget; the same message repeated across steps must not revive an expired round.
    if (human && !isSubagent(agent) && freshUser) startBudget(ctx, agent, idleMs, hardMs, humanId)
    if (state.expiredAt > 0) return Promise.resolve({ kind: 'reject' })
    renew(ctx, rootIdOf(ctx, agent), idleMs)
    if (human && !isSubagent(agent)) state.lastVisibleAt = Date.now()
    return next()
  })
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (!agent || isSubagent(agent) || frame.type !== 'chunk') return
    const chunk = frame.chunk
    // Any streamed output (text or reasoning) shows the model is making progress; only visible text resets the silent-call gate.
    if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
      renew(ctx, rootIdOf(ctx, agent), idleMs)
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.trim() !== '') {
        const state = stateOf(ctx, agent)
        state.lastVisibleAt = Date.now()
        state.silentCalls = 0
      }
    }
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    if (exec.agent && exec.parent === undefined) {
      const state = stateOf(ctx, exec.agent)
      state.inFlight = Math.max(0, state.inFlight - 1)
      state.silentCalls += 1
      // Completion is progress: renew first, then expire only if the hard cap has already passed.
      renew(ctx, rootIdOf(ctx, exec.agent), idleMs)
    }
    return next()
  })
  ctx.on('agent/turn-stopping', ({ agent }) => {
    if (!agent || isSubagent(agent)) return
    const state = stateOf(ctx, agent)
    if (state.expiredAt > 0) return
    if (state.pendingResume) {
      // A progress denial asked for visible text; once that text is out, the model must keep working
      // instead of treating the progress note as its final answer.
      state.pendingResume = false
      try { agent.steer(notice('进度已收到。请继续完成当前任务，给出最终结果；不需要等用户回复，也不必停下。')) } catch {}
      return
    }
    const running = treeAgents(ctx, idOf(agent)).filter(item => item !== agent && item.status === 'running').length
    if (running > 0) {
      try { agent.steer(notice(`还有 ${running} 个子代理在运行，本轮不能现在结束；等它们完成并核实结果后再答复。时限仍在计时。`)) } catch {}
    }
  })
  ctx.on('session/event', (session, event) => {
    if (!session || !event || event.type !== 'turn/end') return
    if (isSubagent(session)) return
    const rootId = idOf(session)
    const state = budgets.get(rootId)
    if (state === undefined) return
    // The root turn is over (the premature-finish gate already holds it until subagents finish);
    // a leftover timer here would append a stale timeout notice after the answer was delivered.
    if (state.timer !== undefined) clearTimeout(state.timer)
    budgets.delete(rootId)
  })
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!exec.agent || exec.parent !== undefined) return next()
    const state = stateOf(ctx, exec.agent)
    if (state.expiredAt > 0) {
      return { kind: 'deny', reason: `${state.expiredReason}。不要再调用任何工具，直接说明本轮超时失败。` }
    }
    const now = Date.now()
    if (state.hardDeadlineAt > 0 && now >= state.hardDeadlineAt) {
      expire(ctx, rootIdOf(ctx, exec.agent), HARD_REASON)
      return { kind: 'deny', reason: `${HARD_REASON}。本轮判定失败，立即停止。` }
    }
    if (state.deadlineAt > 0 && now >= state.deadlineAt) {
      expire(ctx, rootIdOf(ctx, exec.agent), IDLE_REASON)
      return { kind: 'deny', reason: `${IDLE_REASON}。本轮判定失败，立即停止。` }
    }
    if (!isSubagent(exec.agent) && state.silentCalls >= progressLimitCalls) {
      state.pendingResume = true
      return {
        kind: 'deny',
        reason: `你已经连续 ${state.silentCalls} 次工具调用没有给用户发出可见文字回复了，这次工具调用被拦截。现在必须先输出一条给用户看的文字消息（说明正在做什么、已经查到什么、下一步做什么），发完后立刻继续当前任务，不用等用户回复；发出文字后计数清零、工具恢复。`,
      }
    }
    state.pendingResume = false
    const decision = await next()
    if (decision && decision.kind === 'allow') state.inFlight += 1
    return decision
  })
}
