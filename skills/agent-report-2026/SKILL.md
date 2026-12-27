---
name: agent-report-2026
description: Generate a local-first, privacy-hardened 2026 year-in-review web report across Claude Code, Codex, Antigravity, OpenCode, DSH, Orca, Cursor, and local Git repositories. Use when the user asks for an AI coding annual report, wrapped summary, or multi-agent yearly stats.
---

# agent-report-2026 Workflow (3-Step Fast Path)

Follow this 3-step workflow to minimize tool calls and token usage while guaranteeing local hard-redaction before any narrative generation.

## Guardrails

- Never read `.env`, `auth.json`, API keys, cookies, or credential stores.
- Never upload local logs or facts to any external endpoint.
- Never fabricate missing metrics; keep unavailable fields `null`.
- Default outputs go to `~/agent-report-2026-output/` so the user's active Git repository stays clean. If a sandbox forbids writing there, the CLI saves to `./agent-report-2026-output/` (ignored by Git) and says so in `warnings`; run every step from the same folder and pass no extra path flags.
- If `npx` itself fails with `EPERM`, the sandbox blocks the npm cache. Put `npm_config_cache="$PWD/agent-report-2026-output/.npm-cache"` in front of every command and retry once.
- Do not read the CLI's source, `inventory.json` or `facts.json`: stdout has everything these steps need.
- Resolve CLI in order: `node ./bin/cli.mjs` (if in the package repo) -> `npx -y @rongyi7/agent-report-2026@latest` once (fallback `--registry=https://registry.npmmirror.com` on registry timeout) -> `npx --offline @rongyi7/agent-report-2026` for remaining steps.
- If a sandbox denies reading local client directories (`~/.claude`, `~/.codex`, `~/.gemini`, `~/.dsh`, `~/.local/share/opencode`, or Orca), stop immediately and report the blocked path. The CLI reports this as a `permission denied` entry in `warnings` while still returning `ok: true`. Always surface any `warnings` field returned by `scan` or `collect`.

## Step 1: Metadata Scan (Zero File Reads)

```sh
<CLI> scan --year 2026 --tz Asia/Shanghai
```

Stdout already returns `clients`, `dateRange`, and `topProjects` (Top 12). Do not read `inventory.json`.
Present a concise summary of clients and numbered projects (`p1`..`p12`, with sensitivity flags and suggested codenames), then pause for one confirmation message:
- Quick options: `all public`, `auto-safe` (auto-alias all sensitive-flagged workspaces)
- Or specify: projects to exclude / alias / mask, global redact keywords, poster style (`panorama` or `card`), and whether to hide cost.
Do not ask follow-up questions for omitted preferences.

## Step 2: Hard-Redacted Collect via CLI Flags (Set a 300s Timeout)

Translate the user's reply directly into CLI flags (no `privacy.json` needed for common cases):

```sh
<CLI> collect --year 2026 --tz Asia/Shanghai \
  --exclude p5 \
  --alias "p1=Project Obsidian,p2" \
  --mask p3 \
  --redact ExampleCorp \
  --poster panorama
```

Supported shortcut flags:
- `--auto-safe` (auto-alias all sensitive-flagged workspaces)
- `--exclude id1,id2` (skip from rankings, prompt samples, and local Git stats)
- `--alias id1=Name,id2` (custom codename or auto codename)
- `--mask id3` (replace with `████████`)
- `--redact word1,word2` (global keyword replacement)
- `--hide-cost`, `--drop-excluded-totals`, `--share-safe`, `--poster panorama|card`, `--no-git`

Project numbers refer to the last `scan` of the same year. A mistyped option, project name or number exits with an error and writes nothing: fix the flag and rerun, never drop the rule.

If using `--config <privacy.json>` instead, strict schema validation enforces only these top-level keys: `projects`, `redactKeywords`, `hideCost`, `keepExcludedTotals`, `defaultShareSafe`, `autoSafe`, `language`, `preferredPoster`.

Stdout directly returns a compact ~2 KB sanitized `brief` (without the 365-day heatmap). Do not read `facts.json`.

## Step 3: Pipe Insights & Render Self-Contained HTML

Compose insights JSON from `brief` (`personaTitle`, `verdict`, `promptStyleHeadline`, `promptStyleNote`, `moments`, `nextYearTip`) without reintroducing excluded/masked names or fabricating missing numbers (use `heaviestTokenDay` for single-day peak tokens and `busiestDay` for single-day peak session count without conflating them), then pipe directly via stdin:

```sh
<CLI> render --insights-stdin <<'EOF'
{
  "personaTitle": "...",
  "verdict": "...",
  "promptStyleHeadline": "...",
  "promptStyleNote": "...",
  "moments": [{ "date": "...", "title": "...", "desc": "..." }],
  "nextYearTip": "..."
}
EOF
```

Each card has room for a fixed amount of text. Stay within `brief.insightLimits`: `personaTitle` 14, `verdict` 80, `promptStyleHeadline` 14, `promptStyleNote` 40, `moments[].title` 18, `moments[].desc` 55, `nextYearTip` 50 (Chinese characters; Latin letters, digits and spaces count as half). Write 2-3 `moments`; `date` is the day it happened, or the year (`2026 年度`) for whole-year totals, never the day the report is made. `verdict` and `promptStyleNote` are for observations and habits: do not repeat the sessions, tokens and days the cards already show. If `render` returns `warnings` about long texts, shorten those texts and rerun it once with the `--out ... --overwrite` arguments given in the warning.

The renderer auto-increments `-v2`, `-v3` if the target file exists. On Windows PowerShell/CMD where POSIX heredoc (`<<'EOF'`) is unavailable, write the JSON to `~/agent-report-2026-output/insights.json` and run `<CLI> render --insights ~/agent-report-2026-output/insights.json`. Return the output `out` absolute path and `openCommand`, and remind the user that in-page seal tapes only mask the screen and exported PNGs (sharing the raw HTML file requires hard-redaction at `collect` time via `--exclude`, `--alias`, or `--mask`).
