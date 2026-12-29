# 维护、调试与升级指南

## 1. 本地开发基线

仓库是零依赖、零构建的纯 ESM Host 模块加 Web 模块加载器 Client 模块。运行时不需要 `npm install`、打包器、测试服务器或独立监听端口。

建议开发流程：

1. Fork 仓库或从现有主分支切出短分支，例如 `codex/fix-upgrade-rc5`。
2. 用 `git rev-parse HEAD` 记录基线。当前已发布基线是 `64a67df`，`package.json` 版本 `1.0.0`。
3. 准备 DSH 随附的 Node，或系统 Node 22+；先跑静态检查，见 [验证文档](03-verification.md)。
4. **优先使用专用测试 profile**，至少使用新建的一次性会话测试删除。不要把常见开发迭代直接装进承载唯一重要会话的 profile。
5. 修改 Host 或 Client 后用插件管理器重新禁用/启用或重新安装，再 `Ctrl+R` 刷新界面；安装/升级后重启 DSH 一次做冷启动验证。
6. 真实删除验证前记录目标会话 ID；验证后检查 UI、Host 日志、日志目录和投影缓存，而不是只看“按钮消失”。
7. 更新相应开发档案、验证记录与版本说明，确认没有提交本机 profile、日志、截图中的隐私信息或第三方提取物。

### 开发时如何安装本地目录

使用 DSH 的插件管理器安装仓库绝对路径（或在界面「插件 → 添加插件」选择目录）即可得到本地开发来源。DSH 可能将其记录为 `link:` 依赖。

- 这只适合主动开发；普通使用者和交接验证建议统一用 GitHub 来源。
- 不要只改 `package.json#name`、`cordis.patch.yml#name` 或 `client.js` 模块 id 中的一处：三者需要保持一致，且旧名字的条目要从 profile 通过管理器移除。
- 如果同一插件同时存在 `@local/...` 与正式 scoped 包，可能两个都启用、入口重复或更新到错误版本。先确认插件管理器里只有预期来源。
- 不需要、也不建议为了换来源手工编辑 profile 的 lockfile 或 `node_modules`。本机最终状态已清理成仅 GitHub 来源，见交接手册。

### 打包边界

`package.json#files` 是 npm/GitHub bundle 的白名单。当前只发布运行时与用户文本：

`index.js`、`client.js`、`cordis.patch.yml`、`locale/*.json`、`icon.svg`、`README.md`、`LICENSE`、`NOTICE`。

`HANDOFF.md`、`docs/`、`.gitignore` 等不进入安装包，只供仓库读者参考。若新增运行时文件（额外 locale、图片或拆分模块），同时更新 `exports`、加载路径和 `files`；不要因为文档没打包而误以为运行时遗漏。

## 2. 调试路径

### 2.1 先定位失败层

| 观察 | 可能层级 | 优先检查 |
| --- | --- | --- |
| 插件页看不到条目、仍显示旧图标/名字 | 安装/缓存 | 插件管理器是否启用、来源是否正确、是否需要刷新或重启 |
| 插件启用但没有菜单/行操作 | Client 注册或 slot | Web 控制台错误；刷新；`client.js` 末尾 slot 名称/注入是否变化 |
| 菜单出现，确认后立刻报网络错误 | 路由/围栏/服务 | Host 日志、插件是否 active、请求是否被认证或 Host/Origin 校验拒绝 |
| 提示“仍在使用/正在运行” | 生命周期/租约 | Agent 是否真的 idle、是否有子会话、是否有另一个 Host 持有该会话 |
| 提示“插件接管前已打开”/重启建议 | 捕获窗口 | 重启后不要先打开该会话；确认版本包含句柄捕获和注册 |
| 显示成功但仍有陈旧列表/缓存 | 派生清理/UI 刷新 | `warnings`、Host 日志、投影缓存或 query 索引重建；不要据此重复删其他会话 |

### 2.2 Host 日志

在 DSH 运行日志/终端中搜索 `dsh-session-delete:`。常见有信息量的消息包括：

- `closed idle session <id> before deletion`：已成功调用目标 Agent 的 `dispose()`。
- `removed session <id>`：日志目录阶段已完成。
- `projection cache cleanup failed` / auto-resume / workspace cleanup 类警告：核心日志可能已经删除，但残余派生引用需要处理。
- `agent handle capture ...`：包装观察器安装或恢复失败；说明 DSH 版本可能有变化。

