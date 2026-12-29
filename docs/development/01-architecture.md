# 架构与实现说明

本文描述 `v1.0.0` / 基线提交 `64a67df` 的实现。行号指向当时的 [`index.js`](../../index.js) 与 [`client.js`](../../client.js)，后续改动后请以源码为准。

## 1. 总览

```text
┌──────────────────────────── DSH Desktop Web UI ────────────────────────────┐
│ client.js                                                                  │
│  会话行操作 / … 菜单项                                                      │
│       │ 点击                                                                │
│       ▼                                                                     │
│  shell.overlay 的确认框（显示标题 + sessionId，busy 时禁止重复提交）          │
│       │ 确认                                                                │
│       ▼                                                                     │
│  same-origin POST /__dsh-session-delete/delete                             │
│      { sessionId, currentSessionId }                                       │
└───────────────────────────────────┬─────────────────────────────────────────┘
                                    │ DSH Web 认证 / 请求围栏
┌───────────────────────────────────▼─────────────────────────────────────────┐
│ index.js（Cordis Host 插件）                                                 │
│  apply(ctx)                                                                 │
│   ├─ 观察 agents.create / resume / createFromData，捕获公共 AgentHandle       │
│   ├─ 监听 agent/disposed，清理句柄表                                         │
│   └─ 向 webServer 注册精确路径 POST handler                                  │
│                                                                             │
│  guardRequest → 方法/Content-Type/大小/JSON → deleteSession                 │
│    校验当前会话、子会话、运行状态                                            │
│    必要时 dispose 空闲非当前 Agent → 确认注册表已释放                         │
│    用 persistence.stat 获取目标 → 校验路径 → 获取写租约                       │
│    rename 到随机 tomb → rm 递归删除 → finally release lease                  │
│    best-effort 清理投影缓存、工作区引用、自动续聊标记                         │
└───────────────────────────────────┬─────────────────────────────────────────┘
                                    │
         ~/.dsh/sessions/…、storages/session_projcache/… 等本地数据
```

没有构建步骤、外部 npm 依赖、远程服务调用或遥测。Host 与 Client 的文件都可直接由 DSH 加载。

## 2. 打包与加载契约

- 包名：`@alephzhao/dsh-session-delete`；版本 `1.0.0`；`type: module`；`engines.dsh: ^0.3.0-rc.4`。
- `package.json#exports` 暴露 `.` → `index.js`、`./client` → `client.js`、`./locale/*.json`、`./icon` → `icon.svg`。
- `dsh.bundle.patch` 指向 `cordis.patch.yml`。补丁以 `- insert:` 插入单条插件，`id: dsh-session-delete`，`name` 与包名完全一致。
- `dsh.client` 声明 `platform: "web"`、`immediately: true`、`inject: []`。客户端不是 ESM `export`，而是调用 `window.__ModuleLoader__.load({ id, factory })`；模块 id 必须等于包名。
- `package.json#files` 是发布白名单，只包含运行时必需文件与 README/LICENSE/NOTICE。新增运行文件时记得加入；`docs/` 默认不进入包。
- 插件管理页的标题与描述来自 `locale/zh.json`、`locale/en.json`。客户端对话框与菜单文案另在 `client.js#STRINGS`，两处要一起维护。

## 3. Host 端

### 3.1 入口 `apply(ctx)`（`index.js:845-878`）

1. 创建 `shared`：可选 `bindHost`、`maxBodyBytes = 8192`、通过 `serviceOf(ctx, 'connection')` 取连接围栏。
2. 调用 `captureAgentHandles(ctx, liveHandlesForHost)` 安装观察包装器，并用 `ctx.effect(() => restoreCapture, ...)` 在卸载时恢复。
3. `ctx.on('agent/disposed', ..., { global: true })` 清理已 disposed 的句柄记录。
4. `ctx.inject(['webServer'], ...)` 中读取 `server.host`（或 `server.config.host`）作为可选 bind host；若为通配地址 `0.0.0.0` / `::` 则忽略，保留 loopback 限制。
5. 用 `webCtx.effect(() => webCtx.webServer.register({kind:'exact', path: ROUTE, handler}), ...)` 注册路由并随插件卸载撤销。

`ROUTE = '/__dsh-session-delete/delete'`。注册走普通带认证的 `webServer` 路由，没有新增无认证入口。

### 3.2 AgentHandle 生命周期捕获（`index.js:61-145`）

问题背景：

