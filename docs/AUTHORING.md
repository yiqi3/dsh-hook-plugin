# 给第三方模型看的：Hook 强制约束规则文件说明

本文件是让任意模型（不限于 DSH 自带模型）为Hook 强制约束生成规则的唯一说明书。
读完把规则写到 `~/.dsh/rule-guard.rules.json`，或在 DSH「设置 → Hook 强制约束 → 规则文件（JSON）」里粘贴保存。
保存后立即生效，不用重启。

## 你的任务

阅读用户提供的规则文档（通常是 `~/.dsh/AGENTS.md`），把**能用工具参数文本判断**的条目翻译成下面的 JSON。
判断不了的（如「先给结论再补依据」「最小可用版本」）不要写成规则，在回复里列出即可。

## 文件格式

```json
{
  "version": 1,
  "rules": [
    {
      "id": "唯一英文标识",
      "title": "一句话标题",
      "description": "触发条件说明",
      "action": "deny 或 ask",
      "match": { "tool": ["bash", "pwsh"], "commandRegex": "正则" },
      "reason": "命中后给用户看的原因，可含 {{path}}"
    }
  ]
}
```

- `action`：`deny` 直接拒绝并把 `reason` 回给 AI（推荐，AI 会自己改用合规做法）；`ask` 弹窗让用户确认（会让用户被打扰，只在确实需要用户拍板时用）。
- 一条规则只写一个 `match` 对象；多个条件之间是「与」关系，全部满足才命中。
- `match` 至少要有一个条件，不能只有 `tool`。
- 命中顺序按 `rules` 数组从上到下，只执行第一条命中的规则。

## match 可用字段

| 字段 | 类型 | 含义 |
|---|---|---|
| `tool` | 字符串或数组 | 限定工具名，如 `bash`、`pwsh`、`write`、`edit`；省略表示所有工具 |
| `commandRegex` | 字符串或数组 | 对 `arguments.command` 做正则匹配；数组时全部命中才算匹配 |
| `commandNotRegex` | 字符串 | 命中则不触发（排除例外） |
| `argumentsRegex` | 字符串或数组 | 对整个工具参数 JSON 字符串匹配，可用于非 bash 工具 |
| `argumentsNotRegex` | 字符串 | 参数 JSON 命中则不触发 |
| `commandRegexFlags` | 字符串 | 正则标志，如 `i` |
| `cwdHasFile` | 字符串 | 工作目录下存在该文件才触发（相对路径），如 `go.mod` |
| `cwdInGitRepo` | 布尔值 | 工作目录是否在 Git 仓库内；`false` 表示当前目录还没有仓库（此时应强制先 `git init`），`true` 表示已在仓库内 |
| `repoRootMismatch` | `true` | 当前工作目录不是 git 仓库根时触发 |
| `commandPathOutside` | 绝对路径 | 命令里出现该路径之外的绝对路径时触发，`{{path}}` 会被替换成该路径 |

## 示例

```json
{
  "version": 1,
  "rules": [
    {
      "id": "git-init-present",
      "title": "已有 Git 仓库禁止重复初始化",
      "description": "当前工作目录已在 Git 仓库内时，git init 直接拒绝。",
      "action": "deny",
      "match": { "tool": ["bash", "pwsh"], "cwdInGitRepo": true, "commandRegex": "(?:^|[;&|]\\s*)git\\s+init\\b" },
      "reason": "当前目录已经在 Git 仓库内，禁止再次 git init。"
    },
    {
      "id": "git-init-missing",
      "title": "无 Git 仓库时必须先初始化",
      "description": "当前工作目录不在 Git 仓库内时，除 git init 外的命令全部拒绝。",
      "action": "deny",
      "match": { "tool": ["bash", "pwsh", "write", "edit", "apply_patch"], "cwdInGitRepo": false, "commandNotRegex": "(?:^|[;&|]\\s*)git\\s+init\\b" },
      "reason": "当前目录还没有 Git 仓库：先执行 git init，初始化完成前其他命令都会被拒绝。"
    },
    {
      "id": "no-rm-root",
      "title": "禁止删除根目录",
      "description": "命令里出现 rm 且目标是 / 时拒绝。",
      "action": "deny",
      "match": { "tool": "bash", "commandRegex": ["\\brm\\b", "\\s/(\\s|$)"] },
      "reason": "不能删除根目录。"
    }
  ]
}
```

## 写规则的原则

- 正则用 `\b` 限定命令词，避免误伤（如 `git commit` 不要匹配到 `git commit-tree` 以外的无关词）。
- 宁少勿滥：正则只能看命令文本，看不到脚本内部。规则职责是拦下并告诉 AI 为什么，让 AI 自己改用合规做法，所以优先 `deny`；只有真的必须由用户拍板（如是否创建仓库）才用 `ask`。
- `id` 用英文小写加连字符，改规则时保留原 `id`，避免用户已关掉的开关失效。

## 自检命令

```bash
node ~/.dsh/plugins/rule-guard/scripts/validate-rules.mjs ~/.dsh/rule-guard.rules.json
```

退出码 0 表示通过；非 0 会打印哪条规则有错。没有文件时先按默认模板创建。

## 交付格式

1. 输出完整 JSON 到 `~/.dsh/rule-guard.rules.json`（或在面板里粘贴保存）。
2. 运行上面的自检命令并贴出结果。
3. 告诉用户：打开了哪些规则、哪些文档条目无法用命令判断所以没写成规则。
