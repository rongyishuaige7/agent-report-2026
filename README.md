# agent-report-2026 — 2026 年度 AI 编程报告

**[打开在线演示 →](https://rongyishuaige7.github.io/agent-report-2026/)**（页面里的数据是编的）

[![npm version](https://img.shields.io/npm/v/@rongyi7/agent-report-2026.svg)](https://www.npmjs.com/package/@rongyi7/agent-report-2026)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node >= 18.18](https://img.shields.io/badge/node-%3E%3D18.18-brightgreen.svg)](package.json)

面向开发者的多端 Coding Agent 年度报告开源工具。零外部依赖、全程本地只读扫描、生成前硬脱敏、生成后交付单文件离线 HTML（打孔卡交互 + 高清全景长图/战绩卡片双海报导出）。

![拉灯绳关灯与项目封条演示](docs/screenshots/demo.gif)

## 直接复制发给你的本地 Agent

无需克隆仓库，直接把下面任一段 Prompt 复制发给 **Claude Code / Antigravity / Codex / DSH / OpenCode / Orca / Cursor** 即可自动出片：

### 标准版（推荐 · 先盘点项目确认脱敏，再出片）

```text
请帮我生成 2026 年本地 Coding Agent 年度报告，严格按以下 3 步执行（全程本地只读、严禁读取 .env / auth.json / 密钥 / Cookie、严禁上传数据、不要自己手写解析脚本或翻看工具源码）：

1. 盘点并问清隐私：执行 `npx -y @rongyi7/agent-report-2026@latest scan --year 2026 --tz Asia/Shanghai`（国内超时加 `--registry=https://registry.npmmirror.com`；npx 报 EPERM 说明沙箱不许写 npm 缓存，给三步命令都在最前面加 `npm_config_cache="$PWD/agent-report-2026-output/.npm-cache"` 重试）。不要读盘打开 inventory.json，直接把 stdout 返回的客户端、时间范围和 topProjects（p1~p12）整理成简表给我，然后暂停等我一次回复：回「全公开」或「自动脱敏」，或指定排除/代号/打码编号、敏感词、海报样式（panorama/card）及是否隐藏费用。若重试后仍被沙箱拦截，或 totalSessions 为 0，立即停止并说明原因，严禁编造数据；若返回 warnings 请原样告知。
2. 一行脱敏采集（超时设为 300 秒）：把我的回复直接转成参数运行 `npx --offline @rongyi7/agent-report-2026 collect --year 2026 --tz Asia/Shanghai [--auto-safe] [--exclude ...] [--alias ...] [--mask ...] [--redact ...] [--hide-cost] [--poster panorama|card]`（未提及项按默认，不要追问第二轮）。不要读完整 facts.json，只用 stdout 返回的精简 brief。
3. 渲染离线报告：仅根据 brief 撰写平实中文洞察 JSON（personaTitle ≤14字、verdict ≤80字、promptStyleHeadline ≤14字、promptStyleNote ≤40字、moments[2~3条，每条 date（事件当天；全年累计写「2026 年度」，不要挂在某一天）、title ≤18字、desc ≤55字，区分单日算力巅峰 heaviestTokenDay 与单日高频 busiestDay，严禁还原已排除/打码名]、nextYearTip ≤50字；写长了卡片会截断；verdict 和 promptStyleNote 写观察和习惯，不复述卡片上已有的会话数、token、天数），通过 `npx --offline @rongyi7/agent-report-2026 render --insights-stdin` 管道生成单文件离线网页（Windows PowerShell/CMD 请先写入 ~/agent-report-2026-output/insights.json 再传 `--insights`）。完成后若环境允许直接执行返回的 openCommand 帮我打开，并附上 HTML 路径（提醒我网页封条仅遮画面和导出图，外发 HTML 原文件需在采集时硬脱敏）。
```

### 超短转发版（适合微信群 / 朋友圈 / 私信直接复制）

```text
帮我生成 2026 年本地 Coding Agent 年度报告（全程本地只读、不碰任何密钥、不上传数据）：先跑 `npx -y @rongyi7/agent-report-2026@latest scan --year 2026 --tz Asia/Shanghai`（超时加 `--registry=https://registry.npmmirror.com`）把项目清单发我确认打码/排除；确认后用 `npx --offline @rongyi7/agent-report-2026 collect` 按我要求脱敏采集；最后仅据 brief 写中文年度洞察（总结写观察和习惯，不堆数字，字数按 brief 里的 insightLimits）并通过 `npx --offline @rongyi7/agent-report-2026 render --insights-stdin` 生成离线网页并帮我打开。
```

<details>
<summary><b>30 秒极速版（自动脱敏敏感目录，不中断追问，一步出片）</b></summary>

```text
请帮我极速生成 2026 年本地 Coding Agent 年度报告（自动脱敏敏感工作区，全程本地只读离线，不中断追问，严禁读取 .env / auth.json / 密钥 / Cookie，严禁外传数据，不要翻看工具源码；如重试后仍被沙箱拦截，或 totalSessions 为 0，立即停止并回报原因，如有 warnings 原样告知）：

1. 执行脱敏采集（超时设为 300 秒；如只自己看想保留全部原名，可去掉 `--auto-safe`）：`npx -y @rongyi7/agent-report-2026@latest collect --year 2026 --tz Asia/Shanghai --auto-safe`（国内超时加 `--registry=https://registry.npmmirror.com`；npx 报 EPERM 说明沙箱不许写 npm 缓存，给两步命令都在最前面加 `npm_config_cache="$PWD/agent-report-2026-output/.npm-cache"` 重试）。
2. 不要读取完整 facts.json，直接根据 stdout 返回的 brief 撰写平实中文洞察 JSON（personaTitle ≤14字、verdict ≤80字、promptStyleHeadline ≤14字、promptStyleNote ≤40字、moments[2~3条，每条 date（事件当天；全年累计写「2026 年度」，不要挂在某一天）、title ≤18字、desc ≤55字，区分单日算力巅峰 heaviestTokenDay 与单日高频 busiestDay]、nextYearTip ≤50字；写长了卡片会截断；verdict 和 promptStyleNote 写观察和习惯，不复述卡片上已有的会话数、token、天数，缺失指标不编造），通过 `npx --offline @rongyi7/agent-report-2026 render --insights-stdin` 生成离线单文件网页（Windows PowerShell/CMD 请先写入 ~/agent-report-2026-output/insights.json 再传 `--insights`）。完成后如环境允许直接执行 openCommand 打开，并附上 HTML 路径（提醒网页封条仅遮画面与导出图，外发原 HTML 需在采集时硬脱敏）。
```

</details>

<details>
<summary><b>English Prompt (3-Step Privacy-First)</b></summary>

```text
Generate my 2026 local Coding Agent Year in Review in 3 fast steps (read-only local scan only; never read .env, auth.json, credentials, tokens, or cookies; never upload data; never write ad-hoc parsers or read the tool's source):

1. Metadata scan & privacy check: run `npx -y @rongyi7/agent-report-2026@latest scan --year 2026` (add `--registry=https://registry.npmmirror.com` if npm times out; if npx fails with EPERM the sandbox blocks the npm cache, so retry with `npm_config_cache="$PWD/agent-report-2026-output/.npm-cache"` in front of all three commands). Do not read inventory.json—present a concise table of detected clients, dateRange, and topProjects (p1..p12) from stdout, then pause for one reply: `public` / `auto-safe`, or specific exclude/alias/mask IDs, redact keywords, poster style (`panorama`/`card`), and whether to hide cost. If the retry is still blocked by the sandbox, or totalSessions is 0, stop and report why without fabricating data; surface any warnings verbatim.
2. Hard-redacted collect (set a 300s timeout): map my reply to flags and run `npx --offline @rongyi7/agent-report-2026 collect --year 2026 [--auto-safe] [--exclude ...] [--alias ...] [--mask ...] [--redact ...] [--hide-cost] [--poster panorama|card]` (use defaults for omitted items, no second round). Do not read full facts.json—use only `brief` from stdout.
3. Render offline HTML: compose insights JSON from `brief` (`personaTitle`, `verdict`, `promptStyleHeadline`, `promptStyleNote`, `moments` [2-3 items with `date` (the day it happened; use `2026` for whole-year totals), `title`, `desc`; highlight `heaviestTokenDay` separately from `busiestDay`, never reintroduce excluded/masked names], `nextYearTip`; stay within `brief.insightLimits`, counted in Chinese characters, so English may use twice as many letters; `verdict` and `promptStyleNote` are for observations and habits, not for the sessions, tokens and days the cards already show) and pipe into `npx --offline @rongyi7/agent-report-2026 render --insights-stdin` (on Windows PowerShell/CMD, write `~/agent-report-2026-output/insights.json` and pass `--insights`). Open the file using the returned `openCommand` if supported, report the HTML path, and remind me that in-page seal tapes only mask the screen and exported PNGs.
```

</details>

> 完整提示词文件也存放在 [prompt/](prompt/) 目录（标准中文版 [PROMPT.zh-CN.md](prompt/PROMPT.zh-CN.md)、超短版 [PROMPT.short.zh-CN.md](prompt/PROMPT.short.zh-CN.md)、极速版 [PROMPT.quick.zh-CN.md](prompt/PROMPT.quick.zh-CN.md)、英文版 [PROMPT.en.md](prompt/PROMPT.en.md)）。

## 效果预览

| 日间纸卡（逐张读 + 读数尺） | 关灯夜览（拉绳点亮多端色光） |
| :---: | :---: |
| ![日间打孔卡](docs/screenshots/deck-day.jpg) | ![夜间多端灯色](docs/screenshots/deck-night.jpg) |
| **尾卡与双形态高清海报导出** | **摊开全景（全年热力图 + 分端筛选）** |
| ![双海报导出](docs/screenshots/finale-posters.jpg) | ![摊开全景视图](docs/screenshots/spread-night.jpg) |

## 核心特性

- **多端统一聚合（单端亦可顺畅出片）**：一次汇总 Claude Code、Antigravity（含多实例与真实工作区/模型映射）、Codex（支持 `CODEX_HOME`、新版 SQLite 与 `rollout_path` 按日拆分）、DSH（支持 v1~v4 多帧拼接 `.zstd` 原生解压与 fork 防重）、OpenCode（兼容 `session_v2` / `session_message`）、Orca（自动按 `providerHandleChain` 防重）、Cursor（含 AI 代码贡献比）以及非排除项目的本地 Git 提交统计。即使本机只装了其中任意一个客户端，页面与双海报也会自动切为单端视角。
- **跨日按事件日拆日**：精准区分「单日算力巅峰（`heaviestTokenDay`）」与「单日高频协作（`busiestDay`）」，不把跨多天长会话的累计 Token 虚堆到创建日。一次会话跨几天，就在这几天各算开工一天，所以每日会话数相加会大于会话总数。
- **双保险隐私脱敏**：
  - 采集阶段在数据进入模型上下文与写入 HTML 前物理替换敏感名称与关键词，口头禅和上级目录里出现的已隐藏项目名也一并替换；
  - 参数、配置字段、项目名或编号写错会直接报错并停止，不会带着没生效的规则出报告；
  - 项目编号 `p1`、`p2`… 以最近一次同年份 `scan` 打印的为准，用编号写规则前要先跑过 `scan`（清单不在默认位置时用 `--inventory` 指定）；
  - 网页右上角的「脱敏」给项目名贴上封条（口头禅里提到的也会遮住），路径和费用一并收起，导出的图片同步；点单个项目名可以只贴这一个。
  - 封条只管画面和图片。要把 HTML 文件本身发给别人，请在采集时用 `--alias`、`--mask` 或 `--exclude`，真名才不会写进文件。
- **一叠打孔卡**：首张卡上，一个孔就是开工的一天；其余统计卡片都写明每个孔代表多少次。
  - 「逐张读」由一把尺子逐行往下读，自动翻页，卡片可以拖、甩、点；「摊开看」把全年铺在桌上，可以只看一个客户端，也可以逐天、逐小时查看；
  - 拉右上角的灯绳关灯，孔里亮起当天主力客户端的颜色；
  - 键盘：`←` `→` 翻页，`↑` `↓` 逐行读，`空格` 停或继续，`Home` `End` 到首尾，`L` 开关灯。
- **文案长短都放得下**：AI 写的句子超出卡片时，先略微缩小字号，再放不下就用省略号收尾，「摊开看」里始终是全文。`collect` 的摘要会给出每段的字数上限（`insightLimits`），`render` 遇到超长的句子会在 `warnings` 里点名。
- **两张海报**：年度全景长图（1080×1920，含全年每一天）与精选战绩卡片（1080×1440），按当前的灯光和封条导出 PNG。右下角印有本项目的 GitHub 地址和二维码。

## 支持的本地数据源

| 数据源 | 读取位置（全程只读，严禁触碰凭证文件） |
| :--- | :--- |
| Claude Code | `~/.claude/projects/*/*.jsonl` 及多实例 `~/.claude-*/projects/*/*.jsonl`，连同子代理日志 `agent-*.jsonl` 与 `<会话>/subagents/`（>32MB 自动流式解析，剔除 `tool_result` 轮次虚高；子代理用量并入所属会话，分叉会话重复的内容只计一次） |
| Antigravity | `~/.gemini/antigravity*/{conversation_summaries.db, brain/*/logs/transcript.jsonl}`（子代理用量并入发起它的会话） |
| Codex | `$CODEX_HOME`、`~/.codex/` 及多实例 `~/.codex-*/` 下的 `state_5.sqlite`、`thread_history_1.sqlite` 及 `sessions/**/*.jsonl` |
| OpenCode | `$XDG_DATA_HOME/opencode/opencode.db`、`~/.local/share/opencode/opencode.db`（兼容 macOS/Windows 数据目录、`session_v2` 与 `session_message`；按每条回复的日期拆分用量） |
| DSH | `$DSH_HOME/sessions/` 与 `~/.dsh/sessions/*/*/*.jsonl(.zstd)`（支持 v1~v4 多帧拼接 `.zstd` 原生解压、fork 继承事件防重、`(turn, step)` 用量去重与 `workspace.json` 工作区映射） |
| Orca | `~/Library/Application Support/orca/`、`~/.config/orca/`、`%APPDATA%/orca/` 下的 `agent-session-domain.db`（自动防重，不重复统计已有原生客户端记录） |
| Cursor | `~/.cursor/ai-tracking/ai-code-tracking.db` |
| Local Git | 仅针对非排除的本地活跃工作区执行只读 `git log --numstat`（同一仓库的多个 worktree 与克隆按提交去重；传 `--no-git` 可关闭） |

> 推荐运行环境：Node.js 22.15+（自带原生 `node:sqlite` 与 `zlib.zstdDecompressSync`，零依赖即可完整读取 SQLite 与 DSH `.zstd`）。Node 18/20 会自动回退本机 Python 3 / `sqlite3` / `zstd` CLI；缺失依赖、目录无权读取、数据库损坏或 Git 超时都会在输出 `warnings` 中明确提示。

## 手动 CLI 与 Skill 用法

### 作为 Skill 安装

将 `skills/agent-report-2026/` 拷贝到对应客户端的 skills 目录，在对话里直接让它生成年度报告。

### CLI 直接运行或体验演示

默认产物自动保存在 `~/agent-report-2026-output/`（无需额外传 `--out`）。沙箱不许写这个目录时，会自动改存到当前文件夹的 `agent-report-2026-output/`（自带 `.gitignore`，不会混进仓库提交），并在 `warnings` 里说明；后两步在同一个文件夹里运行就能接上：

```bash
# 不扫描本机任何文件，直接生成一份演示报告体验打孔卡与双海报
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
npm run pages      # 改过页面后，重新生成在线演示 docs/index.html
npm pack --dry-run
```

## License

[MIT](LICENSE)
