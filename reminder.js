/** Progress and deadline gates: silent tool calls need visible text, and each user message has one shared 5-minute budget. */
import { randomUUID } from 'node:crypto'

const PROGRESS_LIMIT_MS = 60_000
const DEADLINE_MS = 5 * 60_000
const TIMEOUT_REASON = '本轮已超过 5 分钟时限，判定失败并中止'

/** Always-on gates enforced in hooks; not toggleable from the settings rule list. */
export const GATES = [
  { id: 'progress-60s', title: '60 秒没有可见文字就拦截', description: '主会话超过 60 秒没给用户发可见文字，下一次工具调用直接拒绝，必须先发进度文字。' },
  { id: 'deadline-5m', title: '每条用户消息 5 分钟总时限', description: '从用户消息到达开始计时，主会话和所有子代理共用一个截止时间；超时判定失败并写入超时说明，但不打断已经发起的命令，等它跑完再拦住后续步骤。' },
  { id: 'subagent-pending', title: '子代理未完成不能提前收尾', description: '还有运行中的子代理时主会话想结束回合，会被送回提醒，要求等子代理完成并核实结果。' },
  { id: 'subagent-cap', title: '同时最多 4 个子代理', description: 'profile 的 maxActiveSubagents 限制为 4；除非用户主动要求调高。' },
]

/** Root-session id -> { lastVisibleAt, deadlineAt, timer, expiredAt, lastUserId }. */
const budgets = new Map()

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

function stateOf(ctx, agent) {
  const rootId = rootIdOf(ctx, agent)
  let state = budgets.get(rootId)
  if (state === undefined) {
    state = { lastVisibleAt: Date.now(), deadlineAt: 0, timer: undefined, expiredAt: 0, lastUserId: '' }
    budgets.set(rootId, state)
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

function expire(ctx, rootId) {
  const state = budgets.get(rootId)
  if (!state || state.expiredAt > 0) return
  state.deadlineAt = 0
  state.expiredAt = Date.now()
  if (state.timer !== undefined) {
    clearTimeout(state.timer)
    state.timer = undefined
  }
  // Never cancel here: an already-dispatched command may still be running. Mark the round failed,
  // let the in-flight tool finish, and let the next pre-step/pre-execute stop further work.
  const root = service(ctx, 'agents')?.get(rootId) ?? service(ctx, 'sessions')?.get(rootId)
  const session = root && root.session ? root.session : root
  if (session && typeof session.append === 'function') {
    try { session.append('user/message', notice(TIMEOUT_REASON), { surfaceOp: 'append' }) } catch {}
  }
}

function armDeadline(ctx, rootId, state) {
  if (state.timer !== undefined) clearTimeout(state.timer)
  const remaining = Math.max(0, state.deadlineAt - Date.now())
  state.timer = setTimeout(() => expire(ctx, rootId), remaining)
  if (typeof state.timer.unref === 'function') state.timer.unref()
}

function startBudget(ctx, agent, budgetMs, messageId = '') {
  const rootId = idOf(agent)
  let state = budgets.get(rootId)
  if (state === undefined) {
    state = { lastVisibleAt: Date.now(), deadlineAt: 0, timer: undefined, expiredAt: 0, lastUserId: '' }
    budgets.set(rootId, state)
  }
  state.deadlineAt = Date.now() + budgetMs
  state.lastVisibleAt = Date.now()
  state.expiredAt = 0
  state.lastUserId = messageId
  armDeadline(ctx, rootId, state)
}

/** Install progress, shared-deadline, and premature-finish gates. */
export function installProgressGate(ctx, progressLimitMs = PROGRESS_LIMIT_MS, deadlineMs = DEADLINE_MS) {
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const state of budgets.values()) if (state.timer !== undefined) clearTimeout(state.timer)
      budgets.clear()
    })
  }
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    if (!agent || isSubagent(agent)) return
    if (!message || !message.source || message.source.kind !== 'user') return
    startBudget(ctx, agent, deadlineMs, message.id ?? '')
  })
  ctx.on('agent/pre-step', ({ agent, messages }, next) => {
    const state = stateOf(ctx, agent)
    const human = messages.find(message => message && message.source && message.source.kind === 'user')
    const humanId = human ? human.id ?? '' : ''
    const freshUser = humanId !== '' ? state.lastUserId !== humanId : state.deadlineAt === 0 && state.expiredAt === 0
    // Only a new user message resets the budget; the same message repeated across steps must not revive an expired round.
    if (human && !isSubagent(agent) && freshUser) startBudget(ctx, agent, deadlineMs, humanId)
    if (state.expiredAt > 0) return Promise.resolve({ kind: 'reject' })
    if (human && !isSubagent(agent)) state.lastVisibleAt = Date.now()
    return next()
  })
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (!agent || isSubagent(agent) || frame.type !== 'chunk') return
    const chunk = frame.chunk
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.trim() !== '') {
      stateOf(ctx, agent).lastVisibleAt = Date.now()
    }
  })
  ctx.on('agent/turn-stopping', ({ agent }) => {
    if (!agent || isSubagent(agent)) return
    const state = stateOf(ctx, agent)
    if (state.expiredAt > 0) return
    const running = treeAgents(ctx, idOf(agent)).filter(item => item !== agent && item.status === 'running').length
    if (running > 0) {
      try { agent.steer(notice(`还有 ${running} 个子代理在运行，本轮不能现在结束；等它们完成并核实结果后再答复。5 分钟总时限仍在计时。`)) } catch {}
    }
  })
  ctx.on('session/event', (session, event) => {
    if (!session || !event || event.type !== 'turn/end') return
    const state = budgets.get(session.id)
    if (state === undefined) return
    if (treeAgents(ctx, session.id).some(agent => agent.status === 'running')) return
    if (state.timer !== undefined) clearTimeout(state.timer)
    budgets.delete(session.id)
  })
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!exec.agent || exec.parent !== undefined) return next()
    const state = stateOf(ctx, exec.agent)
    if (state.expiredAt > 0) {
      return { kind: 'deny', reason: `${TIMEOUT_REASON}。不要再调用任何工具，直接说明本轮超时失败。` }
    }
    if (state.deadlineAt > 0 && Date.now() >= state.deadlineAt) {
      expire(ctx, rootIdOf(ctx, exec.agent))
      return { kind: 'deny', reason: `${TIMEOUT_REASON}。本轮判定失败，立即停止。` }
    }
    if (isSubagent(exec.agent)) return next()
    const silenceMs = Date.now() - state.lastVisibleAt
    if (silenceMs < progressLimitMs) return next()
    const seconds = Math.round(silenceMs / 1000)
    return {
      kind: 'deny',
      reason: `你已经 ${seconds} 秒没有给用户发出可见文字回复了，工具调用被拦截。现在必须先输出一条给用户看的文字消息（说明正在做什么、已经查到什么、下一步做什么），不能再调用任何工具；发出文字后工具才会恢复。`,
    }
  })
}