- 恢复过或创建过的会话在 Host 内存里保留一个 Agent；切到其他会话不会自动关闭它。
- Session controller 丢弃了 `AgentRegistry.create/resume/createFromData` 返回的 `AgentHandle`，因此插件没有正常引用可以释放它。
- 该 Agent 持有持久化写句柄/锁，直接删磁盘可能失败、留下不一致状态或在稍后被重新写入。

实现：

- `LIVE_HANDLES_KEY = Symbol.for('@alephzhao/dsh-session-delete/live-handles/v1')`，`globalThis[LIVE_HANDLES_KEY].handles` 是 `Map<agentId, handle>`。使用全局 symbol 是为了跨插件热重载保留已捕获句柄。
- 对 `agents.create`、`resume`、`createFromData` 分别保存原始函数并替换为同名 `async function wrapper(...args)`，其 `this` 与参数原样传递，`await original.apply(this,args)` 后返回原始结果；从 `handle.agent.id` 取 id，确认 `typeof handle.dispose === 'function'` 后记录 `id → handle`。捕获异常全部吞掉，只做 best-effort，不改调用者拿到的结果。
- `restoreCapture` 逆序恢复：只有在当前属性仍是包装器（`agents[method].name === 'wrapper'`）时写回原函数。服务代理不允许覆盖时静默跳过；删除仍会因缺少句柄而安全拒绝，不会绕过生命周期。
- `agent/disposed` 事件到来时只在 `handle.agent === agent` 时删除映射，避免旧句柄误删新对象。
- `closeIdleAgent(handle)`（`index.js:197-215`）与 `dispose()` 竞速，15 秒超时映射为 `UNAVAILABLE`，消息明确“未删除”。`dispose()` 抛错也映射为 `UNAVAILABLE`。

### 3.3 请求入口与围栏

路由 handler（`index.js:802-839`）按以下顺序 fail-closed：

1. 非 `POST` → 405，`Allow: POST`，响应码仍写 `BAD_REQUEST`（`index.js:805-812`）。
2. `guardRequest(req, shared)`：
   - 若 `connection.requestRejection(req)` 存在，则调用它；数字结果表示拒绝，401 归因 `unauthenticated`，其他归因 `untrusted`。调用抛错也按 403 拒绝。
   - 否则使用本地 `gateRequest`：socket 远端地址须为 loopback 或等于已知 bindHost；`Host` 主机也须 loopback 或等于 bindHost。
   - `Origin` 缺省时允许（这是同源请求与桌面外壳的兼容路径，仍受 DSH 认证保护）；`Origin: dsh-app://app` 允许；其他 Origin 必须协议为 http/https、主机相同、端口与 Host/连接端口一致，否则 403。
3. `Content-Type` 去掉分号参数后必须恰为 `application/json`，否则 415（`BAD_REQUEST`）。
4. 流式读取请求体，上限 `MAX_BODY_BYTES = 8192`；超限 413，读取失败 400。`readBody` 用 settled 防重复 resolve，并 drain 超限请求。

这些规则用于降低跨站与 DNS rebinding 类请求面。它们是纵深防御，不替代 DSH 自身的认证；不要在未重新做威胁建模时放宽。

### 3.4 请求体

```jsonc
{
  "sessionId": "session-…",       // 必填，字符串，非空，匹配 /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
  "currentSessionId": "session-…" // 可省略/null；字符串最长 200；空字符串视为缺省
}
```

- 顶层必须是 JSON 对象，且只允许这两个字段；未知字段、数组、非法 JSON、错误类型都返回 `BAD_REQUEST`。
- `sessionId === currentSessionId` 时在删除函数最前面返回 `FORBIDDEN`。
- **信任边界说明：** Host 没有独立的“浏览器当前视图”事实来源，当前会话防误删依赖客户端如实发送 `currentSessionId`。正常 UI 会从 `sessions` 服务快照（优先）或侧栏 DOM 高亮（回退）取得当前会话 ID。能携带合法认证与同源围栏蓄意伪造该字段的脚本属于受信页面内的调用者；本插件不承诺抵御已经完全控制同源页面或 Host 的攻击者。修复这个设计局限需要上游提供服务器侧当前视图信息或把“当前”改为仅 UI 层限制的明确产品决策。

### 3.5 删除算法 `deleteSession(ctx, sessionId, currentSessionId)`（`index.js:612-796`）

#### A. 先处理已驻留的 Agent 与子会话

