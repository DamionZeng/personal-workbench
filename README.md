<div align="center">
  <img src="./src-tauri/icons/128x128.png" width="88" alt="个人工作台" />

  <h1>个人工作台</h1>

  <p>本地优先的 Windows 个人工作台 —— 任务、备忘、保险库、资料与 AI 助手，数据始终留在本机。</p>

  <p>
    <img src="https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black" alt="React 18" />
    <img src="https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Rust-1.77%2B-000000?logo=rust&logoColor=white" alt="Rust" />
    <img src="https://img.shields.io/badge/Platform-Windows-0078D4?logo=windows&logoColor=white" alt="Windows" />
  </p>
</div>

---

## 简介

个人工作台是一款基于 **Tauri 2** 的桌面应用，把日常会用到的任务、备忘、密码保险库、到期提醒、表格和文件索引收拢到一个界面里，并内置一个能直接操作这些数据的本地 AI 助手。

- **本地优先**：所有数据保存在本机 SQLite 数据库，无账号、无云端同步。
- **敏感数据加密**：保险库使用 Argon2id 派生密钥 + AES-256-GCM 加密，密钥只存在于 Rust 侧内存。
- **轻量常驻**：安装包体积小，支持托盘常驻、开机自启、全局快捷键唤出桌宠。
- **可扩展**：支持接入任意 OpenAI 兼容模型，并通过 Skill 与 MCP 扩展助手能力。

## 功能特性

| 模块 | 能力 |
| --- | --- |
| 仪表盘 | 便当盒式磁贴网格，卡片可自由拖拽、缩放，布局自动持久化；统计卡片可点击跳转；今日任务支持内联快速创建与拖拽排序；任务节奏折线图、完成概览、到期小票、最近备忘、保险库与标签一览 |
| 任务 | 多清单管理，日期 / 时间 / 优先级 / 标签，支持「明天 !高 #标签」快捷语法直接创建；右键新建与清单内新建；已完成任务归档展示；回收站可恢复 |
| 备忘 | Markdown 编辑器，左侧列表 + 右侧编辑区，标题就地编辑，`[[标题]]` 双向链接与反向链接，支持粘贴或拖入图片（≤ 10MB），置顶、标签、搜索与回收站 |
| 保险库 | 主密码解锁，内置账号密码 / API Key / 证件 / 银行卡 / 保单 / 服务器等模板与自定义字段；密码生成器；复制后倒计时自动清理剪贴板；解锁状态防截屏；空闲自动锁定；锁定即清空敏感剪贴板内容 |
| 到期与订阅 | 证件、保单、订阅等到期日统一管理，按截止时间排序并分级提醒；支持归档、转为任务、订阅续费记录；敏感条目需解锁后查看 |
| 资料 | 本地表格导入解析，表内全文搜索、查找与同名替换；文件仅保存路径引用，可用系统默认程序打开；批量导入、标签、回收站 |
| 剪贴板 | 自动记录最近 100 条、24 小时内的文本；疑似密码自动跳过；来自保险库的复制永不记录；可暂停记录或关闭功能 |
| 提醒中心 | 到期项与自定义提醒统一汇总，Windows 系统通知，免打扰时段，未读计数 |
| AI 助手 | 兼容 OpenAI 接口，多模型配置与默认模型；流式输出；通用 Agent 工具循环（最多 100 步），可读写任务 / 备忘 / 表格 / 文件索引，执行 Shell 与截屏等危险操作前需确认；消息支持复制与状态回退 |
| 桌宠 robo | 独立透明置顶窗口，不占任务栏，全屏任意拖动；`Alt+Space` 唤出；右键菜单；对话写入专属「robo」会话，与主窗口实时同步 |
| 插件 | Skill 市场（GitHub 公共技能仓库）、从 GitHub 或本地文件夹安装技能、MCP 服务管理；工具调用默认逐次询问，桌宠中拒绝危险操作 |
| 全局搜索 | 居中内联搜索框，统一检索任务、备忘、表格、文件、保险库标题、到期项与标签，结果就地展开 |
| 设置 | 个人资料与头像、外观、AI 服务、安全、剪贴板、提醒、启动与窗口、加密备份与恢复、数据目录迁移、回收站 |

## 安全与隐私

- **密钥派生**：主密码经 Argon2id（64 MiB 内存、3 轮、单线程）派生 32 字节 KEK。
- **数据加密**：保险库等敏感内容以 AES-256-GCM 加密后存入统一记录表，密钥不进入前端 JavaScript 层。
- **自动锁定**：可配置空闲时长自动锁定；锁定时清空密钥并清除残留的敏感剪贴板内容。
- **防截屏**：仅在保险库页面解锁状态下启用，不影响系统截图工具在其他页面的使用。
- **加密备份**：备份文件使用独立密码加密，打包数据库与技能目录；恢复支持覆盖与合并两种模式。
- **对话回退**：每轮对话前自动生成整库快照（SQLite `VACUUM INTO`）并备份技能目录，保留最近 60 轮，回退前二次确认。

