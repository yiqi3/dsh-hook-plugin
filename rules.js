/** Rule engine for rule-guard: load, validate, and match configurable rules against tool calls. */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

export const RULES_PATH = join(homedir(), '.dsh', 'rule-guard.rules.json')
export const SITE_PREFIX = '/www/wwwroot/'

export const DEFAULT_RULES = {
  version: 1,
  rules: [
    {
      id: 'git-init-missing',
      title: '无 Git 仓库时必须先初始化',
      description: '当前工作目录不在 Git 仓库内时，除 git init 外的命令全部拒绝，迫使先初始化仓库。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh', 'write', 'edit', 'apply_patch'], cwdInGitRepo: false, commandNotRegex: '(?:^|[;&|]\\s*)git\\s+init\\b' },
      reason: '当前目录还没有 Git 仓库：先执行 git init 初始化仓库，初始化完成前其他命令都会被拒绝；初始化后再继续任务。',
    },
    {
      id: 'git-init-present',
      title: '已有 Git 仓库禁止重复初始化',
      description: '当前工作目录已在 Git 仓库内时，git init 直接拒绝。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], cwdInGitRepo: true, commandRegex: '(?:^|[;&|]\\s*)git\\s+init\\b' },
      reason: '当前目录已经在 Git 仓库内，禁止再次 git init；直接使用现有仓库继续任务。',
    },
    {
      id: 'commit-no-verify',
      title: '禁止 --no-verify 跳过检查',
      description: 'git commit 带 --no-verify 时直接拒绝。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], commandRegex: ['\\bgit\\s+commit\\b', '(^|\\s)--no-verify(\\s|$)'] },
      reason: '禁止用 --no-verify 跳过提交前八项检查，去掉该参数后再提交。',
    },
    {
      id: 'commit-repo-root',
      title: '提交前确认仓库根',
      description: 'git commit 时仓库根不是当前工作目录则直接拒绝。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], commandRegex: '\\bgit\\s+commit\\b', repoRootMismatch: true },
      reason: '仓库根不是当前工作目录，不能直接提交。请先切到仓库根再提交，或向用户说明当前路径与仓库根不一致并征得同意。',
    },
    {
      id: 'chown-scope',
      title: 'chown 只落在站点目录',
      description: '命令里出现 /www/wwwroot/ 之外的绝对路径且包含 chown 时直接拒绝。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], commandRegex: '\\bchown\\b', commandPathOutside: SITE_PREFIX },
      reason: 'chown 目标 {{path}} 不在 /www/wwwroot/ 内，拒绝执行。',
    },
    {
      id: 'go-no-restart',
      title: 'Go 项目不重启进程',
      description: 'Go 项目里执行重启类命令（restart/reload/try-restart）时直接拒绝；停止进程（stop/kill）不受这条限制。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], commandRegex: '(?:^|[;&|]\\s*)(?:sudo\\s+)?(?:[\\w./-]*/)?restart(?:\\.sh)?(?:\\s|$)|\\b(?:systemctl|service|supervisorctl|pm2|docker)\\s+[^;&|]*\\b(?:restart|reload|try-restart)\\b', cwdHasFile: 'go.mod' },
      reason: 'Go 项目不能重启进程：重启由用户在宝塔手动操作。可以只做 go build 编译替换；用户要求停止某个进程时可执行 systemctl stop / supervisorctl stop / kill 指定进程。请只编译并告诉用户去宝塔重启。',
    },
    {
      id: 'no-env-file',
      title: '不创建 .env 文件',
      description: '用 write/edit 写 .env 或 .env.* 文件时直接拒绝（.env.example 除外）。',
      action: 'deny',
      match: { tool: ['write', 'edit'], argumentsRegex: '"file_path":"[^"]*[.]env(?:[.][^"]*)?"', argumentsNotRegex: '"file_path":"[^"]*[.]env[.]example"' },
      reason: '不用 .env 文件：配置写在代码内的配置模块里，密钥不进仓库。请改用配置模块，或把说明写进文档。',
    },
    {
      id: 'no-cdn',
      title: '不用外部 CDN',
      description: '用 write/edit 在代码文件里写入外部 CDN 地址时直接拒绝（资源必须下载到本地）。',
      action: 'deny',
      match: { tool: ['write', 'edit'], argumentsRegex: ['"file_path":"[^"]*[.](html|htm|js|mjs|cjs|ts|tsx|jsx|vue|php|py|go|css)"', 'cdn[.]jsdelivr[.]net|unpkg[.]com|cdnjs[.]cloudflare[.]com|https?://cdn[.]'] },
      reason: '禁止引用外部 CDN：资源必须下载到本地，离线也要可用。请把文件放到本地静态目录再引用。',
    },
    {
      id: 'no-weak-password-hash',
      title: '密码不用弱哈希',
      description: '在代码文件里写密码相关代码同时出现 md5/sha1 哈希时直接拒绝。',
      action: 'deny',
      match: { tool: ['write', 'edit'], commandRegexFlags: 'i', argumentsRegex: ['"file_path":"[^"]*[.](php|js|mjs|cjs|ts|tsx|jsx|vue|go|py|java|rs)"', '(password|passwd|pwd)', '(md5|sha1)[(]'] },
      reason: '密码不能使用 md5/sha1 等弱哈希：账号密码用 Argon2id（PHP 用 password_hash(..., PASSWORD_ARGON2ID)，其他语言用对应库），按 password-login 技能的参数与限流要求实现。',
    },
    {
      id: 'no-force-push',
      title: '禁止强制推送',
      description: 'git push 带 --force / -f 时直接拒绝（来自 code-review 提交准备规范）。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], commandRegex: '\\bgit\\s+push\\b[^;&|]*(?:--force(?:-with-lease|-if-includes)?|\\s-f)(?:\\s|$)' },
      reason: '禁止 git push --force / -f：非快进时先 git fetch 看清楚再决定，不能强推覆盖远端。',
    },
    {
      id: 'no-weak-cipher',
      title: '不用弱加密 AES-ECB/CBC',
      description: '写代码时出现 AES-ECB、AES-CBC 或旧式 createCipher（无认证）时直接拒绝，来自 crypto-conventions。',
      action: 'deny',
      match: { tool: ['write', 'edit'], argumentsRegex: ['"file_path":"[^"]*[.](php|js|mjs|cjs|ts|tsx|jsx|vue|go|py|java|rs)"', '(aes-?(128|192|256)-(ecb|cbc)|createCipher\\s*\\(|AES[.]MODE_(ECB|CBC))'], commandRegexFlags: 'i' },
      reason: '禁止用 AES-ECB / AES-CBC 或无认证的 createCipher：唯一算法是 AES-256-GCM，每次 seal/open 传非空 AAD、nonce 随机 12 字节，加解密集中在 secretbox/keyring，按 crypto-conventions 技能实现。',
    },
    {
      id: 'no-chmod-777',
      title: '禁止 chmod 777',
      description: 'chmod 到 777 / 0777 时直接拒绝（来自 security 权限最小化）。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], commandRegex: '(?:^|[;&|]\\s*)(?:sudo\\s+)?chmod\\b[^;&|]*\\b0?777\\b' },
      reason: '禁止 chmod 777：权限按最小化设置（文件 644、目录 755，敏感配置 600），不要让所有人可写可执行。',
    },
    {
      id: 'no-remote-pipe-shell',
      title: '禁止 curl/wget 管道给 shell',
      description: '远程脚本直接管给 bash/sh 时拒绝（来自 security，防供应链注入）。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], commandRegex: '(?:^|[;&|]\\s*)(?:curl|wget)\\b[^|;&]*\\|\\s*(?:sudo\\s+)?(?:ba)?sh\\b' },
      reason: '禁止把 curl/wget 的内容直接管给 shell 执行：先下载到本地并核对内容，再手动执行。',
    },
    {
      id: 'no-secret-write',
      title: '不把密钥/私钥写进源码',
      description: 'write/edit 往代码或配置里写私钥、AKIA 密钥、sk- 令牌时拒绝（来自 security 密钥不进仓库）。',
      action: 'deny',
      match: { tool: ['write', 'edit'], argumentsRegex: ['"file_path":"[^"]*[.](php|js|mjs|cjs|ts|tsx|jsx|vue|go|py|java|rs|json|ya?ml|toml|ini)"', '-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}'], commandRegexFlags: 'i' },
      reason: '禁止把私钥或 API 密钥写进源码/配置文件：密钥走配置模块或密钥管理，配置加 600，密钥不进仓库。文档里可以只写占位符。',
    },
    {
      id: 'no-git-hard-reset',
      title: '禁止丢弃未提交改动',
      description: 'git reset --hard 或 git clean -f 时拒绝（来自 code-review，不可逆）。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], commandRegex: '(?:^|[;&|]\\s*)git\\s+reset\\s+--hard\\b|(?:^|[;&|]\\s*)git\\s+clean\\b[^;&|]*-[a-zA-Z]*f' },
      reason: '禁止 git reset --hard / git clean -f：会不可逆地丢掉未提交改动。先 git stash 或问用户；确实要丢弃时由用户自己执行。',
    },
    {
      id: 'no-rm-rf-root',
      title: '禁止删除系统或主目录',
      description: 'rm -rf 指向 /、~、/etc、/root、/usr、/var、/www 或 * 时拒绝。',
      action: 'deny',
      match: { tool: ['bash', 'pwsh'], commandRegex: '(?:^|[;&|]\\s*)(?:sudo\\s+)?rm\\s+(?:-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*)\\s+(?:--no-preserve-root\\s+)?(?:-\\S+\\s+)*(?:\\/(?:\\s|$)|~(?:/|\\s|$)|\\/(?:etc|usr|var|bin|boot|root|home)(?:/|\\s|$)|\\/www/?(?:\\s|$)|\\*)' },
      reason: '禁止用 rm -rf 删除系统目录、主目录或通配符：先确认精确路径，只删目标文件；不确定就先问用户。',
    },
    {
      id: 'wiki-mcp-project-id',
      title: '知识库工具必须带 project_id',
      description: '调用 wiki 的 MCP 知识库工具时未传非空 project_id 就拒绝（已注册多项目时必填；kb_project 的 list/init 除外）。',
      action: 'deny',
      match: { tool: ['mcp__wiki__kb_context', 'mcp__wiki__kb_changes', 'mcp__wiki__kb_knowledge_write', 'mcp__wiki__kb_memory', 'mcp__wiki__kb_graph', 'mcp__wiki__kb_index', 'mcp__wiki__kb_maintenance', 'mcp__wiki__kb_session_close', 'mcp__wiki__kb_project'], argumentsNotRegex: '"project_id"\s*:\s*"[^"]+"|"action"\s*:\s*"(?:list|init)"' },
      reason: '知识库工具必须带 project_id：先读当前仓库的 .git/repo-wiki-project-id 拿到项目标识，再作为 project_id 传入；只有未 init 过才用 kb_project 的 action=list 按目录名匹配。',
    },
  ],
}

