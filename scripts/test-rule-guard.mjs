/** 回归检查规则匹配和禁用规则的执行顺序，所有配置写入临时目录。 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const home = mkdtempSync(join(tmpdir(), 'rule-guard-test-'))
const previousHome = process.env.HOME
process.env.HOME = home
mkdirSync(join(home, '.dsh'))
const sample = (id, action) => ({
  id, title: id, action, reason: id,
  match: { tool: ['bash'], commandRegex: 'hello' },
})
writeFileSync(join(home, '.dsh', 'rule-guard.rules.json'), JSON.stringify({
  version: 1, rules: [sample('disabled', 'deny'), sample('active', 'ask')],
}))
writeFileSync(join(home, '.dsh', 'rule-guard.json'), JSON.stringify({ enabled: { disabled: false } }))

test.after(() => {
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  rmSync(home, { recursive: true, force: true })
})
const { DEFAULT_RULES, evaluateRules, validateRules } = await import('../rules.js')
const { apply } = await import('../index.js')
test('默认规则有效，普通命令不要求初始化', () => {
  assert.deepEqual(validateRules(DEFAULT_RULES).errors, [])
  const rule = DEFAULT_RULES.rules.find(item => item.id === 'git-init-missing')
  assert.equal(evaluateRules([rule], { name: 'bash', arguments: { command: 'ls' } }, home), null)
  assert.equal(evaluateRules([rule], { name: 'bash', arguments: { command: 'git init' } }, home)?.rule.action, 'ask')
})
test('禁用规则不会遮挡后续启用规则', async () => {
  const hooks = []
  apply({ on: (name, callback) => hooks.push({ name, callback }), inject: () => {} })
  const guard = hooks.filter(hook => hook.name === 'tools/pre-execute').at(-1).callback
  const result = await guard({ name: 'bash', arguments: { command: 'hello' } }, () => ({ kind: 'allow' }))
  assert.equal(result.kind, 'ask')
  assert.equal(result.reason, 'active')
})
