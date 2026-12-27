Generate my 2026 local Coding Agent Year in Review in 3 fast steps with minimal token usage:

[Safety & Execution Guardrails]
1. Read-only local scan only. Never read `.env`, `auth.json`, credentials, tokens, or cookies. Never upload any local data.
2. Do not read conversation text or render the final HTML until I confirm privacy preferences.
3. Never write ad-hoc parsers. Resolve CLI in order: use `node ./bin/cli.mjs` if `./bin/cli.mjs` exists in cwd; otherwise run `npx -y @rongyi7/agent-report-2026@latest` once (add `--registry=https://registry.npmmirror.com` if npm registry times out) and reuse `npx --offline @rongyi7/agent-report-2026` for subsequent steps.
4. Keep default outputs in `~/agent-report-2026-output/` so my current Git repository stays clean.
5. If a sandbox blocks reading local agent directories (`~/.claude`, `~/.codex`, `~/.gemini`, `~/.dsh`, `~/.local/share/opencode`, or Orca), stop immediately and report the blocked path instead of fabricating data. Surface any `warnings` returned by the CLI verbatim.

[Step 1: Metadata Scan & One-Round Privacy Check]
Run (metadata only, no prompt content):
`<CLI> scan --year 2026`

Stdout already includes `clients`, `dateRange`, and `topProjects` (Top 12). **Do not read `inventory.json` separately.** Show me a concise table of detected clients and numbered projects (`p1`..`p12` with session counts and sensitive flags), then pause for a single reply:
- `public` or `auto-safe` (auto-alias all sensitive-flagged workspaces)
- Or specify: projects to exclude, alias/mask, global redact keywords, poster style (`panorama` 1080×1920 or `card` 1080×1440), and whether to hide estimated cost

Use defaults for anything I omit (keep public, show cost, `panorama` poster). **Do not ask a second round of questions.**

[Step 2: Single-Command Hard-Redacted Collect (allow >= 90s timeout)]
Map my reply directly to CLI flags (no need to write `privacy.json`):
`<CLI> collect --year 2026 [--auto-safe] [--exclude p3,p5] [--alias p1=CoreGateway,p2] [--mask p4] [--redact AcmeCorp,InternalHost] [--hide-cost] [--drop-excluded-totals] [--poster panorama|card]`

Stdout already returns a compact ~2 KB sanitized `brief` (without the 365-day heatmap). **Do not read the full `facts.json`.**

[Step 3: Pipe Insights & Render Offline HTML]
Using only `brief` from Step 2, compose a JSON object with:
- `personaTitle`, `verdict`, `promptStyleHeadline`, `promptStyleNote`, `moments` (`[{ date, title, desc }]`; highlight `heaviestTokenDay` for peak single-day tokens separately from `busiestDay` for peak session count), and `nextYearTip`
- Never fabricate missing metrics and never reintroduce excluded or masked project names.

Pipe it directly into the renderer (auto-versions `-v2` without overwriting existing reports):
```bash
<CLI> render --insights-stdin <<'EOF'
{ ...your insights JSON... }
EOF
```
(On Windows PowerShell/CMD where `<<'EOF'` is unsupported, write the JSON to `~/agent-report-2026-output/insights.json` and run `<CLI> render --insights ~/agent-report-2026-output/insights.json` instead.)

Report the final HTML absolute path and the returned `openCommand`, and remind me that in-page seal tapes only cover the screen and exported PNGs—to share the raw HTML file itself, hard-redact during `collect` via `--exclude`, `--alias`, or `--mask`.
