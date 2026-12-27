# 贡献指南

欢迎为 `agent-report-2026` 补充新的 Coding Agent 客户端适配器、隐私规则或分享图主题。

## 新增客户端采集器

1. 在 `src/collectors/` 下新建 `<client>.mjs`，导出 `AGENT_META` 与 `collect<Client>({ homeDir, year, bucketer, includePrompts, inventoryOnly })`。
2. 必须遵守以下五条铁律：
   - **严格只读**：绝不写入或修改客户端原有日志与数据库，SQLite 统一使用 `src/sqlite.mjs` 的 `querySqliteReadOnly`，目录与文件统一使用 `src/logfiles.mjs`（无权读取时会自动写进 `warnings`）。
   - **零凭证接触**：严禁读取 `.env`、`auth.json`、token、cookie 或密钥文件。
   - **支持两阶段性能路径**：`inventoryOnly: true` 时只读轻量元数据，不解析大体积对话正文。
   - **跨天会话给出 `activeDates`**：列出这次会话实际用过的每一天，开工天数靠它统计。
   - **子代理不算会话**：用量和日期用 `src/sessions.mjs` 并入发起它的会话；这些子会话的编号放进返回值的 `knownIds`，供 Orca 防重。
3. 在 `src/collectors/index.mjs` 的 `COLLECTORS` 数组中注册，并在 `test/smoke.test.mjs` 中补充隔离夹具测试。

## 本地验证

```bash
npm test
node bin/cli.mjs demo --year 2026
```