const ACTIONS = new Set(['deny', 'ask'])
const MATCH_KEYS = new Set(['tool', 'commandRegex', 'commandRegexFlags', 'commandNotRegex', 'argumentsRegex', 'argumentsNotRegex', 'cwdHasFile', 'cwdInGitRepo', 'repoRootMismatch', 'commandPathOutside'])
const CONDITION_KEYS = [...MATCH_KEYS].filter(key => key !== 'tool')

/** Validate a parsed rules document; invalid rules are reported and skipped. */
export function validateRules(raw) {
  const errors = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { rules: [], errors: ['规则文件必须是 JSON 对象'] }
  if (!Array.isArray(raw.rules)) return { rules: [], errors: ['rules 必须是数组'] }
  const rules = []
  const ids = new Set()
  raw.rules.forEach((item, index) => {
    const result = validateRule(item, index, ids)
    if (result.error) { errors.push(result.error); return }
    rules.push(result.rule)
  })
  return { rules, errors }
}

function validateRule(item, index, ids) {
  const where = `第 ${index + 1} 条`
  if (!item || typeof item !== 'object') return { error: `${where} 不是对象` }
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  if (!id) return { error: `${where} 缺少 id` }
  if (ids.has(id)) return { error: `${where} id 重复：${id}` }
  if (!ACTIONS.has(item.action)) return { error: `${where}（${id}）action 只能是 deny 或 ask` }
  if (typeof item.title !== 'string' || !item.title.trim()) return { error: `${where}（${id}）缺少 title` }
  if (typeof item.reason !== 'string' || !item.reason.trim()) return { error: `${where}（${id}）缺少 reason` }
  const match = item.match
  if (!match || typeof match !== 'object' || Array.isArray(match)) return { error: `${where}（${id}）缺少 match 对象` }
  const unknown = Object.keys(match).filter(key => !MATCH_KEYS.has(key))
  if (unknown.length > 0) return { error: `${where}（${id}）不认识的 match 字段：${unknown.join('、')}` }
  if (!Object.keys(match).some(key => key !== 'tool')) return { error: `${where}（${id}）match 至少需要一个条件（不能只有 tool）` }
  const flags = typeof match.commandRegexFlags === 'string' ? match.commandRegexFlags : ''
  for (const key of ['commandRegex', 'argumentsRegex']) {
    if (match[key] === undefined) continue
    const patterns = Array.isArray(match[key]) ? match[key] : [match[key]]
    if (patterns.length === 0 || patterns.some(p => typeof p !== 'string')) return { error: `${where}（${id}）${key} 必须是字符串或字符串数组` }
    for (const pattern of patterns) {
      try { new RegExp(pattern, flags) } catch (error) { return { error: `${where}（${id}）${key} 无法编译：${pattern}（${error.message}）` } }
    }
  }
  for (const key of ['commandNotRegex', 'argumentsNotRegex']) {
    if (match[key] === undefined) continue
    if (typeof match[key] !== 'string') return { error: `${where}（${id}）${key} 必须是字符串` }
    try { new RegExp(match[key], flags) } catch (error) { return { error: `${where}（${id}）${key} 无法编译：${error.message}` } }
  }
  if (match.cwdHasFile !== undefined && typeof match.cwdHasFile !== 'string') return { error: `${where}（${id}）cwdHasFile 必须是字符串` }
  if (match.cwdInGitRepo !== undefined && typeof match.cwdInGitRepo !== 'boolean') return { error: `${where}（${id}）cwdInGitRepo 必须是布尔值` }
  if (match.repoRootMismatch !== undefined && match.repoRootMismatch !== true) return { error: `${where}（${id}）repoRootMismatch 只能写 true` }
  if (match.commandPathOutside !== undefined && (typeof match.commandPathOutside !== 'string' || !isAbsolute(match.commandPathOutside))) return { error: `${where}（${id}）commandPathOutside 必须是绝对路径` }
  ids.add(id)
  return {
    rule: {
      id,
      title: item.title.trim(),
      description: typeof item.description === 'string' ? item.description : '',
      action: item.action,
      match,
      reason: item.reason,
    },
  }
}