日志包含会话 ID 与本地路径，提 issue 或公开帖文前应去敏，只保留错误码和版本信息。

### 2.3 Client 调试

- 浏览器/桌面 WebView 控制台可查看模块加载错误；如果模块没有注册，先检查 `window.__ModuleLoader__` 是否存在、模块 id 是否是 `@alephzhao/dsh-session-delete`。
- 关键 UI 节点保留 `data-dsh-session-delete="row|menu|dialog|cancel|confirm|error|status"` 等标记，便于写 DOM 自动化或查样式；改组件时尽量保留稳定 hook。
- 当前会话 ID 优先来自注入的 sessions store；若 `inject: ['slots','sessions']` 中的 `sessions` 在未来版本失败，会直接阻止插件加载。升级时先检查 service 名与注册时机。
- 若菜单不重绘或确认后页面仍显示旧列表，先 `Ctrl+R`；如果稳定复现，记录 DSH 版本、当前主题、插件版本、是否热重载后发生。不要用强制清空全部用户数据来解决 UI 缓存。
- 客户端运行时文案在 `client.js#STRINGS`，插件管理页文案在 `locale/*.json`；两者更新后都要检查翻译键是否完整。

### 2.4 文件系统核对模板

先在确认框记下完整目标 ID，然后在 Windows PowerShell 中**只读**核对：

```powershell
$sid = 'session-REPLACE-WITH-TEST-ID'
$root = Join-Path $HOME '.dsh'
Get-ChildItem -LiteralPath $root -Filter "*$sid*" -Recurse -ErrorAction SilentlyContinue |
  Select-Object FullName, PSIsContainer, Length
```

预期删除后无输出；`-ErrorAction SilentlyContinue` 只是避免无关目录权限噪声，不代表出现空输出就一定是成功。日志根目录在不同 DSH 版本/配置可能不同，以 `persistence` 实际给出的路径为准。不要写一个按通配符 `rm -Recurse` 的清理脚本替代插件删除。

## 3. 安装、更新、禁用与卸载

### 普通使用者

1. 安装公开来源 `github:AlephZHAO/dsh-session-delete`。
2. 确认启用并重启 DSH 一次。
3. 更新时用插件管理器替换/重新安装目标版本；升级后同样重启。升级前阅读对应提交/标签的兼容性与验证记录。
4. 禁用或卸载后，已删除聊天记录不会恢复；工作区文件从未被触碰。插件卸载会尝试恢复 AgentRegistry 包装器并撤销路由与插槽。

### 维护者发布更新

1. 在已支持的 DSH 上执行回归；DSH 版本变化先完成 API 对照。
2. 更新 `package.json` 版本与 `engines.dsh`（仅当实际验证过）、必要文档和兼容声明。当前仓库尚未建立自动化发布流程或完整变更日志，使用清晰的 Conventional Commit 消息有助于补历史。
3. 若改动了运行时代码，把 [`verify-archive.ps1`](verify-archive.ps1) 中固定的运行时基线提交更新为新的运行时提交，再按第 6 节重新生成归档清单并校验；对运行时做真实删除测试。
4. 推送到远端后，通过 GitHub 来源在隔离环境再安装一次，确认安装的是准备的提交/版本且 `NOTICE`/`LICENSE` 一致。
5. 不再维护旧来源或旧 scoped 名时，在迁移说明里给出替换步骤；不要默默同时发布两个相同功能入口。

## 4. DSH 升级适配

`engines.dsh` 只是兼容声明，不是 API 稳定性保证。当前实现依赖若干并非长期契约的服务形状，详见 [DSH API 笔记](05-dsh-api-notes.md)。

### 升级前

- 记录旧 DSH 版本、插件版本、授权决定与完整验证结果。
- 阅读 [验证文档](03-verification.md) 的未测试范围，尤其是生命周期、租约、文件锁、派生清理与 UI 插槽。
- 备份测试 profile；对真实用户数据不要在没有审阅改动前直接升级。

### 排查接口漂移

