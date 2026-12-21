/** Progress gate: block further tool calls until the agent has sent the user visible text. */
const DEFAULT_THRESHOLD_MS = 60_000

/** Per-agent silence state; `lastVisibleAt` resets on user input or visible assistant text. */
const states = new WeakMap()

function stateOf(agent) {
  let state = states.get(agent)
  if (state === undefined) {
    state = { lastVisibleAt: Date.now() }
    states.set(agent, state)
  }
  return state
}

/** Install the gate: after `thresholdMs` without visible output, deny the next top-level tool call. */
export function installProgressGate(ctx, thresholdMs = DEFAULT_THRESHOLD_MS) {
  ctx.on('agent/pre-step', ({ agent, messages }, next) => {
    const state = stateOf(agent)
    if (messages.some(message => message.source && message.source.kind === 'user')) {
      state.lastVisibleAt = Date.now()
    }
    return next()
  })
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame.type !== 'chunk') return
    const chunk = frame.chunk
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.trim() !== '') {
      stateOf(agent).lastVisibleAt = Date.now()
    }
  })
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!exec.agent || exec.parent !== undefined) return next()
    const depth = exec.agent.session && exec.agent.session.header && exec.agent.session.header.delegationDepth
    if (typeof depth === 'number' && depth > 0) return next()
    const state = stateOf(exec.agent)
    const silenceMs = Date.now() - state.lastVisibleAt
    if (silenceMs < thresholdMs) return next()
    const seconds = Math.round(silenceMs / 1000)
    return {
      kind: 'deny',
      reason: `你已经 ${seconds} 秒没有给用户发出可见文字回复了，工具调用被拦截。现在必须先输出一条给用户看的文字消息（说明正在做什么、已经查到什么、下一步做什么），不能再调用任何工具；发出文字后工具才会恢复。`,
    }
  })
}