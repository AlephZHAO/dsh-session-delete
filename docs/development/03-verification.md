# 验证记录与回归清单

## 1. 证据等级

本文严格区分：

- **实机已验证**：在 DSH Desktop 0.3.0-rc.4 / Windows 上实际安装并通过 UI 或文件系统观察到结果。
- **仅代码实现/审查**：源码有明确保护，但这次交接没有为每个分支留下独立的端到端测试记录。
- **未测试**：没有运行环境或没有执行。

不要把“设计上拒绝”写成“已全部实测拒绝”。升级 DSH 或重构删除流程后，应把下面的 P1/P2 拒绝分支补成可复现测试。

## 2. 环境基线

| 项 | 值 |
| --- | --- |
| 操作系统 | Windows |
| DSH | Desktop `0.3.0-rc.4` |
| 代码版本 | `@alephzhao/dsh-session-delete@1.0.0`，交接文档基线 `64a67df` |
| 验证用 Node | DSH 随附 v24.22.3（不在系统 `PATH`） |
| 历史安装方式 | 先本地路径 `@local/dsh-session-delete`，后改为 `github:AlephZHAO/dsh-session-delete` |
| 测试数据 | 仅新建的一次性测试会话，无用户既有会话被删除 |

### 静态检查快照（2026-12-30 重跑）

在仓库根用随附 Node：

```powershell
$node = 'D:\Program Files\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
& $node --version
& $node --check index.js
& $node --check client.js
& $node -e "const fs=require('fs'); const p=JSON.parse(fs.readFileSync('package.json','utf8')); console.log('package='+p.name+'@'+p.version+' license='+p.license+' dsh='+p.engines.dsh)"
```

结果：v24.22.3；三个命令均退出 0；输出 `package=@alephzhao/dsh-session-delete@1.0.0 license=CC-BY-NC-SA-4.0 dsh=^0.3.0-rc.4`。完整输出见 [`evidence/checks-2026-12-30.txt`](evidence/checks-2026-12-30.txt)。

注意：系统 `PATH` 默认没有 `node`；直接运行 `node` 会报“无法识别”，不能用未初始化 `$LASTEXITCODE` 误判成功。必须使用真实可执行文件并检查每个退出码。

## 3. 已验证事项

| ID | 场景与操作 | 观察结果 | 结论 |
| --- | --- | --- | --- |
| T1 | 本地路径安装插件，检查插件管理器与 DSH 侧栏 | 插件启用；必要时 `Ctrl+R` 后显示会话删除菜单项 | **通过** |
| T2 | 对生命周期捕获前已打开的非当前空闲会话执行删除 | Host 拒绝并给出无法安全释放/占用提示；会话与磁盘未破坏 | **通过（拒绝路径）** |
| T3 | 新版捕获逻辑生效后新建一次性会话，让其完成回复；切到别的会话使其空闲；从 `…` 菜单打开确认框并确认 | 弹窗显示正确标题与 ID；删除请求成功；侧栏条目移除；对应日志目录与投影缓存消失 | **通过（核心路径）** |
| T4 | 以 `github:AlephZHAO/dsh-session-delete` 重新安装 | 包管理器显示 `@alephzhao/dsh-session-delete@1.0.0`、启用、`applied/active`；安装内容与仓库一致 | **通过** |
| T5 | 重启并加载 GitHub 安装版本后检查插件页/菜单 | 插件仍启用；侧栏菜单再次出现红色「删除会话」 | **通过** |
| T6 | 交接归档时检查历史一次性测试会话的磁盘痕迹 | 三个测试会话 ID 对应的日志目录与投影缓存文件均不存在；截图/菜单确认不影响主会话 | **通过** |
| T7 | 2026-12-30 对 `index.js`、`client.js`、`package.json` 做静态验证 | 见上节，全部退出 0 | **通过（有限范围）** |

T3 使用的测试会话 ID：`session-e71eedd3-cff1-4387-a698-988be423cbbe`。删除前当时观察到其目录存在，投影缓存 JSON 存在（约 29 KB）；删除后条目从侧栏消失，归档日再次检查目录与缓存均不存在。

