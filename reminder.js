/** Read-only tool streak reminder: inject one progress line after N consecutive read-only calls. */
import { randomUUID } from 'node:crypto'

const READ_TOOLS = new Set([
  'read', 'read_image', 'glob', 'grep', 'cache_search', 'web_fetch', 'web_search',
  'kb_search', 'kb_read_knowledge', 'kb_memory_read', 'kb_graph_query', 'kb_stats',
  'kb_prepare', 'timeline_read', 'timeline_pull', 'list_agents', 'job_output', 'job_list',
  'research', 'domain_search', 'platform_search', 'video_search', 'weather', 'scholar_fulltext',
  'scholar_citations', 'advanced_search', 'multi_search',
])

const READ_ONLY_COMMAND = /^\s*(ls|cat|head|tail|sed\s+-n|grep|rg|find|pwd|wc|stat|file|du|df|which|command\s+-v|git\s+(log|status|diff|show|remote|branch|rev-parse)|echo|true)\b/
const WRITE_MARKER = /[>]|<<|\btee\b|\bsed\s+-i\b|\brm\b|\bmv\b|\bcp\b|\bmkdir\b|\btouch\b|\bchmod\b|\bchown\b|\bfind\b[^\n]*(?:-delete|-exec)|\bgit\s+(?:commit|push|pull|checkout|reset|add|merge|rebase)\b/

/** Whether a tool call only reads and makes no file changes. */
export function isReadOnlyCall(name, args) {
  if (READ_TOOLS.has(name)) return true
  if (name === 'bash' || name === 'pwsh') {
    const command = args && typeof args === 'object' && typeof args.command === 'string' ? args.command : ''
    if (!command || WRITE_MARKER.test(command)) return false
    return READ_ONLY_COMMAND.test(command)
  }
  return false
}

function progressReminder(count) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: `已连续 ${count} 次只读调用没有改动；用一行报进度：已查到什么、下一步做什么；有结论就停，不再复核。` }],
    source: { kind: 'rule-guard', form: 'notice', summary: `连续 ${count} 次只读调用` },
  })
}

/** Count consecutive read-only calls per agent; at every `threshold`, attach one progress line to the result. */
export function installReadOnlyReminder(ctx, threshold = 5) {
  const streaks = new WeakMap()
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (!exec.agent) return decision
    if (isReadOnlyCall(exec.name, exec.arguments)) {
      const state = streaks.get(exec.agent) ?? { count: 0, reported: 0 }
      state.count += 1
      streaks.set(exec.agent, state)
    } else if (exec.name !== 'run_code') {
      streaks.delete(exec.agent)
      return decision
    }
    const state = streaks.get(exec.agent)
    if (!state || exec.parent !== undefined) return decision
    if (state.count - state.reported < threshold) return decision
    state.reported = state.count
    return { ...decision, additionalContexts: [progressReminder(state.count), ...(decision.additionalContexts ?? [])] }
  })
  ctx.on('agent/pre-step', ({ agent, messages }, next) => {
    if (messages.some(message => message.source && message.source.kind === 'user')) streaks.delete(agent)
    return next()
  })
}