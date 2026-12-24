# dsh-hook-plugin（Hook 强制约束）

DSH 插件：在工具调用执行前按规则拦截。内置 17 条默认规则，克隆安装后即可直接使用，无需额外配置。

## 内置规则（默认全为直接拒绝）

| 规则 | 触发 |
|---|---|
| 无 Git 仓库时先初始化 | 当前目录不在 Git 仓库内时，除 `git init` 外全部拒绝（含 write/edit/apply_patch） |
| 已有仓库禁止重复初始化 | 当前目录已在 Git 仓库内时，拒绝 `git init` |
| 禁止 --no-verify | `git commit --no-verify` |
| 提交前确认仓库根 | `git commit` 时工作目录不是仓库根 |
| chown 只落在站点目录 | `chown` 出现 `/www/wwwroot/` 之外的绝对路径 |
| Go 项目不重启进程 | 有 `go.mod` 时执行 restart/reload 类命令（stop/kill 放行） |
| 不创建 .env 文件 | 用 write/edit 写 `.env`、`.env.*`（`.env.example` 除外） |

每条规则的「触发后」可在设置页逐条切换「直接拒绝 / 先问你」，切换会写回规则文件；内置强制闸门不可关闭、不可切换。
| 不用外部 CDN | 用 write/edit 往代码文件写 CDN 地址 |
| 密码不用弱哈希 | 代码文件里同时出现 password/passwd/pwd 与 md5/sha1 哈希调用 |
| 禁止强制推送 | `git push --force` / `-f` |
| 不用弱加密 AES-ECB/CBC | 代码里写 AES-ECB / AES-CBC 或无认证的 `createCipher` |
| 禁止 chmod 777 | `chmod 777` / `0777` |
| 禁止 curl/wget 管给 shell | `curl ... \| bash`、`wget ... \| sh` |
| 不把密钥/私钥写进源码 | 文件里写 `PRIVATE KEY`、`AKIA...`、`sk-...` 密钥 |
| 禁止丢弃未提交改动 | `git reset --hard`、`git clean -f` |
| 禁止删除系统或主目录 | `rm -rf /`、`~`、`/etc`、`/www` 等（站点子目录不拦） |
| 知识库工具必须带 project_id | 调用 `mcp__wiki__kb_*` 时 `project_id` 为空；`kb_project` 的 `list`/`init` 例外 |

另有 6 条内置强制闸门（不计入规则列表、不需要配置；设置页顶部「内置强制闸门」可直接看到）：

- **进度**：顶层会话连续 10 次工具调用都没有给用户发出可见文字回复时，第 11 次工具调用直接拒绝，要求模型先发一条进度文字；发出文字后计数清零、恢复并继续当前任务（发完进度不会把回合当成结束）。不打断已发起的命令。
- **5 分钟无进展判失败**：每条用户消息到达时开始计时，连续 5 分钟没有任何进展（工具完成、模型推进、可见文字都算进展）才判定失败；有进展自动续满 5 分钟。主会话和它派出的所有子代理共用同一个计时，派子代理不重置。有命令正在运行时不会判定超时，等它跑完再判定并拦住后续步骤，所以长命令不会被误报超时。
- **20 分钟总硬顶**：单条用户消息最多 20 分钟，有进展也不能超过，到点判定失败并写入说明，同样不会打断正在运行的命令。
- **不能提前收尾**：主会话在还有子代理运行时试图结束回合，会被送回一条提醒，要求等子代理完成并核实。
- **子代理上限**：同时最多 4 个（除非用户在 profile 配置里主动调高）。
- **首次操作前先查知识库**：会话里第一次调用非知识库工具前必须先用 wiki 的 `kb_*` 工具查一次；编程模式下必须调用 `kb_context` 或 `kb_graph`（`kb_project` 只用于定位项目、不算完成）。执行过知识图谱工具且已知道当前所需信息后，后续轮次不必重复执行，需要新信息时再查；`run_code`、`skill`、`ask_user_question`、`timeline_*`、wiki 工具本身与读取 `.git/repo-wiki-project-id` 的 `read` 放行，子代理不拦。根调用和 PTC 程序内的嵌套调用都检查；必须真调过 `kb_*` 才放行（连续拦 3 次仍未调才兜底放行，避免死锁）。`mcpManager` 中名为 `wiki` 的 MCP 服务未配置或未连接时直接放行，不拦截；当前目录不在 Git 仓库内时放行，由无仓库规则要求先 `git init`；仓库没有标识时不要求 `git init`，按提示用 `kb_project` 的 `action=list` 查或问用户。