1. 若插件根本没有 active，先看 Host 启动错误：可能是注入服务或 exports/模块格式失效。
2. 若插件 active 但删除总提示旧会话，检查 `agents.create/resume/createFromData` 是否仍被调用、返回对象是否仍是带 `agent.id` 与 `dispose()` 的 AgentHandle，包装是否成功安装。不要把“观察不到”当成可以直接删磁盘。
3. 若 `persistence.stat/list/acquireWriteLease/release` 或 `location.kind` 变了，先拒绝未知布局，再研究新的公开存储 API。不要凭旧 `<root>/<projectDir>/<id>` 模板猜路径。
4. 若投影缓存、工作区引用或自动续聊清理能力变了：保持日志删除安全优先；清理失败明确进入 `warnings` 和日志，不要回滚成“整条成功”。
5. 若 UI slot 名/Props 改变，优先修客户端注册与当前会话来源；Host 防御和确认框仍必须保留。
6. 若上游提供正式会话删除/关闭 API，优先迁移到官方路径，删除不再需要的私有方法使用说明，再简化包装器。

## 5. 风险登记

| 风险 | 后果 | 当前缓解 | 后续建议 |
| --- | --- | --- | --- |
| DSH 内部服务/返回形状变化 | 插件失败或清理不完整 | 小版本声明、特性检测、拒绝未知布局、文档化基线 | 升级必测；兼容多版本或迁移官方 API |
| 永久删除且无回收站 | 用户不可恢复地丢聊天记录 | 明确红色危险文案、标题/ID、取消无请求、成功后刷新 | 可考虑可选备份/延迟删除，但需用户明确产品决策 |
| 当前会话 ID 由调用者报告 | 已控制同源页面的调用者可能伪造 | 正常客户端从服务/DOM 取真实 ID；Host 也校验状态 | 上游提供可信当前视图；不要把此保护宣传为抗恶意同源脚本 |
| 捕获只对新调用生效 | 老会话必须重启才能删 | 明确错误、宿主重启可恢复；不尝试私有字段 | DSH 暴露统一 listHandles/evict API 后移除包装器 |
| 并发竞态/进程被杀 | 极端情况下 tomb、残余引用或派生索引暂不一致 | 候选稳定对象校验、写租约、rename tomb、重放式 reconcile | 更全面故障注入、原子事务或上游原生删除 |
| 跨平台差异 | Windows 验证外可能行为不同 | 明确限制，不主动跨平台宣传已支持 | macOS/Linux 实机测试，关注大小写、符号链接、权限位、路径编码 |
| 部分清理失败 | UI 成功但仍有陈旧索引或自动续聊记录 | `warnings` 与 Host 日志，query 自身 reconcile | UI 显式警告；逐服务 integration test |
| 许可被误解为 OSI 开源或可商用 | 违反非商业/相同方式共享条件 | README 双语说明、官方 LICENSE、NOTICE、package SPDX | 任何许可变更须由权利人决定并清楚标注新版本范围 |
| 两个插件同名或来源混用 | 重复入口、安装错版本 | 独立 `@alephzhao/...` 名、final profile 只留 GitHub 来源 | 发布时核对包名和远端来源 |

## 6. 文档与仓库维护

- `docs/development/archive-manifest.json` 是归档时机器可读清单，固定记录本次归档的运行时基线 `64a67df`；只有运行时变化时才应更新脚本中的 `$RuntimeCodeBaselineCommit` 与 `$RuntimeCodeBaselineShort`。修改归档文档、证据、README 或脚本后，先运行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\docs\development\verify-archive.ps1 -WriteManifest` 更新清单，再运行不带 `-WriteManifest` 的同一脚本确认全部字节数/SHA-256 与文件集合一致；不要手工编辑清单哈希。
- `.research/` 不提交；允许公开的精选副本在 `docs/development/evidence`、`docs/development/research-tools`。不要把原 `.research` 整个 `git add -f`。
- 修改官方 `LICENSE` 正文不在维护范围内；如增加来自第三方的代码/素材，新增相应归属与许可记录，不能笼统套用本项目 CC 条款。
- 提交前看 `git diff --check`、`git status --short` 与敏感信息扫描结果；不要提交本机完整路径之外的凭据、令牌、私有聊天内容。
- 发现文档与代码不一致时以可验证源码/实机结果为准，并修文档；本档案中明确标注的“仅代码审查”不应被复制成“全部已测”。
