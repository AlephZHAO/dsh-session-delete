# DSH 接口观察笔记

> **性质说明：** 本文是开发时对 DSH Desktop **0.3.0-rc.4**（Windows）安装包的工程观察与设计摘要，不是 DeepSeek Harness 官方保证的公共 API 文档，也不包含上游实现源码或官方文档原文。接口名称和行为可能随版本变化；升级前应在本机重新核对。

## 1. 为什么需要这份笔记

开发这个插件时，官方上层功能还没有现成的“删除一个会话”操作。实现需要回答四个问题：

1. 会话记录存放在哪里，哪些数据随会话存在？
2. 为什么用户切走后目录仍可能被占用？
3. 如何在不读取会话内容、不破坏运行状态的情况下真正让它变冷？
4. DSH Web UI 如何加载一个临时插件并添加菜单、对话框？

下面的结论直接决定了当前实现的安全边界。

## 2. Host 插件如何接入

### 2.1 Cordis 生命周期

Host 模块导出 Cordis 插件，核心形态是 `name`、`inject` 与 `apply(ctx)`。本插件在 `apply` 中注册：

- 对 `agents` 方法的观察包装器，并通过 `ctx.effect` 注册卸载恢复；
- `ctx.on('agent/disposed', handler, { global: true })` 事件清理；
- `ctx.inject(['webServer'], callback)` 中注册路由，并由 `webCtx.effect` 随插件卸载释放。

Host 不把 `webServer` 作为顶层硬注入，而是可选注入；没有 server 的 Host 形态（例如纯 CLI）仍可加载插件而不立即报错，但删除接口在该形态不可用。服务查找采用容错 `ctx.get(key)`，再尝试直接属性，以适配不同 Cordis 上下文形态。

### 2.2 本地 Web 路由

DSH 的 `webServer.register` 接受路由描述，本项目使用：

```js
{
  kind: 'exact',
  path: '/__dsh-session-delete/delete',
  handler: (req, res) => { /* ... */ }
}
```

注册在这条已认证的 WebServer 上，避免新增独立端口或裸 HTTP 服务。请求还要检查 DSH 的 `connection.requestRejection(req)`；不同形态/版本可能没有该方法或返回不同结构，所以 `guardRequest` 在缺少它时退回本地 loopback/bindHost/Host/Origin 检查。即使已有上游认证，也保留方法、Content-Type、请求体上限、JSON 形状与 ID 校验。

### 2.3 打包与客户端加载

- bundle 用 `cordis.patch.yml` 的插入条目声明插件；Host 包名、条目 `name` 必须一致。
- Web 客户端不在 Host 的 Cordis 依赖图中直接 import，而是由 `dsh.client` 声明 `platform: 'web'` 和 `immediately: true`。客户端脚本调用现成的 `window.__ModuleLoader__.load({ id, factory })` 注册，id 必须与包名一致。
- `factory(require)` 可以从加载器取得 `react` 与可选的 `react-dom`；不是直接写浏览器全局 `React`，也不新增前端打包步骤。
- 客户端通过返回对象的 `inject: ['slots', 'sessions']` 获取 UI 插槽与服务。注入不可用会阻止客户端 apply，因此升级后“菜单不见了”首先要核对这两个名字。

## 3. 服务与数据结构观察

### 3.1 `agents`：内存中的 AgentRegistry

观察到的关键点：

- `agents.create(...)`、`agents.resume(...)`、`agents.createFromData(...)` 返回一个句柄对象，含 `agent` 和 `dispose()`。
- 句柄的 `agent.id` 对应会话 ID；Agent 有运行状态（代码只把 `'idle'` 当作可安全关闭），并随时间产生 `disposed` 事件。
- AgentRegistry 可以被 `get(id)` 按 ID 查 live Agent，也可 `list()` 枚举。
- **关键缺口：** 当前版本的 Session controller 调用创建/恢复并只保留 Agent，不保存返回的句柄。用户切换当前显示的会话不会自动调用该句柄的 `dispose()`；因此已打开的非当前会话也可能仍驻留。

插件处理：

1. 在 `create/resume/createFromData` 周围包一层透明观察器，先取得原调用者应得的结果，再记录 `agentId → handle`。
2. 不更改参数、返回值或异常语义；包装安装失败时删除逻辑宁可拒绝也不硬删。
3. 使用 `Symbol.for('@alephzhao/dsh-session-delete/live-handles/v1')` 挂在 `globalThis`。普通模块重载会重建局部 Map，而热重载需要找到已经捕获的旧句柄。
4. 收到 `agent/disposed` 时验证是同一个 Agent 对象再清除，避免迟到的旧事件删除新映射。
5. 删除时先从实时 sessions/agents 确认目标存在、空闲且两者不是半挂状态；句柄的 `agent` 必须严格等于当前实时 Agent，防止关闭一个已被替换的新实例。
6. 调用 `handle.dispose()` 并等待最多 15 秒；随后再次查两个实时注册表，仍未消失就视为未成功关闭，不能继续删文件。