1. 检查当前会话相等，拒绝。
2. 解析 `sessionPersistence`、`sessions`、`agents` 服务并检查所需方法存在，缺失 → `UNAVAILABLE`。
3. 遍历实时 `sessions.list()`：若某 live session 的 `header.parentSession === sessionId`，→ `IN_USE`（有 live 子会话）。
4. 遍历实时 `agents.list()`：除目标自身外，若某个 live agent 的 session/agent id 指向目标，或其 `session.header.parentSession === sessionId`，→ `IN_USE`。
5. `safeGet(sessions, id)` 与 `safeGet(agents, id)`：
   - 两者都不存在：cold session，进入磁盘删除。
   - 只有一个存在：半挂载，不可安全关闭 → `UNAVAILABLE`，提示重启。
   - 两者都存在：读取 `liveAgent.status`，非 `'idle'`（包括抛错/未知）→ `IN_USE`，要求用户先停止并等空闲。
   - 从全局句柄表取 `handle`；必须存在、`handle.agent === liveAgent` 且 `dispose` 是函数，否则 → `UNAVAILABLE`，中英文提示重启后在重新打开前删除。此即“插件接管前已打开”的情况。
   - `await closeIdleAgent(handle)`；成功后仅在映射仍指向该句柄时删除。再次 `safeGet` 两个注册表；任一仍返回对象 → `UNAVAILABLE`，不删除。
6. 枚举 `persistence.list()`；若任何**已存储**会话的 `header.parentSession === sessionId` → `IN_USE`，必须先删子会话。即使父会话图标已空，也拒绝破坏引用它的子会话。

这一步完成后目标要么从未驻留，要么已经由自己的生命周期关闭并从两个实时注册表消失。

#### B. 从 Host 元数据取目标并校验路径

1. `persistence.stat(sessionId)` 抛错 → `INTERNAL`；无 snapshot/header → `NOT_FOUND`；`header.id !== sessionId` → `INTERNAL`。
2. 必须存在非空字符串 `snapshot.location.path`；`location.kind` 若存在必须为 `'jsonl'`，其他后端（如 sqlite 的会话位置）→ `UNAVAILABLE`，不尝试猜测布局。
3. `resolveSessionDirectory`（`index.js:464-494`）：
   - `logPath = path.resolve(location.path)`，`dir = path.dirname(logPath)`，`dir` 的 basename 必须等于 `sessionId`。
   - `parent = path.dirname(dir)` 的 basename 必须匹配 `/^--.+--$/` 或等于 `_no-cwd`。
   - 若 `persistence.root` 非空，`path.dirname(parent)` 必须等于解析后的 root；即严格为 `<root>/<projectDir>/<sessionId>/`。
   - `lstat(dir)`：`ENOENT` 视为已被并发删除（exists=false，后面仍会尝试清理派生记录）；符号链接或非目录 → `INTERNAL`，明确拒绝。
   - 失败时一律在动任何文件前抛出。

#### C. 获取写租约并删除日志目录

1. 若目标存在且 `persistence.acquireWriteLease` 可用，`await acquireWriteLease(snapshot.header)`。错误分类：`SessionAlreadyOwnedError`、名称/代码/消息匹配 `already owned`/`already in use`/`is in use` → `IN_USE`（其他 Host 进程占用）；其他 → `INTERNAL`（无法锁定，未删除）。
2. `try`：
   - `parent = path.dirname(target.dir)`；`tomb = path.join(parent, `.${path.basename(target.dir)}.deleting-${randomBytes(6).toString('hex')}`)`。
   - `await fsp.rename(target.dir, tomb)`。`ENOENT` 当作并发消失，不设 renamed；`EPERM/EACCES/EBUSY` 映射 `IN_USE`（文件系统锁）；其他重新抛为 `INTERNAL`。
   - 仅当 renamed，`await fsp.rm(tomb, {recursive:true, force:true, maxRetries:2, retryDelay:100})`，然后记 `logDirectoryRemoved = true`。若 rm 自身失败，返回 `INTERNAL`；目录可能处于随机 tomb 名，不能假装成功。
3. `finally`：若拿到 lease，`await lease.release()`，失败吞掉（内核锁释放尽力而为）。`deleted.writeLease` 为 `'held-during-delete'` 或 `'unavailable'`。

#### D. 派生数据清理

`cleanupArtifacts`（`index.js:503-609`）只在日志目录阶段之后运行，所有分支尽力而为，失败写进 `warnings` 而非把整个 API 变成失败：

