# dsh-session-delete 交接手册

> 交接基线：`@alephzhao/dsh-session-delete@1.0.0`，代码提交 `64a67df`（本文件所在提交之前）。
> 目标运行环境：DeepSeek Harness Desktop **0.3.0-rc.4**，已在 **Windows** 实机验证。
> 许可证：**CC BY-NC-SA 4.0**（非商业使用、署名、相同方式共享；不是 OSI 认可的开源许可证）。

## 1. 一句话状态

插件已经完成开发、真实删除验证、公开发布和 GitHub 安装验证。当前不需要安装依赖、构建或运行测试服务器；没有已知的阻断性缺陷。后续工作主要是 **DSH 升级适配、跨平台验证，以及把手工验证沉淀为自动化测试**。

公开仓库：<https://github.com/AlephZHAO/dsh-session-delete>

## 2. 用户看到什么

- 侧栏会话悬停操作和 `…` 溢出菜单中都有红色「删除会话 / Delete session」。
- 点击后先弹出确认框，显示目标会话标题和会话 ID，并明确提示永久删除、不影响工作区文件。
- 确认后永久删除目标会话的本地日志目录和投影缓存，并尽力清理工作区引用、固定/归档记录和自动续聊标记。
- 当前正在查看的会话、仍在运行的会话、含子会话的父会话、被其他 Host 进程持有写租约的会话会被拒绝。
- 对一个已停止但仍在 Host 内存中的非当前会话，先通过 DSH 公共生命周期优雅关闭，再删除磁盘内容。

入口是原生 DSH 侧栏、确认弹窗和结果提示，不提供独立页面或设置页。删除没有回收站，成功后客户端会刷新页面。

## 3. 三分钟上手

### 安装

让 DSH 插件管理器安装以下标识：

```text
github:AlephZHAO/dsh-session-delete
```

或调用：

```json
{ "action": "install_bundle", "target": "github:AlephZHAO/dsh-session-delete" }
```

安装后在插件页确认「会话删除」已启用；必要时刷新页面。**安装或升级后请重启 DSH 一次**，然后新打开或新建的会话才会被生命周期捕获逻辑接管。

### 最小验证

1. 新建一个一次性测试会话，只让它回复一句无害文本。
2. 切回其他会话，等待测试会话变为空闲。
3. 从测试会话的 `…` 菜单点击「删除会话」，核对弹窗标题和 ID 后确认。
4. 确认侧栏条目消失，再用下一节的命令确认对应目录和投影缓存不存在。

不要在正在使用的主会话上做删除实验。

### 只读检查命令

在本机验证时 `node` 不在 `PATH`，使用的是 DSH 随附运行时：
`D:\Program Files\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe`（本次为 v24.22.3）。在自带 Node 的环境里可直接换成 `node`。

```powershell
$node = 'D:\Program Files\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
& $node --check index.js
& $node --check client.js
& $node -e "JSON.parse(require('fs').readFileSync('package.json','utf8'))"
git diff --check
```

三项 Node 检查本次均以退出码 0 通过。静态检查只证明语法和 JSON 可解析，不替代 DSH 内的真实删除测试。

## 4. 仓库地图

| 路径 | 角色 | 维护提示 |
| --- | --- | --- |
| [`index.js`](index.js) | Host 端全部逻辑 | 约 900 行；公共 Hook 捕获、请求校验、生命周期关闭、路径校验、重命名删除和产物清理都在这里 |
| [`client.js`](client.js) | Web UI 端全部逻辑 | 约 1260 行；模块 id 必须与包名一致；负责两个入口、确认框、错误分类和成功后刷新 |
| [`cordis.patch.yml`](cordis.patch.yml) | Bundle 声明 | 只插入一行插件；`name` 必须等于 `package.json#name` |
| [`package.json`](package.json) | 包清单 | `files` 是发布白名单；`dsh.bundle.patch` 与 `dsh.client` 定义加载方式 |
| [`locale/zh.json`](locale/zh.json)、[`locale/en.json`](locale/en.json) | 插件管理页元数据 | 与客户端运行时文案相互独立 |
| [`icon.svg`](icon.svg) | 本地图标 | 无脚本、无外部资源 |
| [`README.md`](README.md) | 用户向说明 | 安装、使用、删除范围、错误提示、已知限制 |
| [`LICENSE`](LICENSE)、[`NOTICE`](NOTICE) | 许可与署名 | 官方 CC BY-NC-SA 4.0 全文，勿改写许可正文 |
| [`.gitattributes`](.gitattributes) | 归档行尾策略 | 固定文本为 LF，并明确将 PNG 与保留原字节的 UTF-16 包清单按二进制处理，保证清单元数据在 Windows/macOS/Linux 检出一致 |

开发档案全部在 [`docs/development/`](docs/development/)；它不参与运行时加载，并被 `package.json#files` 排除在打包白名单之外。

## 5. 核心不变量

改代码前先保持这些约束：

