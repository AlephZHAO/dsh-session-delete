# 调研工具与包清单

这里保存开发时使用的最小原创辅助材料，便于接手者在新的 DSH 版本上重复调研。它们**不是运行时依赖**，不会进入安装包。

## `asar-probe.js`

这是本次开发时写的本地 ASAR 查看探针，归档内容与工作区 `.research/asar-probe.js` 相同。DSH Desktop 的这部分实现打包在 Electron ASAR 中；探针直接解析 ASAR 头/索引并读取指定条目，不需要安装额外 npm 包。

### 前置条件

- Node.js（本机用的是 DSH 随附 v24.22.3）。
- 一个你合法持有并可读取的 DSH 安装。
- 脚本第 9–10 行预设了 Windows 路径：

  ```js
  const ASAR = 'D:/Program Files/DeepSeek Harness/resources/app.asar';
  const UNPACKED = 'D:/Program Files/DeepSeek Harness/resources/app.asar.unpacked';
  ```

  不同安装位置、平台或版本应复制脚本到本机忽略目录后修改常量，不要把机器专属路径改回公共仓库。归档的探针是开发机预设版本。

### 用法

```powershell
$node = 'D:\Program Files\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
$probe = '.\docs\development\research-tools\asar-probe.js'

# 只列目录/文件元数据，不打印文件内容
& $node $probe list dsh 3

# 输出某个文件的文本到 stdout；请自行筛选，不要整目录公开倾倒
& $node $probe cat dsh/package.json

# 在指定目录下按正则扫描文本文件，限制命中数
& $node $probe grep 'AgentRegistry' dsh 50

# 有写入行为：把子树筛选提取到本机忽略目录
& $node $probe extract dsh "D:\dsh-workspaces\df\.research\ds" 'package\.json$'
```

命令说明：

| 命令 | 参数 | 行为 |
| --- | --- | --- |
| `list` | `<prefix> [depth]` | 从 ASAR 头读取条目，stdout 打印 `D`/`F` 前缀、路径和文件大小；默认 depth 1 |
| `cat` | `<internal/path>` | 读取单个文件到 stdout；目录或不存在会报错退出 |
| `grep` | `<regex> <prefix> [maxMatches]` | 在 `.js/.mjs/.cjs/.d.ts/.json/.yml/.yaml/.md/.txt` 中对行做不区分大小写匹配；默认最多 200 命中，行内容截断到 500 字符 |
| `extract` | `<prefix> <dest> [relRegex]` | **写文件**到 local dest；可按相对路径正则过滤 |

退出码：正常 0；未知命令 1；指定前缀/文件不存在或 `cat` 目标是目录 2。stdout 为查询结果，stderr 是条目/命中计数或错误信息。

### 版权与安全

- `list/cat/grep` 是只读操作；`extract` 只应写入 `.research/` 等被忽略目录。
- 提取到的 DSH 程序源码、官方文档和第三方包受其原许可约束，不属于本仓库 CC BY-NC-SA 4.0 授权范围。公开仓库不包含 `.research/ds/` 或 `.research/dsh-doc-references/` 的提取内容。
- 探针只输出内容，不会联网、执行提取到的代码或修改 DSH 安装。不要运行来路不明的修改版；若未来要自动提取第三方源码，先明确许可。
- grep 可能命中压缩 bundle 中的用户数据/配置文字；公开引用前要人工审阅并只保留必要的原创结论。

## `pkg-list.txt`

这是开发时从 DSH Desktop **0.3.0-rc.4**（Windows）的 `app.asar` 中列出的 `dsh/node_modules` 目录路径清单，共 391 行，供接手者快速了解实现拆分和继续查找包。它由 `asar-probe.js` 的 `list` 操作产生；每一行都是以 `D ` 开头的目录条目，**不含文件大小或包内容**，也不含源码、凭据或用户会话内容。归档副本与工作区原件哈希一致。文件由 Windows PowerShell 重定向保存为 UTF-16LE（带 BOM）；为保持原始字节，`.gitattributes` 将它按二进制处理，用 `Get-Content` 等文本读取方式查看即可。

在升级版中不要假设这个清单不变；用探针重新 `list dsh 6`（或查看完整树）并核对实际依赖。更深入的 API 摘要见 [`../05-dsh-api-notes.md`](../05-dsh-api-notes.md)。