历史拒绝测试的另外两条一次性会话：`session-80a9eeca-f671-4ef0-943d-beb55b160e18`、`session-90368a8b-1c6e-4581-90b2-d62cc01f2433`。它们是生命周期捕获生效前的样例；归档日日志目录与投影缓存均不存在，侧栏也不再显示。没有把这些历史一次性会话作为任何用户数据删除证据之外的用途。

## 4. 仅代码实现/审查，未逐一实机验证

以下行为在 `index.js` 中有明确分支，也是 README/架构声明的预期，但本次开发结束前没有逐项构造并记录端到端测试：

| 分支 | 预期 | 代码位置 |
| --- | --- | --- |
| 删除当前会话 | `FORBIDDEN`/403；UI 显示“无法删除当前正在查看的会话” | `deleteSession` 入口；客户端 error kind `current` |
| 目标 Agent `status !== 'idle'` | `IN_USE`/409；不调用 dispose、不碰磁盘 | `index.js:658-672` |
| 有 live 或已存储的子会话 | `IN_USE`，要求先删子会话 | `index.js:638-656, 689-702` |
| 半挂在 `sessions`/`agents` 之一 | `UNAVAILABLE`，提示重启 | `index.js:660-663` |
| `dispose()` 失败或 15 秒超时 | `UNAVAILABLE`，不进入磁盘删除 | `closeIdleAgent`、`index.js:673-685` |
| 其他 Host 持写租约 / `SessionAlreadyOwnedError` | `IN_USE`，不删除 | `index.js:733-745` |
| Windows `rename` 遇 EPERM/EACCES/EBUSY | `IN_USE`，不递归删原目录 | `index.js:753-764` |
| 目标目录为符号链接、层级异常、越出持久化 root、非 jsonl 后端 | 拒绝，不删除 | `resolveSessionDirectory`、`index.js:714-731` |
| 非 POST、错误 Content-Type、超过 8 KiB、非法/未知字段、非法 ID | 405/415/413/400，不进入删除 | handler、`readBody`、`parsePayload` |
| 不可信 Host/Origin/远端地址、DSH requestRejection | 401/403，不进入删除 | `guardRequest`、`gateRequest` |
| 投影缓存/工作区/自动续聊清理失败 | 日志删除仍成功，但响应 `warnings` 非空；UI 目前只显示成功并刷新 | `cleanupArtifacts` |
| 路径校验失败或租约获取失败 | 相应 4xx/5xx，不删除数据 | 同上 |

其中一部分保护被意外情况间接观察到：T2 的首次拒绝证明“无合法公共句柄时不硬删”，并非证明所有分支都已覆盖。

## 5. 未测试范围

- macOS、Linux、其他 DSH 桌面/CLI 形态。
- DSH 0.3.0-rc.4 之外任何版本；不兼容时可能表现为包装器无法安装、清理 warning 或缺少注入服务。升级后不应假设沿用。
- 自动化单元/集成/E2E 测试、覆盖率与 CI；仓库当前没有测试脚本。
- 多标签页、多客户端同时操作用户界面；只有跨进程写租约的设计级保护。
- 非 UTF-8 路径、长路径/MAX_PATH、重解析点、只读目录、磁盘满、断电或 rm 中途失败后的恢复；rename tomb 只是缩小窗口，不是事务日志。
- `warnings` 在 UI 的显式呈现；当前响应包含 warnings，成功路径不会展示给用户。
- 当前会话判定被恶意同源调用伪造 `currentSessionId: null` 的威胁场景；这是信任边界，见架构文档。
- GitHub 自动 license 徽章/分类的准确性；已确认许可文本和包元数据，不依赖平台自动分类。

## 6. 发布前人工回归步骤

> 使用一次性 DSH profile 或至少使用新建的一次性会话。不要为了测试删除当前唯一正在使用的会话。

### A. 安装与入口

1. 在目标 DSH 安装包并启用；确认插件页标题、描述、图标正常。
2. 必要时刷新页面；确认侧栏行操作和 `…` 菜单都显示「删除会话」。
3. 打开多个会话，确认不是只对某一个会话显示入口。
4. 点击入口但不确认：确认框标题、目标会话标题、Session ID 正确；点击取消，侧栏不变。