export function writeDefaultRules() {
  if (existsSync(RULES_PATH)) return
  mkdirSync(join(homedir(), '.dsh'), { recursive: true })
  writeFileSync(RULES_PATH, JSON.stringify(DEFAULT_RULES, null, 2) + '\n', 'utf8')
}

/** Parse the rules file; missing file is created from defaults. */
export function readRulesFile() {
  writeDefaultRules()
  let raw
  try { raw = JSON.parse(readFileSync(RULES_PATH, 'utf8')) } catch (error) {
    return { rules: [], errors: [`规则文件解析失败：${error.message}`], mtimeMs: statMtime() }
  }
  const { rules, errors } = validateRules(raw)
  return { rules, errors, mtimeMs: statMtime() }
}

export function statMtime() {
  try { return statSync(RULES_PATH).mtimeMs } catch { return 0 }
}

export function resolveCwd(ctx, exec) {
  const args = exec.arguments
  const workdir = args && typeof args === 'object' && typeof args.workdir === 'string' ? args.workdir : ''
  if (workdir && isAbsolute(workdir)) return workdir
  const agent = exec.agent
  if (agent === undefined) return process.cwd()
  try {
    const base = ctx.workingDirectory.get(agent.session)
    return workdir ? resolve(base, workdir) : base
  } catch {
    return process.cwd()
  }
}

