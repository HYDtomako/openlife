<p align="center">
  <img src="web/mark.svg" alt="OpenLife logo" width="88" />
</p>

<h1 align="center">OpenLife</h1>

<p align="center">
  <strong>本地优先、可安全自进化的个人 AI 工作台（Windows 优先 · 复用本机 AI CLI）</strong>
</p>

<p align="center">
  简体中文 | <a href="README_en.md">English</a>
</p>

[![观看 OpenLife 演示，时长 2 分 16 秒](docs/openlife-demo.jpg)](https://raw.githubusercontent.com/HYDtomako/openlife/main/docs/openlife-demo.mp4)

[观看演示（MP4，2 分 16 秒）](https://raw.githubusercontent.com/HYDtomako/openlife/main/docs/openlife-demo.mp4) · 看 chef 如何分配任务，以及 OpenLife 如何按需添加跨助手收藏功能。

---

OpenLife 是一个运行在你自己电脑上的个人 AI 工作台：直接和默认总助手 `chef`（或你组建的多助手团队）对话，在卡片上查看结果、回复、确认变更、管理目标与日程。全部数据保存在本机 SQLite 与 Markdown 文件中，仅监听 `127.0.0.1`，无需云端部署，也无任何遥测上报。

> **状态说明**：OpenLife 当前处于 `v0.1.0` 早期开源阶段，目前以 **Windows 10/11** 为优先适配与测试平台，也非常欢迎社区共同完善 **macOS / Linux** 体验。

## 核心特性

- **卡片式协作，而不只是线性聊天**：围绕 `会话`、`建议`、`日历`、`配置` 四个视图组织日常工作，支持多助手分工、定时任务、目标复盘与分级主动提醒。
- **复用本机 AI CLI，无需重复付费或配置云端中转**：自动检测并调用本机已安装登录的 **Codex CLI** (`codex`)、**Claude Code** (`claude`) 或 **Antigravity CLI** (`agy` / `antigravity`)，可在配置页随时重新检测与切换默认引擎。
- **工作台自进化（默认开启，可随时关闭）**：直接用自然语言让助手调整界面或扩展专属小模块。所有源码修改都在隔离的 Git worktree 中完成，依次经过静态校验、Node.js `--permission` 沙箱两次试运行与自动化回归测试，并在卡片上经你确认后热切换生效；若不希望助手修改源码，可在「配置」中一键关闭。
- **安全的回滚与出厂重置**：异常启动自动回滚到上一个稳定版本；系统托盘随时提供「撤销上次源码修改（回滚稳定版）」和「重置程序到出厂基线（保留数据）」，个人数据完整保留。
- **本地活记忆**：助手会静默维护结构化的 Markdown 活记忆（区分助手专属与全局共享，支持撤销）。
- **零遥测、纯本地**：桌面应用内置 Node.js 24 运行时，开箱即用；不上传任何统计或心跳数据。

## 快速开始

### 方式一：Windows 桌面应用（推荐）

1. 前往本仓库的 **[GitHub Releases](https://github.com/HYDtomako/openlife/releases)** 页面下载最新安装包 `OpenLife-Setup-x.x.x.exe`（或免安装压缩包）。
   > 提示：由于当前版本尚未购买商业代码签名证书，Windows SmartScreen 首次运行时可能会弹出风险提示，点击「更多信息 → 仍要运行」即可；若更倾向透明运行，也可使用下方方式二从源码启动。
2. 安装并启动后，OpenLife 会自动初始化全新本地工作台与默认助手 `chef`，并自动检测本机已安装的 AI CLI 引擎。
3. 关闭窗口后应用会最小化到系统托盘，后台定时任务与主动提醒继续运行；右键托盘图标可一键打开、回滚版本、重置基线或完全退出。

### 方式二：从源码运行（网页模式）

前置要求：**Node.js >= 24**、**Git**。

```powershell
npm ci
npm run build
npm start
```

Windows 用户可直接双击 **OpenLife.cmd** 自动启动并打开本地工作台；停止服务可双击 **Stop-OpenLife.cmd** 或运行 `node launcher.mjs --stop`。

### 前置要求：本机 AI CLI 引擎

OpenLife 通过本机已安装并登录的 AI 命令行工具完成推理与执行。使用前请在本机安装并登录以下任意一种 CLI：

- **Codex CLI** (`codex`)
- **Claude Code** (`claude`)
- **Antigravity CLI** (`agy` / `antigravity`)

如果首次启动后才安装或登录 CLI，可在首页引导卡片或「配置」页面点击「重新检测引擎」并切换默认引擎。

## 安全模型与边界

关于完整的安全机制与漏洞反馈流程，请查看 [SECURITY.md](SECURITY.md)。核心原则如下：

- **仅限本机访问**：HTTP 服务与内部 MCP 桥接仅绑定 `127.0.0.1`，每次启动生成独立会话令牌 (`x-openlife`)，并启用同源校验与严格 CSP。
- **自进化多层防护**：隔离 worktree 修改 → 静态语法与依赖检查 → 在临时数据目录和 Node.js `--permission` 文件系统权限限制下试运行两次（检验迁移幂等性）→ 自动化测试门禁 → 卡片人工确认 → 异常自动回滚。
- **权限说明**：一旦你确认应用某次自进化源码改动，新代码会在当前本地系统用户权限下运行；如果你不希望助手改动程序源码，可在「配置」中关闭「允许助手修改工作台源码（自进化）」。
- **内置防护与脱敏**：网页抓取工具内置 SSRF 防护（拦截回环、`localhost`、`file://` 及内网地址），日志与抓取内容自动脱敏常见密钥/Token 模式。

## 数据、备份与重置

- **个人数据位置**：
  - Windows：`%LOCALAPPDATA%\OpenLife\data\`（含 `openlife.sqlite` 本地数据库、Markdown 记忆目录与 `server.log`）
  - macOS：`~/Library/Application Support/OpenLife/data/`
  - Linux：`${XDG_DATA_HOME:-~/.local/share}/openlife/data/`
  - 可通过环境变量 `OPENLIFE_DATA` 自定义数据目录（开发调试或演示录屏时推荐隔离目录）。
- **备份数据**：备份前请先完全退出 OpenLife，再复制整个 `data` 目录。
- **回滚或重置程序（保留个人数据）**：
  - 托盘右键选择「撤销上次源码修改（回滚稳定版）」，或双击 **Undo-OpenLife.cmd**。
  - 若需恢复到安装包初始代码，可在托盘选择「重置程序到出厂基线（保留数据）」，该操作会清空已演化的后端模块、自进化依赖和临时工作区，同时完整保留所有个人数据。
- **作为新用户彻底从零开始**：先完全退出 OpenLife（托盘右键「退出 OpenLife」或运行 `node launcher.mjs --stop`），再删除整个 `%LOCALAPPDATA%\OpenLife` 目录后重新启动。

## 本地开发与桌面打包

需要 **Node.js >= 24**：

```powershell
# 安装依赖、构建前端并运行测试
npm ci
npm run build
npm test

# 启动桌面端开发模式（需先安装 desktop/ 依赖）
npm --prefix desktop ci
npm run desktop:dev

# 打包 Windows 桌面应用
npm run desktop:pack   # 输出免安装目录 desktop/release/win-unpacked
npm run desktop:dist   # 输出安装包 desktop/release/OpenLife-Setup-0.1.0.exe
```

更多目录结构与协作说明请查看 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 灵感来源与致谢

OpenLife 的卡片式多助手交互形态、审批门禁以及“工作台可自我编辑进化”的产品理念，深受 [Matt Abate](https://mattabate.com) 开源的 **[mattabate/life-distributable](https://github.com/mattabate/life-distributable)**（MIT License）的启发，在此向原作者致谢。

在此灵感之上，OpenLife 采用完全独立的 **Node.js 24 + SQLite + React 19 + Electron** 技术栈实现，并围绕个人本地使用体验加入了以下自有设计与差异化特性：

| 维度 | `life-distributable` | `OpenLife` |
| --- | --- | --- |
| 运行环境与门槛 | 面向 Mac / Linux 常驻主机 + Tailscale + iOS/Mac 原生端（需 Xcode / Apple Developer 账号） | **Windows 优先，开箱即用**：内置 Node 24 的 Electron 桌面端，免 Tailscale，几分钟即可体验 |
| AI 引擎支持 | 基于 Claude Code | 自动检测并支持 **Codex CLI / Claude Code / Antigravity CLI** 多引擎切换 |
| 自进化安全流 | 会话直接落地本地提交并重启构建 | 隔离 Git worktree + Node `--permission` 沙箱双次试运行 + 回归测试 + 卡片人工确认 + 托盘一键回滚与出厂重置，且支持配置页一键关闭 |
| 记忆与隐私 | 专注远程协作与可选统计心跳 | 内置 Markdown 活记忆，**纯本机 `127.0.0.1`、零遥测** |

> 注：OpenLife 为独立开源项目，与 `mattabate/life-distributable` 及其作者无官方隶属关系。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