| 目标 | 调用 | 说明 |
| --- | --- | --- |
| 投影缓存检查点 `storages/session_projcache/sessions/<id>.json` | `sessionProjectionCache.table.delete(sessionId)` | 经服务自己的串行写链删除；服务/表不可用时警告可能的陈旧检查点 |
| 置顶记录 | `workspaceRegistry.unpinSession(sessionId)` | 幂等；失败记 warning |
| 归档记录 | `workspaceRegistry.unarchiveSession(sessionId)` | 幂等；失败记 warning |
| 持久工作区成员 `sessionIds` | 遍历 `await workspaceRegistry.list()`，对每个实体调用 `workspace.detachSession(sessionId)` | 公开、幂等、无竞态的实体变更；旧 Host 若没有该能力时无此清理，可能仅依赖查询索引读取过滤，需在升级验证时确认 |
| 自动续聊标记 `storages/session_auto_resume.json` | `sessionAutoResume.forget(sessionId)`，随后 `publish()`（若存在），等待 `auto.writes` 最多 1 秒 | 该服务无公开逐会话删除方法，`forget` 是特性检测的运行时方法；失败只警告 |

`session-query` 的 SQLite 索引是派生缓存，其自身 reconcile 会移除日志已消失的行。插件不直接改 SQLite。附件、导出、备份、工作区文件不属于清理范围。

### 3.6 HTTP 结果

成功 `200`：

```json
{
  "ok": true,
  "sessionId": "session-…",
  "deleted": {
    "logDirectory": true,
    "writeLease": "held-during-delete",
    "projectionCache": true,
    "autoResumeMarker": true,
    "workspaceArchiveCleared": true,
    "workspacePinCleared": true,
    "workspaceDetached": true
  },
  "warnings": []
}
```

`deleted.*` 的布尔表示该清理步骤已成功调用/完成（或日志本就不存在），不代表服务内部语义之外的数据被触及；`warnings` 非空时仍是成功删除，但需要向用户/日志体现残余引用风险。当前 UI 只消费成功与否；维护者排障时应看 Host 日志/直接接口响应。

失败格式 `{ "ok": false, "code": "…", "message": "…" }`；`CODE → 默认状态`：

| code | status | 典型原因 |
| --- | ---: | --- |
| `BAD_REQUEST` | 400（或 405/413/415 覆盖） | 方法、Content-Type、请求体、ID 格式、未知字段 |
| `FORBIDDEN` | 403（或 connection 返回的 401） | 当前会话、认证或 Origin/Host/远端围栏拒绝 |
| `NOT_FOUND` | 404 | 无此会话或无日志位置 |
| `IN_USE` | 409 | 运行中的 Agent、子会话、其他进程租约、文件系统锁；未捕获的旧驻留会话使用 `UNAVAILABLE` |
| `UNAVAILABLE` | 503 | 服务缺失、半挂载、dispose 超时/失败、无法安全释放、非 jsonl 后端 |
| `INTERNAL` | 500 | 元数据不一致、异常目录布局/符号链接、锁定失败、日志删除失败、未知错误 |

`sendJson` 设置 `content-type: application/json; charset=utf-8`、`cache-control: no-store`、`x-content-type-options: nosniff`、准确 `content-length`；已结束的响应不重复写。5xx 与意外错误会写 Host warn/info 日志，消息以 `dsh-session-delete:` 开头便于检索。

## 4. Client 端

### 4.1 模块与状态

- 通过全局 Web 模块加载器注册包名；从 `window.__ModuleLoader__` 的 `require` 获取 `react` 与可选 `react-dom`。`createPortal` 可用时把 overlay/dialog 挂到 `document.body`，失败回退到 slot 树内渲染。
- 自建极小外部 store：`state = { target, phase, error }`、`listeners: Set`、`subscribe()`、`set(patch)`；`useStoreState` 用 `React.useState/useEffect` 订阅。`phase` 为 `idle` / `busy` / `done`。
- `openDialog(target, trigger)` 记录 `sessionId`、`displayTitle` 和打开触发元素以便关闭后恢复焦点；busy 时忽略新打开；打开前清掉可能存在的刷新计时器。
- `closeDialog()` busy 时不允许关闭，防止请求中误触；`done` 后也不可重入。

### 4.2 三个插槽（`client.js:1220-1260`）

| Slot | 注册 id / order | 组件 | 作用 |
| --- | --- | --- | --- |
| `sidebar.workspaces.session.row.action` | `dsh-session-delete.row` / 300 | `SessionDeleteRowAction` | 悬停行时显示的垃圾桶快捷按钮，`data-dsh-session-delete="row"` |
| `sidebar.workspaces.session.menu.item` | `dsh-session-delete.menu` / 500 | `SessionDeleteMenuItem` | `…` 菜单红色条目，`role="menuitem"`，点击尝试关闭原菜单后打开弹窗 |
| `shell.overlay` | `dsh-session-delete.dialog` / 1000 | `SessionDeleteDialogHost` | 全局唯一确认框及结果/错误 UI |