### B. 核心真实删除

1. 新建一次性测试会话，发一条只产生简单回复的消息并等待完成。
2. 切换到另一个会话，让测试会话成为空闲非当前会话（**不重启 DSH**，这样才能验证本次运行捕获的句柄）。
3. 打开测试会话 `…` → 删除会话 → 确认。
4. 预期：删除成功，页面刷新，侧栏不再有该条目；查看 Host 日志可看到 `closed idle session … before deletion` 与 `removed session …`。
5. 在 DSH 数据目录核对 `<sessions-root>/<projectDir>/<sessionId>/` 不存在、`storages/session_projcache/sessions/<sessionId>.json` 不存在。不要误删其他会话；先记录 ID 再核对。

### C. 拒绝路径（当前未自动化）

逐项建独立用例并记录实际 HTTP 响应与最终文件状态：

- 当前会话：尝试删除当前正在看的会话，应失败且保留。
- 运行中：选一个正在回复/执行工具的非当前会话，应提示停止并等空闲，不强制中断。
- 子会话：有活跃子会话或持久子会话的父会话，应拒绝先删子。
- 半挂/无句柄：模拟插件热启用前已恢复的会话，应提示重启；重启后不先打开直接删除。
- 其他 Host 租约：在另一个 Host 运行时打开同一 profile 的会话，尝试删除应 403/409 类拒绝而不删文件。
- 路径安全与非 JSON 后端：在隔离测试数据上构造符号链接、越界位置或 sqlite 后端快照，必须拒绝。
- dispose 超时/失败：用故障注入或测试替身模拟，不得删除日志目录。

### D. 升级 DSH 后额外检查

1. 对照 [`05-dsh-api-notes.md`](05-dsh-api-notes.md) 检查 hook/service 是否仍存在、客户端 slots id 是否仍存在。
2. 检查 `engines.dsh` 与版本；不要直接放宽兼容声明。
3. 跑 A、B、C；检查 Host 日志没有新的 `capture` 包装失败或 cleanup warnings。
4. 如果版本引入官方删除 API，优先改用它并保留前端确认/错误体验，而不是继续依赖内部方法。

## 7. 证据文件

- [`evidence/checks-2026-12-30.txt`](evidence/checks-2026-12-30.txt)：实际静态检查输出快照。
- [`evidence/sidebar-before-plugin.png`](evidence/sidebar-before-plugin.png)：安装前放大截取的 DSH 侧栏局部，只保留本次开发的一条测试会话与开发会话。
- [`evidence/menu-with-delete.png`](evidence/menu-with-delete.png)：本地开发阶段打开会话 `…` 菜单，底部出现红色「删除会话」的裁剪放大图。
- [`evidence/final-github-install-menu.png`](evidence/final-github-install-menu.png)：GitHub 来源安装并重启后最终检查时，会话 `…` 菜单的裁剪放大图；只保留插件相关 UI，未公开其他会话和右侧面板。
- [`archive-manifest.json`](archive-manifest.json)：文件哈希与排除项机器清单。

归档时另对文档交付物做了自检（不涉及运行时）：

- 运行 `verify-archive.ps1 -WriteManifest` 生成清单，再运行默认校验模式，退出码 0；最终清单列出 27 个文件，全部存在且字节数/SHA-256 匹配，工作树没有未列出的非忽略文件。
- 在 `D:\dsh-workspaces\df\.research\` 下的临时副本上做两项负向检查：篡改 `README.md` 后校验以退出码 1 报告大小/SHA-256 不匹配；增加未列入清单的 `docs/development/unlisted.txt` 后校验以退出码 1 报告存在未登记文件。临时副本随后删除，未改动正式仓库内容。

截图用于证明 UI 入口和开发轨迹，不等于自动化测试报告；裁剪、来源与证据边界见 [`evidence/README.md`](evidence/README.md)。完整逐项输出仍以本文件和项目源码为准。