1. **永久删除，无回收站。** 只有用户点击确认框的红色按钮后才发 `POST`；点取消不发请求。
2. **只删会话数据。** 不删除或改写工作区里的源码、文档和附件，也不删除导出件、备份或其他会话。
3. **当前会话绝不删除。** 客户端把当前会话 ID 发给 Host；Host 在 `deleteSession` 入口再次比较，不能只依赖界面。
4. **运行中的会话绝不强制终止。** 只有同时满足「非当前、空闲、有本插件捕获且与实时 Agent 同一对象的公共 `AgentHandle`」才调用 `dispose()`。其余情况安全拒绝，不能退化成直接杀进程或删目录。
5. **先确认释放，再动磁盘。** `dispose()` 后必须重新检查实时 `sessions` 和 `agents` 注册表均已移除该会话。
6. **删除路径必须来自 Host 元数据并经形状校验。** 输入 ID 只用于匹配，不用于拼路径；`persistence.stat(id)` 给出位置，目录必须是 `<root>/<projectDir>/<sessionId>/` 的普通目录，拒绝符号链接、错误层级和存储后端不匹配。
7. **删除前持有存储写租约。** 目标是活跃目录时使用 `persistence.acquireWriteLease(header)`，`already owned` 映射为 `IN_USE`；租约在 `finally` 中释放。
8. **先原子重命名，再递归删除。** 同父目录下重命名为 `.<sessionId>.deleting-<random>`，随后 `rm(..., {recursive:true, force:true})`；这样失败窗口里不会留下看起来仍正常的同名会话目录。
9. **派生数据清理失败不回滚已删日志。** 投影缓存、工作区引用、自动续聊标记在日志删除之后尽力清理，结果通过 `warnings` 返回。
10. **生命周期捕获只观察、不改变返回值。** 包装失败、`agent/disposed` 清理和卸载恢复都是尽力而为，不得破坏原 Agent 调用。

详细数据流、接口与错误码见 [`01-architecture.md`](docs/development/01-architecture.md)。

## 6. 最容易踩的坑

### 6.1 「已经切到别的会话」不等于 Agent 已关闭

DSH 0.3.0-rc.4 的 Session controller 在调用 `agents.resume()` / `.create()` 后丢弃了返回的 `AgentHandle`，并让恢复的 Agent 保持驻留；磁盘 JSONL 写租约也随之保持。直接删除会看到会话仍被占用。

最终方案是在公共 `AgentRegistry` 的 `create` / `resume` / `createFromData` 返回处捕获句柄，调用公共 `handle.dispose()`，由其所属生命周期自行取消、排空、关文件、从注册表移除并释放租约。句柄表挂在 `Symbol.for('@alephzhao/dsh-session-delete/live-handles/v1')` 上，以便插件热重载后仍能找到已经捕获的句柄。

### 6.2 捕获不是追溯的

插件生效前已经打开的会话没有句柄记录，Host 也不给插件一个可用的公共句柄。此时选择安全拒绝并提示重启，而不是猜测私有字段。因此安装、升级或重新启用插件后需要重启一次；重启后不要先打开旧会话，直接删除即可。历史开发测试也遇到过同一现象：切换插件代码后，旧会话仍不可释放，新建并捕获的会话则可正常删除。

### 6.3 本地源码安装与 GitHub 安装不能混用

开发时先以 `@local/dsh-session-delete` 链接安装，发布时改为 `@alephzhao/dsh-session-delete`。两者同时留在 profile 会造成混淆。最终 profile 已只保留 GitHub 安装的 `@alephzhao/dsh-session-delete`；旧本地 link 已移除。后续切换安装来源时使用插件管理器装卸，不要手工编辑 profile。

### 6.4 大改客户端后刷新一次

客户端模块由 DSH 自带的 Web 模块加载器接收。小改通常可热更新，但开发中观察到菜单状态偶尔不重绘；`Ctrl+R` 刷新后恢复。交接前最终 GitHub 安装版本已在重启后的 DSH 中确认菜单入口正常。

## 7. 已知问题与后续优先级

### P0：升级 DSH 前先重跑真实测试

本插件建立在非长期稳定的 Host API 与服务形状上，并包含少量 best-effort 服务调用：

- `agents.create/resume/createFromData` 返回值的包装；
- `sessionProjectionCache.table.delete(id)`；
- `sessionAutoResume.forget(id)`（运行时存在的私有方法，已做特性检测）；
- `workspaceRegistry.unarchiveSession/unpinSession` 与各 workspace 的 `detachSession`；
- `persistence.acquireWriteLease/release/stat/list` 与 `location.kind === 'jsonl'`。

任何 DSH 升级后，先跑 [`03-verification.md`](docs/development/03-verification.md) 的完整矩阵再发布新版本。接口消失时应降级为明确错误或警告，不能绕过安全边界。`engines.dsh` 当前为 `^0.3.0-rc.4`，不要在没有验证的情况下放宽范围。

### P1：验证空白

