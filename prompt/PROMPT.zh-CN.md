请帮我生成 2026 年本地 Coding Agent 年度报告，严格按以下 3 步执行，目标是最快、最少 token 出片：

【安全与执行约束】
1. 全程仅做本地只读扫描，严禁读取 `.env`、`auth.json`、密钥、Token、Cookie，严禁上传任何本地数据。
2. 未经我确认隐私规则前，严禁读取对话正文，也严禁生成最终报告。
3. 严禁自己手写解析脚本。CLI 探测顺序：若当前目录存在 `./bin/cli.mjs` 则直接用 `node ./bin/cli.mjs`；否则首次用 `npx -y @rongyi7/agent-report-2026@latest`（若国内网络拉取超时则附加 `--registry=https://registry.npmmirror.com`），后续步骤改用 `npx --offline @rongyi7/agent-report-2026` 避免重复联网。
4. 默认输出目录为 `~/agent-report-2026-output/`（切勿把中间文件或报告写进我当前的业务 Git 仓库）。
5. 若运行环境沙箱拒绝访问 `~/.claude`、`~/.codex`、`~/.gemini`、`~/.dsh`、`~/.local/share/opencode` 或 Orca 数据目录，立即停止并告知受阻路径，不要私自绕过或编造数据；若命令返回 `warnings` 字段，原样告知我。

【第 1 步：轻量盘点并一次问清隐私】
执行命令（只扫元数据，不读正文）：
`<CLI> scan --year 2026 --tz Asia/Shanghai`

该命令的 stdout 已直接返回 `clients`、`dateRange` 和 `topProjects`（Top 12），**不要额外打开读取 `inventory.json`**。直接给我看一份精简清单（客户端会话数、时间范围、编号 `p1`~`p12` 的项目名/会话数/敏感标记），然后暂停让我一次性回复：
- 直接回 `全公开` 或 `自动脱敏`（自动给标敏感项目换代号）
- 或指定：排除编号、代号/打码编号、需替换的敏感词、海报样式（`panorama` 全景长图 / `card` 战绩卡）、是否隐藏估算费用

如果我的回复未提及某项，按默认处理（未指名项目公开、显示费用、默认全景长图），**不要追问第二轮**。

【第 2 步：一行参数硬脱敏采集（预留至少 90 秒超时）】
将我的回复直接转成命令行参数运行（无需额外写 `privacy.json`）：
`<CLI> collect --year 2026 --tz Asia/Shanghai [--auto-safe] [--exclude p3,p5] [--alias p1=核心网关,p2] [--mask p4] [--redact 公司名,客户名] [--hide-cost] [--drop-excluded-totals] [--poster panorama|card]`

该命令的 stdout 已直接返回约 2KB 的脱敏摘要 `brief`（已省去 365 天明细），**不要读取完整 `facts.json`**。

【第 3 步：管道直出离线报告】
仅根据上一步 stdout 里的 `brief` 撰写中文洞察 JSON，包含字段：
- `personaTitle`：简洁有力的中文年度开发者称号（贴合作息与多 Agent 习惯，不浮夸）
- `verdict`：两句以内平实年度总结
- `promptStyleHeadline`、`promptStyleNote`：基于脱敏口头禅与平均指令长度的协作风格评价
- `moments`：2~3 条高光时刻数组（每条含 `date`、`title`、`desc`；优先用 `heaviestTokenDay` 讲单日算力巅峰、用 `busiestDay` 讲单日高频协作，严禁混淆两者，严禁编造缺失指标，严禁还原已排除或打码项目名）
- `nextYearTip`：一条务实的明年协作建议

直接通过 stdin 管道渲染（默认自动递增 `-v2` 不覆盖已有报告）：
```bash
<CLI> render --insights-stdin <<'EOF'
{ ...你的洞察 JSON... }
EOF
```
（若在 Windows PowerShell/CMD 环境，不支持 `<<'EOF'`，请改为先写入 `~/agent-report-2026-output/insights.json`，再执行 `<CLI> render --insights ~/agent-report-2026-output/insights.json`。）

完成后汇报最终 HTML 绝对路径与命令返回的 `openCommand`，并提醒我：网页里的封条只遮画面和导出的 PNG 图片，若要把 HTML 原文件发给别人，应在采集阶段用 `--exclude`、`--alias` 或 `--mask` 硬脱敏。
