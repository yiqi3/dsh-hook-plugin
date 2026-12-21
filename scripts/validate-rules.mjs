#!/usr/bin/env node
/** Validate a rule-guard rules file; exit 0 when valid. */
import { readFileSync } from 'node:fs'
import { DEFAULT_RULES, validateRules } from '../rules.js'

const target = process.argv[2]
if (!target) {
  console.error('用法：node validate-rules.mjs <规则文件路径>')
  process.exit(2)
}
let raw
try { raw = JSON.parse(readFileSync(target, 'utf8')) } catch (error) {
  console.error('读取或解析失败：' + error.message)
  process.exit(1)
}
const { rules, errors } = validateRules(raw)
if (errors.length > 0) {
  for (const error of errors) console.error('错误：' + error)
  process.exit(1)
}
console.log('通过：' + rules.length + ' 条规则')
for (const rule of rules) console.log('  - ' + rule.id + ' [' + rule.action + '] ' + rule.title)
if (JSON.stringify(raw.rules) === JSON.stringify(DEFAULT_RULES.rules)) console.log('（与默认规则一致）')
