#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from '../src/args.mjs';
import { scanInventory, collectFacts } from '../src/collectors/index.mjs';
import { mergeCliPrivacyFlags } from '../src/privacy.mjs';
import { writeReportFile } from '../src/render/render.mjs';
import { INSIGHT_LIMITS, findLongInsights } from '../src/insights.mjs';
import { pickOutDir, findOutputs } from '../src/outdir.mjs';
import { buildYearCalendarDates } from '../src/time.mjs';

// Silence only Node's experimental SQLite stderr banner so CLI JSON output stays clean
const origEmitWarning = process.emitWarning.bind(process);
process.emitWarning = (warning, ...args) => {
  const msg = typeof warning === 'string' ? warning : warning?.message || '';
  if (/SQLite is an experimental feature/i.test(msg)) return;
  return origEmitWarning(warning, ...args);
};

function expandHomePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return filePath;
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function resolveFilePath(filePath) {
  return path.resolve(expandHomePath(filePath));
}

function writeJson(filePath, data) {
  const abs = resolveFilePath(filePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return abs;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(resolveFilePath(filePath), 'utf8'));
}

function printJson(data) {
  console.log(process.stdout.isTTY ? JSON.stringify(data, null, 2) : JSON.stringify(data));
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

/**
 * The numbered list the user saw in `scan`. Without --inventory a missing or unusable list is
 * fine: collect only insists on it when a rule refers to a project by number.
 */
function loadInventory(explicitPath, defaultPaths, year) {
  for (const file of explicitPath ? [resolveFilePath(explicitPath)] : defaultPaths) {
    let inventory = null;
    try {
      inventory = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      if (explicitPath) throw new Error(`Cannot read the scan list ${file} (${err.code || 'invalid JSON'}).`);
    }
    if (inventory?.year === year && Array.isArray(inventory.projects)) return inventory;
    if (explicitPath) throw new Error(`${file} is not a scan list for ${year}.`);
  }
  return null;
}

function getOpenCommand(filePath) {
  if (process.platform === 'darwin') return `open "${filePath}"`;
  if (process.platform === 'win32') return `start "" "${filePath}"`;
  return `xdg-open "${filePath}"`;
}

/**
 * A made-up year that still adds up: the days are generated from a few plausible rules
 * (weekday rhythm, holidays, one crunch, clients changing hands), and every other figure
 * in the report is counted from those days. From December on it stops at today, as a real
 * report would; earlier in the year that would leave too little to show.
 */
function buildDemoBundle(year) {
  const timeZone = 'Asia/Shanghai';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const lastDay = today >= `${year}-12-01` ? today : `${year}-12-31`;
  let seed = 77123;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const bell = () => Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(2 * Math.PI * rand());
  const sum = (list) => list.reduce((a, b) => a + b, 0);

  const clients = [
    { id: 'claude', name: 'Claude Code', color: '#e07b53', model: 'claude-opus-4-6', tokensPerSession: 287000, weight: (m) => Math.max(0.28, 0.86 - m * 0.05) },
    { id: 'antigravity', name: 'Antigravity', color: '#5cb8a8', model: 'Gemini Neon', tokensPerSession: 310000, weight: (m) => (m < 4 ? 0.03 : 0.1 + m * 0.035) },
    { id: 'codex', name: 'Codex', color: '#7aa2f7', model: 'gpt-5.3-codex', tokensPerSession: 279000, weight: (m) => (m < 6 ? 0.02 : m * 0.055 - 0.12) },
    { id: 'cursor', name: 'Cursor', color: '#b49be8', model: 'Composer + Tab', tokensPerSession: 189000, weight: (m) => Math.max(0.02, 0.34 - m * 0.032) },
  ];
  const holidays = [['01-01', '01-03'], ['02-14', '02-23'], ['04-04', '04-06'], ['05-01', '05-05'], ['10-01', '10-07']];

  const heatmap = buildYearCalendarDates(year).map((date) => {
    const monthDay = date.slice(5);
    const month = Number(date.slice(5, 7));
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const holiday = holidays.some(([start, end]) => monthDay >= start && monthDay <= end);
    const crunch = monthDay >= '07-06' && monthDay <= '08-15';
    const odds = holiday ? 0.14 : weekday === 0 ? 0.62 : weekday === 6 ? 0.74 : 0.955;
    if (date > lastDay || (!crunch && rand() > odds)) return { date, total: 0, byAgent: {} };
    const pace = Math.exp(0.72 + month * 0.058 + (crunch ? 0.35 : 0) + bell() * 0.5);
    const total = monthDay === '08-14' ? 19 : Math.min(17, Math.max(1, Math.round(pace)));
    const weights = clients.map((c) => c.weight(month));
    const byAgent = Object.fromEntries(clients.map((c) => [c.id, 0]));
    for (let i = 0; i < total; i++) {
      let left = rand() * sum(weights);
      const pick = weights.findIndex((w) => (left -= w) <= 0);
      byAgent[clients[pick < 0 ? 0 : pick].id] += 1;
    }
    return { date, total, byAgent };
  });

  const active = heatmap.filter((d) => d.total > 0);
  const totalSessions = sum(active.map((d) => d.total));
  const busiest = active.reduce((best, d) => (d.total > best.total ? d : best));
  let streak = 0;
  let longestStreak = 0;
  for (const d of heatmap) {
    streak = d.total > 0 ? streak + 1 : 0;
    longestStreak = Math.max(longestStreak, streak);
  }

  const tokensOf = (byAgent) => sum(clients.map((c) => (byAgent[c.id] || 0) * c.tokensPerSession));
  const agents = clients.map(({ id, name, color, model, tokensPerSession }) => {
    const sessions = sum(active.map((d) => d.byAgent[id]));
    return { id, name, color, model, sessions, tokens: sessions * tokensPerSession };
  });
  const totalTokens = sum(agents.map((a) => a.tokens));

  const rhythm = [84, 91, 97, 41, 14, 6, 4, 8, 18, 42, 66, 72, 48, 52, 74, 81, 76, 62, 44, 58, 78, 86, 90, 84];
  const peakHour = rhythm.indexOf(Math.max(...rhythm));
  const hourly = rhythm.map((v) => Math.floor((v / sum(rhythm)) * totalSessions));
  hourly[peakHour] += totalSessions - sum(hourly);
  const nightSessions = sum(hourly.filter((_, h) => h >= 22 || h <= 3));

  const costOf = (tokens) => Math.round(tokens * 4e-6);
  const project = (id, action, share, displayName, displayPath, primaryAgent, extra = {}) => {
    const sessions = Math.round(totalSessions * share);
    const tokens = sessions * clients.find((c) => c.name === primaryAgent).tokensPerSession;
    return { id, action, displayName, displayPath, isRedacted: action !== 'public', sensitive: false, sessions, tokens, costUsd: costOf(tokens), primaryAgent, ...extra };
  };

  const facts = {
    schemaVersion: 1,
    demo: true,
    year,
    timeZone,
    generatedAt: new Date().toISOString(),
    privacySummary: {
      excludedProjectCount: 1,
      keepExcludedTotals: true,
      hideCost: false,
      defaultShareSafe: false,
      preferredPoster: 'panorama',
      keywordCount: 2,
    },
    summary: {
      activeDays: active.length,
      longestStreak,
      totalSessions,
      totalTurns: Math.round(totalSessions * 6.5),
      maxTurnsSession: 94,
      totalTokens,
      cacheHitRatioPct: 74,
      estimatedCostUsd: costOf(totalTokens),
      peakHour,
      nightRatioPct: Math.round((nightSessions / totalSessions) * 100),
      busiestDay: { date: busiest.date, sessions: busiest.total, tokens: tokensOf(busiest.byAgent) },
      heaviestTokenDay: { date: busiest.date, sessions: busiest.total, tokens: tokensOf(busiest.byAgent) },
      avgPromptLength: 26,
      aiCodeRatioPct: 68,
      gitReposCount: 14,
      gitCommits: 842,
      gitLinesAdded: 126400,
      gitLinesRemoved: 48200,
      gitAiCoAuthoredCommits: 514,
      gitAiCommitRatioPct: 61,
    },
    agents,
    projects: [
      project('p1', 'alias', 0.28, 'Project Obsidian', 'workspace://project-obsidian', 'Claude Code'),
      project('p2', 'public', 0.24, 'agent-workbench', '~/projects/agent-workbench', 'Antigravity'),
      project('p3', 'mask', 0.18, '████████', '~/████████/████████', 'Codex', { sensitive: true }),
      project('p4', 'public', 0.15, 'agent-report-2026', '~/oss/agent-report-2026', 'Antigravity'),
      project('p5', 'public', 0.06, 'dotfiles', '~/dotfiles', 'Cursor'),
    ],
    hourly,
    heatmap,
    topPhrases: [
      { text: '继续', count: 243 },
      { text: '再试试', count: 168 },
      { text: '先给方案别动代码', count: 114 },
      { text: '直接提交', count: 96 },
      { text: '把多余标签删掉', count: 74 },
      { text: '跑一下构建验证', count: 68 },
    ],
  };

  const relay = active
    .filter((d) => d.date.slice(5) > '10-07' && d.byAgent.claude && d.byAgent.antigravity && d.byAgent.codex)
    .reduce((best, d) => (!best || d.total > best.total ? d : best), null) || busiest;
  const insights = {
    personaTitle: '凌晨两点的多兵种指挥官',
    verdict: `全年在 4 个本地 Coding Agent 之间切换，共完成 ${totalSessions.toLocaleString('en-US')} 次会话、用掉 ${(totalTokens / 1e8).toFixed(1)} 亿 token。重度排障偏爱凌晨档，习惯用极短的指令直接要结果。`,
    promptStyleHeadline: '惜字如金，结果导向',
    promptStyleNote: '平均一条指令只有 26 个字。遇到报错不爱写长作文，最常敲的三个字是「再试试」。',
    moments: [
      {
        date: `${busiest.date} · 02:47`,
        title: '全年最忙的一天',
        desc: `在 Project Obsidian 的架构重构里连续推进 94 轮对话，当天开了 ${busiest.total} 次会话，凌晨三点前集成测试全绿。`,
      },
      {
        date: `${relay.date} · 23:15`,
        title: '三个 Agent 接力的一晚',
        desc: '在 agent-workbench 里用 Antigravity 拆方案、Codex 跑回归测试、Claude Code 收敛样式，一晚合并 11 个干净提交。',
      },
    ],
    nextYearTip: '把高频重复的流程继续沉淀为脚本和 Skill，上下文留给真正难啃的架构问题。',
  };

  return { facts, insights };
}

function printHelp() {
  console.log(`agent-report-2026 — 2026 AI Coding Agent Annual Report (local-first)

Default output dir: ~/agent-report-2026-output/ (keeps business Git repos clean).
If a sandbox forbids writing there: ./agent-report-2026-output/, ignored by Git.

Usage:
  agent-report-2026 scan    [--year 2026] [--tz Asia/Shanghai] [--home <dir>] [--out <path>]
  agent-report-2026 collect [--year 2026] [--tz Asia/Shanghai] [--home <dir>] [--config <privacy.json>]
                            [--inventory <inventory.json>]
                            [--auto-safe] [--exclude id1,id2] [--alias id1=Name,id2] [--mask id3]
                            [--redact word1,word2] [--hide-cost] [--drop-excluded-totals]
                            [--share-safe] [--poster panorama|card] [--no-git] [--out <path>]
  agent-report-2026 render  [--facts <path>] [--insights <path> | --insights-json <json> | --insights-stdin]
                            [--out <path>] [--overwrite]
  agent-report-2026 demo    [--year 2026] [--out <path>] [--overwrite]

Project numbers (p1, p2...) are the ones printed by the last scan of the same year.
Join several items with commas. Unknown options, projects or numbers stop the run.
`);
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const year = Number(flags.year) || new Date().getFullYear();
  const homeDir = typeof flags.home === 'string' && flags.home.trim()
    ? resolveFilePath(flags.home.trim())
    : os.homedir();
  const timeZone = typeof flags.tz === 'string' ? flags.tz : undefined;

  const strFlag = (key, fallback) =>
    typeof flags[key] === 'string' && flags[key].trim() ? flags[key].trim() : fallback;

  const notes = []; // about where files went; shown to the user together with the other warnings
  const outFile = (fileName) => {
    const explicit = strFlag('out', '');
    if (explicit) return explicit;
    const { dir, note } = pickOutDir(homeDir);
    if (note) notes.push(note);
    return path.join(dir, fileName);
  };
  const withWarnings = (...lists) => {
    const warnings = [...lists.flatMap((list) => list || []), ...notes];
    return warnings.length ? { warnings } : {};
  };

  if (command === 'scan') {
    const target = outFile('inventory.json'); // before the slow part, in case nothing can be saved
    const inventory = await scanInventory({ homeDir, year, timeZone });
    const out = writeJson(target, inventory);
    printJson({
      ok: true,
      out,
      year: inventory.year,
      timeZone: inventory.timeZone,
      dateRange: inventory.dateRange,
      totalSessions: inventory.totalSessions,
      nonProjectSessions: inventory.nonProjectSessions,
      clients: inventory.clients,
      projectCount: inventory.projects.length,
      topProjects: inventory.projects.slice(0, 12).map((p) => {
        const item = {
          id: p.id,
          name: p.name,
          shortPath: p.shortPath,
          sessions: p.sessions,
          primaryAgent: p.primaryAgent,
          sensitive: p.sensitive,
          suggestedAlias: p.suggestedAlias,
        };
        if (p.sensitiveReason) item.sensitiveReason = p.sensitiveReason;
        return item;
      }),
      ...withWarnings(inventory.warnings),
    });
    return;
  }

  if (command === 'collect') {
    const cfgPath = strFlag('config', '');
    let basePrivacy = {};
    if (cfgPath) {
      const resolvedCfg = resolveFilePath(cfgPath);
      if (!fs.existsSync(resolvedCfg)) {
        console.error(`Privacy config file not found: ${resolvedCfg}`);
        process.exit(1);
      }
      basePrivacy = readJson(resolvedCfg);
    }

    const privacy = mergeCliPrivacyFlags(basePrivacy, flags);
    const target = outFile('facts.json');
    const facts = await collectFacts({
      homeDir,
      year,
      timeZone,
      privacy,
      inventory: loadInventory(strFlag('inventory', ''), findOutputs(homeDir, 'inventory.json'), year),
      includeGit: !flags['no-git'],
    });
    const out = writeJson(target, facts);

    const brief = {
      year: facts.year,
      timeZone: facts.timeZone,
      privacySummary: facts.privacySummary,
      summary: facts.summary,
      agents: facts.agents.map((a) => ({
        name: a.name,
        model: a.model,
        sessions: a.sessions,
        tokens: a.tokens,
      })),
      projects: facts.projects.map((p) => {
        const item = {
          id: p.id,
          action: p.action,
          displayName: p.displayName,
          sessions: p.sessions,
          tokens: p.tokens,
          primaryAgent: p.primaryAgent,
        };
        if (p.costUsd != null) item.costUsd = p.costUsd;
        return item;
      }),
      topPhrases: facts.topPhrases,
      // The fields render expects, with the most Chinese characters each card can show (Latin counts as half)
      insightLimits: INSIGHT_LIMITS,
    };

    printJson({
      ok: true,
      out,
      year: facts.year,
      brief,
      ...withWarnings(facts.warnings),
    });
    return;
  }

  if (command === 'render') {
    const [latest = path.join(homeDir, 'agent-report-2026-output', 'facts.json')] = findOutputs(homeDir, 'facts.json');
    const factsPath = resolveFilePath(strFlag('facts', latest));
    if (!fs.existsSync(factsPath)) {
      console.error(`Facts file not found: ${factsPath}. Run collect first, from the same folder.`);
      process.exit(1);
    }

    let insights = null;
    if (flags['insights-stdin']) {
      const raw = await readStdin();
      if (!raw) {
        console.error('Empty stdin provided for --insights-stdin.');
        process.exit(1);
      }
      insights = JSON.parse(raw);
    } else if (typeof flags['insights-json'] === 'string' && flags['insights-json'].trim()) {
      insights = JSON.parse(flags['insights-json'].trim());
    } else {
      const insightsPath = strFlag('insights', '');
      if (insightsPath) {
        const resolvedInsights = resolveFilePath(insightsPath);
        if (!fs.existsSync(resolvedInsights)) {
          console.error(`Insights file not found: ${resolvedInsights}`);
          process.exit(1);
        }
        insights = readJson(resolvedInsights);
      }
    }

    const facts = readJson(factsPath);
    const outPath = resolveFilePath(
      outFile(`agent-report-${facts.year || year}.html`)
    );
    const finalPath = writeReportFile({
      facts,
      insights,
      outPath,
      overwrite: Boolean(flags.overwrite),
    });
    const long = findLongInsights(insights);
    printJson({
      ok: true,
      out: finalPath,
      openCommand: getOpenCommand(finalPath),
      ...withWarnings(long.length ? [
        ...long,
        `Cards shrink or cut these texts; the spread view shows them in full. To fix, shorten them and render again with --out "${finalPath}" --overwrite.`,
      ] : []),
    });
    return;
  }

  if (command === 'demo') {
    const { facts, insights } = buildDemoBundle(year);
    const outPath = resolveFilePath(
      outFile(`agent-report-demo-${year}.html`)
    );
    const finalPath = writeReportFile({
      facts,
      insights,
      outPath,
      overwrite: Boolean(flags.overwrite),
    });
    printJson({
      ok: true,
      out: finalPath,
      openCommand: getOpenCommand(finalPath),
      mode: 'demo',
      ...withWarnings(),
    });
    return;
  }

  printHelp();
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