三个 `ctx.slots.inject(slotName, () => ctx.slots.register(...))` 随插件卸载释放。服务注入声明为 `inject: ['slots', 'sessions']`。

两个入口都从 slot props 读取 `sessionId` 和 `displayTitle`，对事件 `preventDefault`/`stopPropagation`，不会先导航到被删会话。图标为内联 SVG 组件，颜色/圆角/危险背景使用 DSH 的 CSS 变量，跟随深浅主题。运行时文案根据 `<html lang>` / `body lang` / `navigator.language` 选择中文或英文，默认英文。

### 4.3 当前会话 ID

`getCurrentSessionId()`（`client.js:158-177`）：

1. 优先从注入的 `sessions` 服务取 `sessions.list.getSnapshot().byId`，找到 `retainedBy.mainView > 0` 的条目；如果它是 `subagent` 或 `side` 且带 `parentId`，沿父链上溯到主会话，防环用 `seen` Set。即使侧栏被面板盖住，该服务仍能给出正在看的会话。
2. 服务不可用或无可判断条目时，回退查询 DOM `[data-row-key^="session:"][aria-selected="true"]`。
3. 都没有则返回 `null`；Host 仍会检查实时 Agent 状态，但正常 UI 应尽量给出真实 ID。

### 4.4 确认、请求与错误

- 弹窗显示固定标题「删除会话？」、会话标题（空时可能有中性回退）、等宽 ID，以及两条警告：永久删本地聊天记录且无法恢复；工作区文件不受影响。
- 取消按钮 `data-dsh-session-delete="cancel"`，确认 `...="confirm"`，错误 `...="error"`，状态 `...="status"`，便于手工 DOM/自动化定位。
- 弹窗包含可访问性属性、焦点管理/焦点陷阱以及 `role=dialog` 结构；关闭后尝试把焦点还给触发元素。维护 UI 时不要只改样式而破坏键盘路径。
- `requestDelete(sessionId, currentSessionId)`（`client.js:354-425`）发 `fetch(DELETE_ENDPOINT, {method:'POST', credentials:'same-origin', cache:'no-store', headers:{Content-Type:'application/json',Accept:'application/json'}, body: JSON.stringify({sessionId,currentSessionId: currentSessionId || null})})`。
- `readResponsePayload` 先读文本再 JSON 解析，容忍空响应/非 JSON 文本；对网络失败、非 2xx、`ok:false`/`success:false`/`deleted:false`/非空 `error` 均按失败处理。
- `extractCode/extractMessage/classifyFailure` 兼容多种错误载荷形状：`IN_USE`/409 → 运行占用提示；`UNAVAILABLE`/503（包括插件接管前已打开的旧会话）→ 通用失败并保留 Host 的详细建议；403 且目标就是当前或消息含 CURRENT → 当前会话提示；认证/请求围栏导致的 403 归服务器错误；未知归通用失败。
- `performDelete()`（`client.js:427-466`）：捕获当前快照，置 busy；等待结果后确认弹窗目标未变，防止过期响应写错状态。成功 → `phase:'done'`，200 ms 后 `window.location.reload()`（失败时退回重设 `location.href`）。失败 → `phase:'idle'`，保留弹窗并展示错误，允许重试或取消。若请求抛异常则转换网络错误，不留下busy 锁死。

## 5. 安全与一致性边界

- **永久性**：没有回收站、备份、撤销。唯一人工确认点在前端，Host API 自身不要求额外口令。
- **授权**：基于 DSH 现有 Web 登录态与请求围栏；插件不读取浏览器配置文件或令牌，不保存凭据。
- **隐私**：无外部网络请求、无遥测。确认框仅在本地页面显示会话标题和 ID。
- **路径遍历**：request 中 sessionId 受限字符集；真正路径不由 sessionId 拼接，而来自 `persistence.stat` 并做目录 basename、父目录模式与 root 对齐检查。
- **竞态**：捕获句柄与 live agent 必须同一对象；dispose 后复查注册表；活跃目录持有写租约；rename+rm 缩小部分删除窗口。并发新子会话在枚举之后产生等极端竞态未做强事务化保证，属于 DSH 缺少原子删除 API 的固有限制。
- **部分成功**：日志目录已删但派生清理失败时会返回 `ok:true` + warnings；维护者/未来 UI 应呈现残余问题，不要将 warnings 当作零风险。
- **旧会话**：无公共句柄时不尝试通过私有字段释放，代价是必须重启一次；这是有意选择，避免破坏宿主内部状态。
- **不支持的存储**：只处理 `jsonl` 持久化布局；其他后端拒绝并需重新适配。
