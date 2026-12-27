# agent-report-2026 — 2026 年度 AI 编程报告

[![npm version](https://img.shields.io/npm/v/@rongyi7/agent-report-2026.svg)](https://www.npmjs.com/package/@rongyi7/agent-report-2026)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node >= 18.18](https://img.shields.io/badge/node-%3E%3D18.18-brightgreen.svg)](package.json)

面向中国与全球开发者的多端 Coding Agent 年度报告开源工具。零外部 npm 依赖、全程本地只读扫描、生成前硬脱敏、生成后单文件离线 HTML 交付，并支持高清全景长图与精选战绩卡片双形态 PNG 导出。

## 效果预览

| 日间纸卡（逐张读 + 读数尺） | 关灯夜览（拉绳点亮多端色光） |
| :---: | :---: |
| ![日间打孔卡](docs/screenshots/deck-day.jpg) | ![夜间多端灯色](docs/screenshots/deck-night.jpg) |
| **尾卡与双形态高清海报导出** | **摊开全景（全年热力图 + 分端筛选）** |
| ![双海报导出](docs/screenshots/finale-posters.jpg) | ![摊开全景视图](docs/screenshots/spread-night.jpg) |

## 核心特性

- **多端统一聚合（单端亦可顺畅出片）**：一次汇总 Claude Code、Antigravity（含多实例与真实工作区映射）、Codex（支持 `CODEX_HOME`、新版 SQLite 与旧版 JSONL）、OpenCode（兼容 `session_v2` / `session` 与 `session_message`）、DSH（原生支持 `.zstd` 会话归档）、Orca（自动按 `providerHandleChain` 剔除与原生客户端重复的会话）、Cursor（含 AI 代码贡献比）以及非排除项目的本地 Git 提交统计。即使本机只装了其中任意一个客户端，页面与双海报也会自动切为单端视角。
- **3 步极速出片**：
  - `scan` 与 `collect` 的标准输出直接返回精简 `topProjects` 与约 2KB `brief`（省略 365 天热力图），本地 Agent 无需二次读盘；
  - 隐私规则直接用命令行参数（`--auto-safe`、`--exclude`、`--alias`、`--mask`、`--redact`）一行传入，免手写配置文件；
  - `render --insights-stdin` 支持管道直接出片，默认产物隔离写入 `~/agent-report-2026-output/`，不污染业务 Git 仓库。
- **双保险隐私脱敏**：
  - 采集阶段在数据进入模型上下文与写入 HTML 前物理替换敏感名称与关键词，并对配置文件启用严格字段校验（拼错字段直接报错拦截，绝不静默漏脱敏）；
  - 网页右上角的「脱敏」给项目名贴上封条，路径和费用一并收起，导出的图片同步；点单个项目名可以只贴这一个。
  - 封条只管画面和图片。要把 HTML 文件本身发给别人，请在采集时用 `--alias`、`--mask` 或 `--exclude`，真名才不会写进文件。
- **一叠打孔卡**：首张卡上，一个孔就是开工的一天；其余统计卡片都写明每个孔代表多少次。
  - 「逐张读」由一把尺子逐行往下读，自动翻页，卡片可以拖、甩、点；「摊开看」把全年铺在桌上，可以只看一个客户端，也可以逐天、逐小时查看；
  - 拉右上角的灯绳关灯，孔里亮起当天主力客户端的颜色；
  - 键盘：`←` `→` 翻页，`↑` `↓` 逐行读，`空格` 停或继续，`Home` `End` 到首尾，`L` 开关灯。
- **两张海报**：年度全景长图（1080×1920，含全年每一天）与精选战绩卡片（1080×1440），按当前的灯光和封条导出 PNG。

## 支持的本地数据源

| 数据源 | 读取位置（全程只读，严禁触碰凭证文件） |
| :--- | :--- |
| Claude Code | `~/.claude/projects/*/*.jsonl` 及多实例 `~/.claude-*/projects/*/*.jsonl`（>32MB 自动流式解析，剔除 `tool_result` 轮次虚高） |
| Antigravity | `~/.gemini/antigravity*/{conversation_summaries.db, brain/*/logs/transcript.jsonl}` |
| Codex | `$CODEX_HOME`、`~/.codex/` 及多实例 `~/.codex-*/` 下的 `state_5.sqlite`、`thread_history_1.sqlite` 及旧版 `sessions/**/*.jsonl` |
| OpenCode | `$XDG_DATA_HOME/opencode/opencode.db`、`~/.local/share/opencode/opencode.db`（兼容 macOS/Windows 数据目录、`session_v2` 与 `session_message`） |
| DSH | `$DSH_HOME/sessions/` 与 `~/.dsh/sessions/*/*/*.jsonl(.zstd)`（支持 v1~v4 多帧拼接 `.zstd` 原生解压、fork 继承事件防重、`(turn, step)` 用量去重与 `workspace.json` 工作区映射） |
| Orca | `~/Library/Application Support/orca/`、`~/.config/orca/`、`%APPDATA%/orca/` 下的 `agent-session-domain.db`（自动防重，不重复统计已有原生客户端记录） |
| Cursor | `~/.cursor/ai-tracking/ai-code-tracking.db` |
| Local Git | 仅针对非排除的本地活跃工作区执行只读 `git log --numstat`（传 `--no-git` 可关闭） |

> 推荐运行环境：Node.js 22.15+（自带原生 `node:sqlite` 与 `zlib.zstdDecompressSync`，零依赖即可完整读取 SQLite 与 DSH `.zstd`）。Node 18/20 会自动回退本机 Python 3 / `sqlite3` / `zstd` CLI；若缺失依赖会在输出 `warnings` 中明确提示。

## 快速开始

### 方式一：复制 Prompt 发给你的本地 Agent（推荐）

- **标准隐私确认版（推荐对外分享前使用）**：复制 [prompt/PROMPT.zh-CN.md](prompt/PROMPT.zh-CN.md)（英文版见 [prompt/PROMPT.en.md](prompt/PROMPT.en.md)）发给 Claude Code、Codex 或 Antigravity，仅 3 条命令、1 轮确认即可出片。
- **30 秒一键出片版（自动脱敏不暂停）**：复制 [prompt/PROMPT.quick.zh-CN.md](prompt/PROMPT.quick.zh-CN.md)，直接自动代号化敏感目录并一步生成离线网页。

### 方式二：作为 Skill 安装

将 `skills/agent-report-2026/` 拷贝到对应客户端的 skills 目录，在对话里直接让它生成年度报告。

### 方式三：CLI 直接运行或体验演示

默认产物自动保存在 `~/agent-report-2026-output/`（无需额外传 `--out`）：

```bash
# 无需克隆仓库，直接生成一份演示报告体验打孔卡与双海报
npx -y @rongyi7/agent-report-2026@latest demo --year 2026

# 1. 元数据预扫（不读正文，stdout 直接输出客户端与 Top 12 项目）
npx -y @rongyi7/agent-report-2026@latest scan --year 2026 --tz Asia/Shanghai

# 2. 一行参数硬脱敏采集（stdout 直接返回 ~2KB 精简摘要 brief）
npx --offline @rongyi7/agent-report-2026 collect --year 2026 --tz Asia/Shanghai \
  --auto-safe --exclude p5 --alias p1=核心网关 --redact 公司名 --poster panorama

# 3. 管道直接渲染离线单文件报告（自动递增 -v2，绝不覆盖历史成片）
# Windows PowerShell/CMD 请改为：npx --offline @rongyi7/agent-report-2026 render --insights ~/agent-report-2026-output/insights.json
cat <<'EOF' | npx --offline @rongyi7/agent-report-2026 render --insights-stdin
{
  "personaTitle": "深夜多兵种指挥官",
  "verdict": "全年稳定推进多项目交付。"
}
EOF
```

## 本地验证与发版检查

```bash
npm test
npm pack --dry-run
```

## License

[MIT](LICENSE)