这是“使用公共生命周期清理”的适配层，不是官方 API 稳定性承诺。若上游引入正式枚举/关闭句柄或删除会话的 API，应迁移过去。

### 3.2 `sessions`：实时会话列表

- `sessions.get(id)` 查当前 Host 内存中的实时会话对象；`sessions.list()` 枚举。
- 实时会话 header 中有会话 ID、`parentSession` 等字段；子关系用于拒绝删正在被引用的父会话。
- 客户端注入的 `sessions` 服务有 `list.getSnapshot()`，快照可按 `byId` 查条目。条目可带 `retainedBy.mainView` 计数与 `parentId`。插件用它找当前显示的主会话；若当前视图是子/旁路会话则沿父链上溯，防止误删正在看的根会话。
- “实时列表有”与“磁盘有”是两件事。仅 `sessions.get` 或仅 `agents.get` 存在属于半挂载，当前实现拒绝并要求重启。

### 3.3 `sessionPersistence` / persistence：磁盘事实来源

当前插件从 Host 服务读取（运行时也容错别称，核心是 `sessionPersistence`）：

| 成员 | 用途 | 重要返回值/风险 |
| --- | --- | --- |
| `root` | 持久化根目录 | 用于把目标严格限定在 root 下；为空时少一层校验，仍校验目录形状 |
| `list()` | 列出已存储会话快照 | 用于查所有持久子会话，不能只看实时列表 |
| `stat(id)` | 取单会话元数据快照 | 异常表示查询失败；无 snapshot/header 对应未找到；header.id 应符合请求 |
| `acquireWriteLease(header)` | 活跃日志的写租约 | 返回带 `release()` 的 lease，或抛“已被拥有/正在使用”的错误 |

观察到的 JSONL 布局（Windows 示例）：

```text
<USER_HOME>/.dsh/sessions/<project-directory>/<session-id>/
<USER_HOME>/.dsh/storages/session_projcache/sessions/<session-id>.json
```

其中 `<project-directory>` 在代码中按 `--<workspace>--` 形状或 `_no-cwd` 校验。`location.path` 是日志文件路径；插件只取其目录。`location.kind` 在看到时必须是 `jsonl`，其他持久化后端不尝试套用这套目录删除逻辑。

**为什么不信请求里的路径：** HTTP 只接受受限字符集 ID。真正目录来自 `stat`，随后 `path.resolve`、目录 basename、父目录形状、与 root 的对齐、`lstat` 普通目录/非符号链接全部通过才触碰磁盘。这样即使认证调用者传来奇怪 ID，也不能直接指定任意文件路径。

### 3.4 投影缓存 `sessionProjectionCache`

这是会话的派生检查点/索引加速数据，不是聊天记录本体。

- 观察到的存储项位于 `storages/session_projcache/sessions/<id>.json`。
- 运行时服务暴露 `table.delete(id)`，内部走自己的串行写链；直接删文件会绕开服务写队列，容易竞态。
- 若服务缺失或删除抛错，插件把它记录到 `warnings`，不会撤销已完成的日志目录删除。

### 3.5 工作区注册表 `workspaceRegistry`

工作区可能保存：

- 置顶/归档会话 ID：`unpinSession(id)`、`unarchiveSession(id)` 是当时可用的幂等清理方法；
- 各工作区实体的持久 `sessionIds` 成员：最终实现调用每个实体的 `detachSession(id)`，通过实体自己的公开变更入口移除成员。

注意：`index.js` 的 `cleanupArtifacts` 中历史注释可能仍写“无公开 API 清理 sessionIds”；以紧邻其后的实际代码为准：它会先列出 workspaces，再对存在 `detachSession` 的实体逐一调用。该能力是特性检测的，缺失时可能只依赖读取时按 header 索引过滤，升级时应确认旧引用是否真正隐藏。

### 3.6 自动续聊 `sessionAutoResume`

- 自动续聊可能在 `storages/session_auto_resume.json` 的 `running` 表里给会话留标记。
- 观察到的服务有内部 `forget(id)`、视图刷新 `publish()` 与写入 Promise `writes`。它们不是完整公共删除契约，所以当前实现全部特性检测；`forget` 存在才调用，调用 `publish` 并等待写入最多 1 秒，失败只记 warning。
- 若未来版本改变标记格式，应更新独立清理适配并补测试，不要直接手改 JSON 与并发服务抢写。

### 3.7 查询索引

`session-query` 的 SQLite 索引属于可重建派生数据。插件不直接改 SQLite；该索引有自己的 reconcile 逻辑来丢弃已不存在的日志行。删除后短时间内列表/搜索若仍显示陈旧结果，优先通过插件成功后的重载与宿主查询重建观察。

## 4. 为什么不用更直接的替代方案