function repoRootMismatch(cwd) {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 2000 })
  if (result.status !== 0) return false
  try {
    return realpathSync(result.stdout.trim()) !== realpathSync(cwd)
  } catch {
    return false
  }
}

function cwdInGitRepo(cwd) {
  const result = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, encoding: 'utf8', timeout: 2000 })
  return result.status === 0 && result.stdout.trim() === 'true'
}

function pathOutside(command, prefix) {
  const barePrefix = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix
  for (const raw of command.split(/\s+/)) {
    const token = raw.replace(/^['"]|['"]$/g, '').replace(/[;,]+$/, '')
    if (!token.startsWith('/')) continue
    if (token === barePrefix || token.startsWith(prefix)) continue
    return token
  }
  return null
}

function matchesRule(rule, exec, cwd, command) {
  const match = rule.match
  const tools = Array.isArray(match.tool) ? match.tool : match.tool !== undefined ? [match.tool] : null
  if (tools !== null && !tools.includes(exec.name)) return false
  const flags = match.commandRegexFlags || ''
  if (match.commandRegex !== undefined) {
    if (command === null) return false
    const patterns = Array.isArray(match.commandRegex) ? match.commandRegex : [match.commandRegex]
    if (!patterns.every(pattern => new RegExp(pattern, flags).test(command))) return false
  }
  if (match.commandNotRegex !== undefined && command !== null && new RegExp(match.commandNotRegex, flags).test(command)) return false
  const argsJson = JSON.stringify(exec.arguments ?? null)
  if (match.argumentsRegex !== undefined) {
    const patterns = Array.isArray(match.argumentsRegex) ? match.argumentsRegex : [match.argumentsRegex]
    if (!patterns.every(pattern => new RegExp(pattern, flags).test(argsJson))) return false
  }
  if (match.argumentsNotRegex !== undefined && new RegExp(match.argumentsNotRegex, flags).test(argsJson)) return false
  if (match.cwdHasFile !== undefined && !existsSync(join(cwd, match.cwdHasFile))) return false
  if (match.cwdInGitRepo !== undefined && cwdInGitRepo(cwd) !== match.cwdInGitRepo) return false
  if (match.repoRootMismatch === true && !repoRootMismatch(cwd)) return false
  return true
}

/** Return the first matching rule with its rendered reason, or null. */
export function evaluateRules(rules, exec, cwd) {
  const args = exec.arguments
  const command = args && typeof args === 'object' && typeof args.command === 'string' ? args.command : null
  for (const rule of rules) {
    if (!matchesRule(rule, exec, cwd, command)) continue
    let detail = ''
    if (rule.match.commandPathOutside !== undefined) {
      if (command === null) continue
      const offending = pathOutside(command, rule.match.commandPathOutside)
      if (offending === null) continue
      detail = offending
    }
    return { rule, reason: rule.reason.replace(/\{\{path\}\}/g, detail) }
  }
  return null
}

export { CONDITION_KEYS }
