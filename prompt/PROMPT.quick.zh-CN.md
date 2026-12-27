请帮我极速生成 2026 年本地 Coding Agent 年度报告（自动脱敏敏感工作区，全程本地只读离线，不中断追问，严禁读取 .env / auth.json / 密钥 / Cookie，严禁外传数据；如遇沙箱拦截或 totalSessions 为 0 立即停止并回报原因，如有 warnings 原样告知）：

1. 执行脱敏采集（预留 ≥90 秒超时；如只自己看想保留全部原名，可去掉 `--auto-safe`）：`npx -y @rongyi7/agent-report-2026@latest collect --year 2026 --tz Asia/Shanghai --auto-safe`（国内超时加 `--registry=https://registry.npmmirror.com`）。
2. 不要读取完整 facts.json，直接根据 stdout 返回的 brief 撰写平实中文洞察 JSON（personaTitle、verdict、promptStyleHeadline、promptStyleNote、moments[区分单日算力巅峰 heaviestTokenDay 与单日高频 busiestDay]、nextYearTip，缺失指标不编造），通过 `npx --offline @rongyi7/agent-report-2026 render --insights-stdin` 生成离线单文件网页（Windows PowerShell/CMD 请先写入 ~/agent-report-2026-output/insights.json 再传 `--insights`）。完成后如环境允许直接执行 openCommand 打开，并附上 HTML 路径（提醒网页封条仅遮画面与导出图，外发原 HTML 需在采集时硬脱敏）。