## 与 skill / AGENTS.md 的对应

这些内置规则只覆盖「看工具参数就能判」的红线，其余靠 skill 文本和脚本检查：

| 来源 | 钩子硬拦截 | 脚本检查 | 只能靠模型/skill 判断 |
|---|---|---|---|
| AGENTS.md | 无仓库强制初始化/有仓库禁止 git init、chown 范围、Go 不重启、连续 10 次无文字进度、5 分钟无进展 / 20 分钟硬顶、子代理收尾、每轮首次操作前先查知识库 | — | 先结论后依据、最小可用版本、先找后写 |
| code-review | --no-verify、仓库根、强推、reset --hard/clean -f | pre-commit-check.sh、check-code-gate.sh | 测试是否真跑过、三项证据是否齐全 |
| security | .env、弱密码哈希、弱加密、chmod 777、远程脚本管道、密钥写入 | 安全线索提示 | 注入、越权、CSRF、上传语义、错误泄露 |
| crypto-conventions | AES-ECB/CBC、createCipher | — | AAD、nonce、签名防重放、密钥分层、轮换 |
| password-login | 弱密码哈希 | check-password-params.sh | Argon2id 参数、限流锁定、并发上限 |
| file-organization | 不用外部 CDN | check-code-gate.sh（行数/注释/重复） | 拆文件是否合理、是否过度抽象 |
| wiki-knowledge | 知识库工具必须带 project_id（`mcp__wiki__kb_*` 缺 `project_id` 即拒；`kb_project` 的 list/init 放行） | check-kb-sync.sh | 卡片质量、内容是否编造 |
| ui-design | — | — | 布局、配色、交互观感 |

钩子只能看工具名和参数文本，看不到代码语义；不要把它当作完整审查。

## 安装

推荐用 npm 安装（列表显示包名和版本，更新检测走 npm 源）：

1. DSH 插件页 → 添加插件 → 填 `@yiqirq/rule-guard`，或命令行 `dsh plugin add @yiqirq/rule-guard`。
2. 打开 **设置 → Hook 强制约束** 即可看到规则并逐条开关。

其他方式：

- Git 地址：`dsh plugin add github:yiqi3/dsh-hook-plugin`（或 `https://gitee.com/yiqirq/dsh-hook-plugin.git`）。改代码需提交推送后再重装；SSH 地址的安装市场无法检测更新。
- 本地目录：填本机插件目录的绝对路径（如 `/root/.dsh/plugins/rule-guard`），市场会显示「本地开发」。
- 压缩包：填 `.tgz` 的本地绝对路径或 `https://...tgz` 地址。

在本机重新发布（作者用）：

```bash
cd /root/.dsh/plugins/rule-guard
npm publish --registry https://registry.npmjs.org --access public --tag latest
```

## 规则文件

- 仓库自带 `rules.template.json`（就是内置 16 条默认规则）；首次启动也会自动生成 `~/.dsh/rule-guard.rules.json`，可直接编辑，保存即时生效。
- 想自己改规则：复制或替换 `rules.template.json` 里的内容到 `~/.dsh/rule-guard.rules.json`，或在设置页里编辑 JSON 保存。
- 规则开关存在 `~/.dsh/rule-guard.json`。
- 规则格式说明见 `docs/AUTHORING.md`；自检：`node scripts/validate-rules.mjs ~/.dsh/rule-guard.rules.json`。

## 目录

| 文件 | 用途 |
|---|---|
| `index.js` | Host 端：拦截工具调用 + 设置页接口 |
| `rules.js` | 默认规则 + 匹配逻辑 |
| `client.js` | 设置页「Hook 强制约束」 |
| `docs/AUTHORING.md` | 给第三方模型看的规则写法 |
| `rules.template.json` | 内置默认规则模板，可直接复制替换 |
| `scripts/validate-rules.mjs` | 规则文件自检 |

## 许可证与 AI 使用声明

本项目以 **GNU Affero General Public License v3.0（AGPL-3.0）** 开源，许可证正文见 [LICENSE](LICENSE)。

作者同时声明：不授权将本项目源码、文档及其衍生作品用于任何 AI 模型的训练或微调，也不允许 Claude（Anthropic）及其相关产品使用本项目。该声明是作者的意愿表达，**不是 AGPL-3.0 的附加许可条款**，不改变 AGPL-3.0 授予使用者的权利；详见 [AI-TRAINING.md](AI-TRAINING.md)。仓库根目录的 [robots.txt](robots.txt) 与 [ai.txt](ai.txt) 提供同样的爬虫与训练信号。