| 方案 | 观察到的阻碍 | 本项目的取舍 |
| --- | --- | --- |
| 只删日志文件 | 驻留 Agent 仍写句柄/租约，Windows 常报占用或留下重写风险 | 先捕获并 `dispose()`，再拿写租约、改名删除 |
| 强制 `process.kill` / 终止 Host | 粗暴影响无关会话，中断正在执行的工具和持久化 | 绝不采用；运行中拒绝，空闲用所属 Agent 生命周期关闭 |
| 修改 Session controller 或读取 `persistence` 私有字段找 handle | 内部结构非接口，版本稍变即崩溃或误放错对象 | 不触碰私有字段；拿不到公共 handle 就提示重启 |
| 等待 DSH 自动关闭旧会话 | 切换视图并不会关闭；恢复的 Agent 会驻留 | 透明捕获返回的句柄，是当前版本最小侵入方案 |
| 直接改 `session_auto_resume.json` / projcache JSON | 绕过服务串行写队列，产生竞态 | 优先服务自己的 `table.delete`/`forget`/实体方法；失败显式警告 |
| 自起 HTTP/WebSocket 服务或修改官方源码 | 多端口、安全面、升级维护成本高 | 用现有认证 webServer + 原生客户端 slot，不改安装包 |
| 把 sessionIds 数组整表清空或重写元数据 | 影响其他会话或绕过实体不变量 | 只调幂等的逐 ID 操作；缺失能力记录 warning |

## 5. Web 客户端插槽观察

最终 `client.js` 注册三个 slot：

| 插槽名 | 注册 id | order | 读到的关键 props/用途 |
| --- | --- | ---: | --- |
| `sidebar.workspaces.session.row.action` | `dsh-session-delete.row` | 300 | 会话行悬停快捷操作；使用会话 ID、标题与事件，先阻止默认导航 |
| `sidebar.workspaces.session.menu.item` | `dsh-session-delete.menu` | 500 | `…` 菜单项；点击后关闭原菜单并打开插件全局弹窗 |
| `shell.overlay` | `dsh-session-delete.dialog` | 1000 | 全页唯一确认框与错误/进行中状态 |

`ctx.slots.inject(name, () => ctx.slots.register(...))` 返回释放句柄，插件卸载时自动撤销。组件以 `factory(require)` 里的 React 创建元素而不使用 JSX，因此没有编译步骤；样式用内联 CSS 对象与 DSH CSS 变量，尽量融入主题。

可优先 Portal 到 `document.body`；若 `react-dom`/`createPortal` 不可用或运行异常则退回 slot 树。全局 overlay 比绑定到某个菜单更不容易随菜单提前卸载。

### 5.1 UI 可观察性约定的自有 hook

这些是**本插件**加在 DOM 上的属性，不是 DSH 官方契约：

- 行操作 `data-dsh-session-delete="row"`；
- 菜单项对应 `menu`；
- 弹窗 `dialog` 与按钮/状态 `cancel`、`confirm`、`error`、`status` 等；
- 确认按钮带目标 `data-session-id`，可用于真实 UI 自动化断言。

## 6. 适配时的优先核对顺序

1. `cordis.patch.yml`/package manifest 是否仍被接受，client loader id 是否一致。
2. `ctx.inject`/`ctx.effect`/`ctx.on(..., {global:true})` 与 `ctx.get` 服务访问是否仍可工作。
3. AgentRegistry 方法、返回句柄、id 字段、状态值与 disposal 是否仍符合预期。
4. sessions/agents `get/list`、header 的 `parentSession`、Agent 的 `session.header` 等形状。
5. persistence 的 `root/stat/list/location/acquireWriteLease` 与 `jsonl` 形状。
6. 三个派生清理服务的公开/私有方法仍存在；尤其重新判断 `detachSession` 与 `forget` 是否可被替代。
7. `sessions.list.getSnapshot()` 的当前视图信息、三个 slot 名、Props 与 React loader 是否仍可用。

不要只做“安装无报错”的冒烟测试。生命周期与租约问题只有在一个**新建并捕获的真实会话**上完成删除，且核对侧栏、磁盘、缓存后才算验证。

## 7. 如何重新开展版本调研

仓库归档了本地 ASAR 查看探针 [`research-tools/asar-probe.js`](research-tools/asar-probe.js) 和开发时包清单 [`research-tools/pkg-list.txt`](research-tools/pkg-list.txt)。`list/cat/grep` 只读；`extract` 会写入你显式给出的本地目录，应在被忽略的 `.research/` 中使用。请只读取你合法持有的本地 DSH：

```powershell
$node = 'D:\Program Files\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
& $node .\docs\development\research-tools\asar-probe.js list dsh 6 | Select-String 'package.json$'
& $node .\docs\development\research-tools\asar-probe.js grep 'AgentRegistry' dsh 50
```

探针的安装路径常量按当前 Windows 安装预设，其他安装位置需在本地副本调整。研究时提取的第三方包与文档只放本机忽略目录，不要把上游源码复制到公开 issue、README 或本仓库。结论用自己的话记录，并注明 DSH 版本、平台与验证方式。完整用法见 [`research-tools/README.md`](research-tools/README.md)。