- 只在 Windows 做过真实删除；macOS / Linux 未实机测试，尤其要验证大小写文件系统、路径编码、权限错误与重命名行为。
- 自动化测试缺失。当前验证是真实 UI 操作、文件系统检查、静态检查和代码审查的组合。
- 当前会话、运行中 Agent、子会话、跨进程写租约这些拒绝分支由代码实现和审查确认；交接前没有逐一为所有拒绝分支留下端到端自动化用例。详见 [`03-verification.md`](docs/development/03-verification.md)。
- 观察过的一次删除后，侧栏需刷新/重载才能同步；插件成功后主动重载页面解决。若未来改为局部更新，需重新验证查询索引、侧栏计数与其他标签页状态。

### P2：改进方向（尚未实施）

- 把纯函数抽出为可测试模块：Origin/Host fence、请求解析、路径形状校验、错误分类。
- 增加临时 DSH profile 下的集成测试夹具，并记录真实删除前后目录、租约、Agent 注册表快照。
- 为拒绝/超时/部分清理成功/Windows 文件锁等场景补显式告警与测试。
- 跟踪上游是否增加正式删除 API；若出现，优先迁移到官方接口并移除内部服务调用。
- 建立 GitHub Release、变更日志和 DSH 版本兼容表；目前只有源码提交与 v1.0.0 包元数据。

完整风险登记、升级步骤、排障方式见 [`04-maintenance.md`](docs/development/04-maintenance.md)。

## 8. 开发档案导览

| 文档 | 适合什么时候读 |
| --- | --- |
| [`docs/development/01-architecture.md`](docs/development/01-architecture.md) | 要改 Host 删除流程、UI 交互、请求/响应或清理范围 |
| [`docs/development/02-development-log.md`](docs/development/02-development-log.md) | 想知道为何这样设计、发布过程遇到过什么、版本基线如何形成 |
| [`docs/development/03-verification.md`](docs/development/03-verification.md) | 发布前回归、准备升级 DSH、判断哪些只是代码推断而非已实测 |
| [`docs/development/04-maintenance.md`](docs/development/04-maintenance.md) | 安装/重装/卸载、本地调试、升级适配、排障和风险登记 |
| [`docs/development/05-dsh-api-notes.md`](docs/development/05-dsh-api-notes.md) | 想理解调研得到的 DSH 内部契约、为什么选择这些 Hook，或重新做版本调研 |
| [`docs/development/archive-manifest.json`](docs/development/archive-manifest.json) | 需要机器可读的归档清单、文件哈希、大小与未发布材料说明 |
| [`docs/development/verify-archive.ps1`](docs/development/verify-archive.ps1) | 复核归档完整性，或在有意修改归档材料后更新清单（用法见 [`04-maintenance.md`](docs/development/04-maintenance.md) 第 6 节） |
| [`docs/development/evidence/`](docs/development/evidence/) | 查看截图、静态检查记录及验证证据边界 |
| [`docs/development/research-tools/`](docs/development/research-tools/) | 复用只读 ASAR 探针与本次提取包清单 |

本项目原创的开发文档、探针脚本和为说明功能而裁剪的界面截图，由 AlephZHAO 创作并按本仓库同一 `CC BY-NC-SA 4.0` 许可提供。DSH 软件本身、界面设计、名称与标识不属于本项目，其权利归各自权利人；第三方内容见下节。

## 9. 归档范围与有意不公开的材料

本次将能支持交接的原创开发内容提交进仓库：工程文档、开发与验证记录、截图、只读 ASAR 探针脚本、提取包清单，以及原有全部可运行源码和许可文本。

以下内容 **未纳入** 公开仓库，原因不是遗漏，而是版权、隐私或可复现性：

| 本地开发资料 | 规模 | 不公开原因 | 如何重新获得 |
| --- | ---: | --- | --- |
| `.research/ds/`：从已安装 DSH 的 `app.asar` 提取的参考包源码 | 31 个包目录、760 个文件、12,123,782 字节 | 第三方程序源码，再分发权不归本项目；且复制进仓库会被误解为受本项目 CC 许可覆盖 | 在合法持有的 DSH 安装上用归档的 `asar-probe.js` 只读查看；结论已原创整理进 API 笔记 |
| `.research/dsh-doc-references/`：DSH 文档参考副本 | 17 个 Markdown 文件、113,835 字节 | 官方/第三方文档原文不在本项目许可范围；不需要靠再版本文档交接 | 在对应 DSH 版本中使用文档工具或官方渠道查阅；原创摘要见 API 笔记 |
| DSH 宿主会话 JSONL、原始工具轨迹、思考流 | 仅本机 | 含用户对话、运行环境与本机路径，体量很大且不属于工程交付物；公开有隐私风险 | 本机 DSH 会话仍保留；本归档提供去敏的开发日志与验证证据 |
| 本机 profile、插件管理器安装日志、锁文件、运行期环境变体 | 仅本机 | 机器专属路径/状态，可重新生成 | 按 README 用插件管理器安装即可 |
| `.research/pkg-list.err` 等临时标准错误噪声 | 很小 | 仅 PowerShell 重定向格式噪声，无可交接信息 | 不属于有效开发资料 |

归档清单会记录除清单自身外每个公开材料的 SHA-256；未公开资料只记录类别、规模与原因，不包含其内容。可运行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\docs\development\verify-archive.ps1` 复核当前检出文件。本次档案工作不修改插件运行时代码与行为。