> 首次使用后请立即在「设置 → 安全」中修改主密码，并启用自动锁定与剪贴板清理。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面框架 | Tauri 2（单实例、托盘、全局快捷键、透明窗口、资产协议） |
| 前端 | React 18 + TypeScript + Vite 6 + Zustand，自定义玻璃拟态样式 |
| 后端 | Rust + rusqlite（SQLite）、argon2、aes-gcm、arboard、chrono |
| 图标 | lucide-react |
| 表格解析 | SheetJS（xlsx） |

## 快速开始

环境要求：Windows 10/11、Node.js ≥ 18、Rust ≥ 1.77（MSVC 工具链）、WebView2 运行时。

```bash
# 安装前端依赖
npm install

# 启动开发环境（前端热更新 + Tauri 窗口）
npm run tauri dev
```

构建安装包：

```bash
npm run tauri build
```

产物位于 `src-tauri/target/release/bundle/`：

- `nsis/*.exe` —— NSIS 安装包
- `msi/*.msi` —— MSI 安装包

## 持续集成与发布

仓库内置 [build-windows.yml](.github/workflows/build-windows.yml)：

| 触发 | 行为 |
| --- | --- |
| push 到 `main` / `master`、Pull Request、手动触发 | 在 `windows-latest` 上构建，安装包上传为 Actions Artifact |
| push `v*` 标签 | 构建并自动创建 GitHub Release，附带安装包 |

发布新版本：

```bash
git tag v1.0.0
git push origin v1.0.0
```

标签名建议与 `src-tauri/tauri.conf.json` 和 `package.json` 中的 `version` 保持一致，如需自动同步版本号可另行接入版本管理工具。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl + K` | 聚焦全局搜索 |
| `Ctrl + B` | 收起 / 展开侧边栏 |
| `Ctrl + L` | 锁定保险库 |
| `Alt + Space` | 唤出桌宠并聚焦输入框（可在设置中修改） |

## 数据目录

默认数据目录：`%APPDATA%\com.damion.workbench`

```
com.damion.workbench/
├─ workbench.db        # SQLite 主数据库
├─ skills/             # 技能正文与辅助文件
├─ snapshots/          # 对话回退快照（保留最近 60 轮）
├─ backups/            # 自动 / 手动加密备份
└─ assets/             # 备忘图片等资源
```

数据目录可在「设置 → 数据与备份」中整体迁移，目录指针单独存放在 `%LOCALAPPDATA%\com.damion.workbench\data-location.txt`，因此数据目录可以整体拷贝到其他位置或磁盘。

## 目录结构

```
personal-workbench/
├─ .github/workflows/       # Windows 构建与 Release 工作流
├─ src/
│  ├─ pages/                # 仪表盘、任务、备忘、保险库、资料、助手、插件、设置…
│  ├─ agent/                # LLM 调用、工具定义、流式输出与 Agent 运行时
│  ├─ components/           # 通用组件、侧边栏、桌宠、AI 服务抽屉等
│  ├─ api.ts                # Tauri invoke 封装
│  ├─ store.ts              # Zustand 全局状态
│  └─ vaultTemplates.ts     # 保险库条目模板
├─ src-tauri/
│  ├─ src/api/              # 任务、备忘、保险库、表格、文件、MCP、Agent 等命令
│  ├─ src/crypto.rs         # Argon2id + AES-256-GCM
│  ├─ src/db.rs             # 数据库初始化与设置读写
│  └─ tauri.conf.json       # 窗口、托盘、打包配置
└─ public/robo-pet.html     # 桌宠页面
```

## 已知限制

- 构建与验证仅针对 Windows，其他平台的打包与行为未做保证。
- 剪贴板历史位于普通区，**明文存储**，仅记录文本。
- 资料中的文件只保存路径，不复制文件；原文件被移动或删除后需要重新关联。
- 对话回退只覆盖应用数据目录内的数据，通过 Shell、MCP 或第三方应用产生的外部修改无法回滚。
- 应用为单实例运行；关闭主窗口默认隐藏到托盘，可在设置中改为直接退出。

## 致谢

- [Tauri](https://tauri.app/) · [React](https://react.dev/) · [Vite](https://vite.dev/) · [Rust](https://www.rust-lang.org/)
- [lucide](https://lucide.dev/) 图标 · [SheetJS](https://sheetjs.com/) 表格解析
- Skill 市场数据来自 [anthropics/skills](https://github.com/anthropics/skills) 与 [vercel-labs/skills](https://github.com/vercel-labs/skills)

## 许可证

本项目暂未附带开源许可证文件，默认保留所有权利。
