# dsh-hook-plugin（规则守卫）

DSH 插件：在工具调用执行前按规则拦截。内置 9 条默认规则，克隆安装后即可直接使用，无需额外配置。

## 内置规则（默认全为直接拒绝）

| 规则 | 触发 |
|---|---|
| 不擅自 git init | 命令里出现 `git init` |
| 禁止 --no-verify | `git commit --no-verify` |
| 提交前确认仓库根 | `git commit` 时工作目录不是仓库根 |
| chown 只落在站点目录 | `chown` 出现 `/www/wwwroot/` 之外的绝对路径 |
| Go 项目不重启进程 | 有 `go.mod` 时执行 restart/reload 类命令（stop/kill 放行） |
| 不创建 .env 文件 | 用 write/edit 写 `.env`、`.env.*`（`.env.example` 除外） |
| 不用外部 CDN | 用 write/edit 往代码文件写 CDN 地址 |
| 密码不用弱哈希 | 代码文件里同时出现 password/passwd/pwd 与 md5/sha1 哈希调用 |
| 禁止强制推送 | `git push --force` / `-f` |

另有一条内置硬性拦截（不计入规则列表、不需要配置）：

- **进度**：顶层会话超过 60 秒没有给用户发出可见文字回复时，下一次工具调用直接拒绝，要求模型先发一条进度文字；发出文字后恢复。
- **5 分钟总时限**：每条用户消息到达时开始计时，5 分钟内没完成就判定失败并中止；主会话和它派出的所有子代理共用同一个截止时间，派子代理不会重置计时。
- **不能提前收尾**：主会话在还有子代理运行时试图结束回合，会被送回一条提醒，要求等子代理完成并核实。
- **子代理上限**：同时最多 4 个（除非用户在 profile 配置里主动调高）。

## 安装

1. DSH 插件页 → 添加插件 → 填本地目录或 Git 地址。
2. 或命令行：`dsh plugin install <本地目录或 Git 地址>`。
3. 打开 **设置 → 规则守卫** 即可看到规则并逐条开关。

## 规则文件

- 仓库自带 `rules.template.json`（就是内置 9 条默认规则）；首次启动也会自动生成 `~/.dsh/rule-guard.rules.json`，可直接编辑，保存即时生效。
- 想自己改规则：复制或替换 `rules.template.json` 里的内容到 `~/.dsh/rule-guard.rules.json`，或在设置页里编辑 JSON 保存。
- 规则开关存在 `~/.dsh/rule-guard.json`。
- 规则格式说明见 `docs/AUTHORING.md`；自检：`node scripts/validate-rules.mjs ~/.dsh/rule-guard.rules.json`。

## 目录

| 文件 | 用途 |
|---|---|
| `index.js` | Host 端：拦截工具调用 + 设置页接口 |
| `rules.js` | 默认规则 + 匹配逻辑 |
| `client.js` | 设置页「规则守卫」 |
| `docs/AUTHORING.md` | 给第三方模型看的规则写法 |
| `rules.template.json` | 内置默认规则模板，可直接复制替换 |
| `scripts/validate-rules.mjs` | 规则文件自检 |