请帮我极速生成 2026 年本地 Coding Agent 年度报告（一步到位版，自动脱敏敏感工作区，全程本地离线，不中断追问）：

1. 安全约束：仅本地只读扫描，严禁触碰 `.env`、`auth.json`、密钥、Token、Cookie，严禁外传数据；输出保留在默认隔离目录 `~/agent-report-2026-output/`，不污染当前业务仓库。如遇沙箱拦截本地客户端目录，立刻停止并回报受阻路径；如命令返回 `warnings`，原样告知我。
2. 探测 CLI：若当前目录存在 `./bin/cli.mjs` 用 `node ./bin/cli.mjs`；否则首次用 `npx -y @rongyi7/agent-report-2026@latest`（超时加 `--registry=https://registry.npmmirror.com`），后续用 `npx --offline @rongyi7/agent-report-2026`。
3. 执行脱敏采集（预留至少 90 秒超时；如只自己看想保留全部项目原名，可去掉 `--auto-safe`）：
   `<CLI> collect --year 2026 --tz Asia/Shanghai --auto-safe`
4. 不要读取完整 `facts.json`，直接根据 stdout 返回的 `brief` 撰写简洁平实的中文洞察 JSON（`personaTitle`、`verdict`、`promptStyleHeadline`、`promptStyleNote`、`moments`、`nextYearTip`；用 `heaviestTokenDay` 讲单日算力巅峰、用 `busiestDay` 讲单日高频协作，缺失指标不编造），通过 `<CLI> render --insights-stdin` 管道渲染离线单文件网页（Windows PowerShell/CMD 请先写入 `~/agent-report-2026-output/insights.json` 再运行 `<CLI> render --insights ~/agent-report-2026-output/insights.json`），然后把 HTML 绝对路径和 `openCommand` 发给我，并提示网页封条仅遮画面和导出图、外发原 HTML 需在采集时硬脱敏。
