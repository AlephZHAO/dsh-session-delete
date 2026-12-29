# dsh-session-delete · 会话删除

<img src="icon.svg" width="72" align="right" alt="dsh-session-delete icon">

一个为 **DeepSeek Harness（DSH）桌面版** 添加「删除会话」功能的社区 Web UI 插件。

在侧栏的会话菜单里点一下，确认后即可从这台电脑上永久删除一段会话历史。**它只删除 DSH 的会话记录，不动你的工作区文件。**

[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-lightgrey.svg)](LICENSE)
![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.4-blue.svg)

> 本项目是社区插件，不是 DeepSeek 官方功能。许可证为 **CC BY-NC-SA 4.0**：可自由使用、修改和分享，但**不得用于商业用途**，且须署名并以相同许可证共享。详见[许可证](#许可证)。

## 能做什么

- 在每条会话的操作菜单里增加 **删除会话 / Delete session**。
- 删除前弹出确认框，清楚显示要删除的会话标题和 ID；点「取消」不会发送请求。
- 确认后永久删除该会话的本地聊天记录、投影缓存，以及 DSH 中对应的自动续聊标记和工作区关联。
- 当前正在查看的会话、正在运行回复的会话会被拒绝，不会强制中断。
- 已停止但之前打开过的非当前会话，会先通过 DSH 自己的生命周期接口安全关闭，再删除文件。
- 支持浅色和深色主题，提供中文与英文界面文案。

## 安装

### 系统要求

- **DSH Desktop 0.3.0-rc.4**（插件声明 `engines.dsh: ^0.3.0-rc.4`，其他版本未经验证）
- 目前已在 **Windows** 实机验证；代码本身不含 Windows 专用逻辑，但 macOS / Linux 尚未实机测试。

### 从 GitHub 安装（推荐）

把下面这段 GitHub 标识告诉 DSH Agent，或在 DSH 的「插件 → 添加插件」中输入仓库地址：

```text
github:AlephZHAO/dsh-session-delete
```

等价的完整地址：

```text
https://github.com/AlephZHAO/dsh-session-delete
```

也可以让 Agent 调用插件管理器：

```json
{ "action": "install_bundle", "target": "github:AlephZHAO/dsh-session-delete" }
```

安装完成后：

1. 确认 DSH 的「插件」页面里出现了 **会话删除**（包名 `@alephzhao/dsh-session-delete`），并且开关已打开。
2. 如果页面没有显示删除入口，刷新一次页面（`Ctrl+R` / `Cmd+R`）。
3. **安装完成后重启 DSH 一次。** 重启后新打开或新建的会话都会被插件自动接管；重启前已经打开的会话无法被安全关闭，需要重启后再删。

> 本包没有构建脚本，也没有第三方 npm 依赖。若 Plugins 页面显示标题、描述或图标缺失，请刷新页面或重新启用插件。

### 从源码本地安装

适合想修改代码的开发者：

```powershell
git clone https://github.com/AlephZHAO/dsh-session-delete.git
```

然后在 DSH 中通过插件管理器安装这个目录的绝对路径，或者使用「插件 → 添加插件」选择该目录。不要手工编辑 profile 里的文件，让插件管理器负责安装。

## 使用

1. 在侧栏找到要删除的会话，打开它的操作菜单（`…`）。
2. 点击红色的 **删除会话**。
3. 核对弹窗中的会话标题和 ID，确认后点击 **删除**。
4. 会话从侧栏消失，它的本地历史也随之删除。

如果操作被拒绝，提示会告诉你是哪种情况：

| 提示 | 原因 | 怎么办 |
| --- | --- | --- |
| 无法删除当前正在查看的会话 | 你正在看这个会话 | 先切换到别的会话，再删它 |
| 会话仍在运行 | 它正在回复或执行任务 | 等它停止并进入空闲状态，再删除 |
| 该会话是在插件接管生命周期之前打开的 | 插件启用前它已经被 DSH 打开 | 重启 DSH，**不要先打开它**，直接删除 |
| 会话有子会话 | 它是其他会话的父会话 | 先删除子会话，再删父会话 |
    
## 它如何工作

DSH 0.3.0-rc.4 没有官方“删除会话”接口。本插件由两部分组成：

- **Host 端**（`index.js`）：在已登录的 DSH Web 服务上增加一个仅本机可用的 POST 接口，校验请求后清理会话的本地记录。
- **Client 端**（`client.js`）：通过 DSH 的侧栏插槽增加菜单项、确认弹窗、错误提示和删除后的列表刷新。

删除一个**非当前、空闲**的会话时，Host 端会先调用 DSH 公共 `AgentHandle.dispose()` 优雅关闭它，再确认它已从内存注册表移除，最后才删除磁盘文件。这样不会留下占用写入权限的“僵尸会话”。

### 删除范围

会清理：

- 会话日志（当前 JSONL / zstd 持久化格式）
- 会话投影缓存
- 工作区中的会话引用、置顶/归档记录（若存在）
- 自动续聊标记（若存在）
- 插件捕获到的该会话实时 AgentHandle

**不会删除**：

- 工作区里的源码、文档、图片或任何其他文件
- 其他会话
- 导出件、备份或日志里的副本

### 安全设计

- **永久删除，没有回收站。** 确认弹窗是唯一防误删保护。
- 只接受 `POST`，校验 `Origin` / `Referer`，并复用 DSH 自己的 Web UI 登录保护；没有新增未认证入口。
- 只接受合法的会话 ID，严格限制访问目录，拒绝路径穿越。
- 不强制停止运行中的会话，不删除当前正在查看的会话，不删除有子会话的父会话。
- 不访问网络，没有遥测，不读取浏览器配置或令牌。
- 图标与所有资源随包分发，没有外部链接。

## 已知限制

- 只支持 DSH Desktop **0.3.0-rc.4**。它依赖的 Host API 不是长期稳定接口，升级 DSH 后可能需要适配。
- 安装后需要重启一次 DSH，才能保证所有会话都能被插件接管生命周期。
- 运行中的会话不能被插件强制终止；请先自行停止它。
- 当前只在 Windows 上做了真实删除测试。
- 删除后无法通过插件恢复。

## 许可证

本项目采用 **[Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International](LICENSE)**（`CC-BY-NC-SA-4.0`，署名—非商业性使用—相同方式共享 4.0 国际）。

Copyright © 2026 AlephZHAO。版权与许可声明另见 [NOTICE](NOTICE)。

你可以：

- **分享**：复制并以任何媒介或格式分发本作品。
- **改编**：重混、转换、基于本作品创作。

但必须遵守：

- **署名**：注明原作者 AlephZHAO 并附上许可证链接，说明是否做了修改。
- **非商业性使用**：不得将本作品用于商业目的。
- **相同方式共享**：如果你改编了本作品，必须以相同许可证分发你的贡献。

> 说明：由于禁止商业使用，这属于**公开源码的非商业许可证**，不是 OSI 定义下的开源许可证。完整法律文本见 [LICENSE](LICENSE)（官方文本来自 Creative Commons）。

## English quick start

**dsh-session-delete** adds a confirmed **Delete session** action to the DeepSeek Harness (DSH) Desktop sidebar. It permanently removes the selected session's local history and leaves workspace files untouched.

**Requirements:** DSH Desktop `0.3.0-rc.4`. Live-tested on Windows only.

**Install from GitHub:** point DSH's plugin manager at `github:AlephZHAO/dsh-session-delete` (or the repository URL). Confirm the **Session Delete** plugin is enabled, reload the page if needed, and **restart DSH once** so every session's lifecycle can be observed.

**Use:** open the session's `…` menu, choose **Delete session**, review the title and ID in the confirmation dialog, then confirm. The current session and running sessions are refused. An idle, non-current session is gracefully closed through DSH's public `AgentHandle.dispose()` before its files are removed. Sessions that were already open before the plugin was enabled require a restart; delete them before reopening them after that restart.

**Deletion is permanent.** Only local session records are removed; workspace files, other sessions, exports, and backups are not touched. No telemetry or outbound network access.

**License:** [CC BY-NC-SA 4.0](LICENSE) — free to use, share, and adapt for noncommercial purposes with attribution and share-alike. This is a source-available noncommercial license, **not** an OSI-approved open-source license.

## 开发与验证

要求自带 Node.js 的 DSH 运行环境即可，无需安装依赖或构建。

```powershell
node --check index.js
node --check client.js
node -e "JSON.parse(require('fs').readFileSync('package.json','utf8'))"
```

包清单约束：

- `package.json` 中 `name` 为 `@alephzhao/dsh-session-delete`，与 `cordis.patch.yml` 的插件 `name` 一致。
- `cordis.patch.yml` 只插入一行：`id: dsh-session-delete`，`name: '@alephzhao/dsh-session-delete'`。
- `client.js` 以 `@alephzhao/dsh-session-delete` 为模块 id。
- `icon.svg` 是自绘的 64×64 垃圾桶图标，无脚本、无外部资源。

已完成的真实验证（DSH Desktop 0.3.0-rc.4，Windows）：

- 插件在 Plugins 页面成功加载并启用，侧栏菜单出现「删除会话」。
- 确认框正确显示目标会话标题和 ID。
- 对一个当前未查看但仍在 Host 内存中的空闲会话执行删除：先安全关闭 Agent，再删除文件，侧栏条目消失；磁盘上的会话日志目录和投影缓存均已不存在。
- 对无法安全释放的会话会拒绝并给出提示，不会损坏数据。

## 项目结构

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 端：AgentHandle 捕获、安全关闭、删除验证与磁盘清理 |
| `client.js` | Client 端：侧栏操作、菜单、确认弹窗、状态与刷新 |
| `cordis.patch.yml` | DSH bundle 声明，插入 `id: dsh-session-delete` 插件行 |
| `package.json` | 包名、许可证、仓库信息、DSH manifest 与导出 |
| `locale/zh.json`、`locale/en.json` | 插件管理器页面显示的中英文标题与描述 |
| `icon.svg` | 本地图标 |
| `LICENSE` | CC BY-NC-SA 4.0 完整许可证文本 |
| `NOTICE` | 版权与许可归属说明 |

## 工程交接与开发记录

插件运行时实现仍保持 1.0.0 发布时的行为；开发过程中形成的架构说明、实现与排障记录、验证证据、维护指南、DSH API 笔记和本地研究脚本，已整理在仓库的 [开发交接手册](HANDOFF.md)（入口）与 [`docs/development/`](docs/development/)（详细材料）。

交接包只发行本项目原创的记录与经过隐私裁剪的证据；从本机 DSH 安装包提取的第三方源码、官方文档副本、原始会话日志和未裁剪的桌面截图**没有**提交到仓库，原因与统计见交接手册。归档文件清单与 SHA-256 可用仓库自带的脚本复核：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\docs\development\verify-archive.ps1
```

## 参与贡献

欢迎提交 Issue 和 Pull Request：<https://github.com/AlephZHAO/dsh-session-delete/issues>

提交贡献即表示你同意以 CC BY-NC-SA 4.0 发布你的修改，并遵守“非商业性使用、署名、相同方式共享”的条件。请勿将本项目或衍生版本用于商业销售、付费托管或其他商业目的。

本项目按“现状”提供，不附带任何明示或暗示担保；删除操作不可恢复，使用前请自行评估风险。
