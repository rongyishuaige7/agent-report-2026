import os from 'node:os';
import { createTimeBucketer, findLongestStreak, buildYearCalendarDates } from '../time.mjs';
import {
  normalizeProjectPath,
  shortenHomePath,
  deriveProjectName,
  detectSensitivity,
  assignCodename,
  createRedactor,
  bindProjectRules,
  createNameScrubber,
} from '../privacy.mjs';
import { collectClaude, AGENT_META as CLAUDE_META } from './claude.mjs';
import { collectCodex, AGENT_META as CODEX_META } from './codex.mjs';
import { collectAntigravity, AGENT_META as AGY_META } from './antigravity.mjs';
import { collectCursor, AGENT_META as CURSOR_META } from './cursor.mjs';
import { collectOpenCode, AGENT_META as OPENCODE_META } from './opencode.mjs';
import { collectDsh, AGENT_META as DSH_META } from './dsh.mjs';
import { collectOrca, AGENT_META as ORCA_META } from './orca.mjs';
import { collectGitStats } from './git.mjs';
import { resetSqliteWarnings, getSqliteWarnings } from '../sqlite.mjs';
import { takeDenied, deniedWarning } from '../logfiles.mjs';

// Orca runs LAST so it can deterministically deduplicate native-provider handles
const COLLECTORS = [
  { meta: CLAUDE_META, fn: collectClaude },
  { meta: AGY_META, fn: collectAntigravity },
  { meta: CODEX_META, fn: collectCodex },
  { meta: CURSOR_META, fn: collectCursor },
  { meta: OPENCODE_META, fn: collectOpenCode },
  { meta: DSH_META, fn: collectDsh },
  { meta: ORCA_META, fn: collectOrca },
];

const AGENT_META_BY_ID = Object.fromEntries(COLLECTORS.map((c) => [c.meta.id, c.meta]));

async function gatherRaw({ homeDir, year, timeZone, includePrompts, inventoryOnly = false }) {
  resetSqliteWarnings();
  takeDenied();
  const bucketer = createTimeBucketer(timeZone);
  const allSessions = [];
  const mergedExtras = {};
  const warnings = [];
  const seenExternalIds = new Set();

  for (const { meta, fn } of COLLECTORS) {
    try {
      const { sessions, extraMetrics, warnings: colWarnings, knownIds } = await fn({
        homeDir,
        year,
        bucketer,
        includePrompts,
        inventoryOnly,
        seenExternalIds,
      });
      for (const s of sessions) {
        allSessions.push(s);
        if (typeof s.rawSessionId === 'string' && s.rawSessionId) {
          seenExternalIds.add(s.rawSessionId);
        }
        if (typeof s.sessionId === 'string' && s.sessionId.includes(':')) {
          const suffix = s.sessionId.slice(s.sessionId.indexOf(':') + 1);
          if (suffix) seenExternalIds.add(suffix);
        }
      }
      for (const id of knownIds || []) seenExternalIds.add(id); // subagents and copies, which are not sessions
      if (extraMetrics) Object.assign(mergedExtras, extraMetrics);
      if (Array.isArray(colWarnings) && colWarnings.length) warnings.push(...colWarnings);
    } catch (err) {
      // One client's corrupt files must not fail the whole scan, but the gap has to be known.
      // The message itself may contain a path, so only the kind of error is passed on.
      warnings.push(`${meta.name}: could not be scanned (${err?.code || err?.name || 'unknown error'}). Its sessions are missing from this report.`);
    }
    const denied = takeDenied();
    if (denied.length) warnings.push(deniedWarning(meta.name, denied, homeDir));
  }

  warnings.push(...getSqliteWarnings());

  return {
    timeZone: bucketer.timeZone,
    sessions: allSessions,
    extraMetrics: mergedExtras,
    warnings: Array.from(new Set(warnings)),
  };
}

const NON_PROJECT_SHORT_PATHS = new Set([
  '~',
  '~/Desktop',
  '~/Downloads',
  '~/Documents',
  '/tmp',
  '/var/tmp',
  '/private/tmp',
]);

const EPHEMERAL_PATH_PATTERNS = [
  /antigravity-temp-[a-f0-9]+/i,
  /dsh-temp-[a-f0-9]+/i,
  /acp-temp-[a-f0-9]+/i,
  /\/conversations\/users\//i,
  /openmausbot[-/]task-workspaces/i,
  /\/\.openmausbot(\/|$)/i,
  /\/\.dsh-qqbot(\/|$)/i,
  /\/\.dsh\/(profiles|qqbot-workspace)(\/|$)/i,
  /^\/private\/tmp(\/|$)/i,
];

function normalizeWorkspaceBucket(rawPath, agentId, agentName) {
  const norm = normalizeProjectPath(rawPath || '');
  if (!norm) {
    return { key: `${agentId}://unknown`, path: '', shortPath: `${agentId}://unknown`, name: `${agentName} 工作区`, nonProject: true };
  }
  if (norm.includes('://') || EPHEMERAL_PATH_PATTERNS.some((re) => re.test(norm))) {
    return { key: 'temp://ephemeral-sessions', path: '', shortPath: 'temp://ephemeral-sessions', name: '临时对话沙箱', nonProject: true };
  }
  const shortPath = shortenHomePath(norm);
  if (NON_PROJECT_SHORT_PATHS.has(shortPath)) {
    return { key: `generic://${shortPath}`, path: '', shortPath, name: `通用目录 (${shortPath})`, nonProject: true };
  }
  return {
    key: norm,
    path: norm,
    shortPath,
    name: deriveProjectName(norm),
    nonProject: false,
  };
}

function groupRawProjects(sessions) {
  const map = new Map();
  for (const s of sessions) {
    const bucket = normalizeWorkspaceBucket(s.cwd, s.agentId, s.agentName);
    let entry = map.get(bucket.key);
    if (!entry) {
      const sens = bucket.nonProject ? { sensitive: false, reason: '' } : detectSensitivity(bucket.path);
      entry = {
        key: bucket.key,
        path: bucket.path,
        shortPath: bucket.shortPath,
        name: bucket.name,
        nonProject: bucket.nonProject,
        sensitive: sens.sensitive,
        sensitiveReason: sens.reason,
        sessions: 0,
        tokens: 0,
        hasTokens: false,
        costUsd: 0,
        hasCost: false,
        agentCounts: new Map(),
      };
      map.set(bucket.key, entry);
    }
    // Only some clients record the Git remote, so the first session of a project cannot decide alone
    if (!entry.nonProject && !entry.sensitive && s.gitRemote) {
      const sens = detectSensitivity('', s.gitRemote);
      entry.sensitive = sens.sensitive;
      entry.sensitiveReason = sens.reason;
    }
    entry.sessions += 1;
    if (typeof s.totalTokens === 'number') {
      entry.tokens += s.totalTokens;
      entry.hasTokens = true;
    }
    if (typeof s.costUsd === 'number') {
      entry.costUsd += s.costUsd;
      entry.hasCost = true;
    }
    entry.agentCounts.set(s.agentName, (entry.agentCounts.get(s.agentName) || 0) + 1);
  }

  return Array.from(map.values())
    .sort(
      (a, b) =>
        Number(a.nonProject) - Number(b.nonProject) ||
        b.sessions - a.sessions ||
        a.name.localeCompare(b.name) ||
        a.key.localeCompare(b.key)
    )
    .map((p, idx) => {
      let primaryAgent = '';
      let maxN = 0;
      for (const [an, n] of p.agentCounts.entries()) {
        if (n > maxN) {
          primaryAgent = an;
          maxN = n;
        }
      }
      return {
        id: `p${idx + 1}`,
        key: p.key,
        path: p.path,
        shortPath: p.shortPath,
        name: p.name,
        nonProject: p.nonProject,
        sessions: p.sessions,
        tokens: p.hasTokens ? p.tokens : null,
        costUsd: p.hasCost ? Number(p.costUsd.toFixed(2)) : null,
        primaryAgent,
        sensitive: p.sensitive,
        sensitiveReason: p.sensitiveReason,
        suggestedAlias: assignCodename(idx),
        suggestedAction: p.nonProject ? 'exclude' : (p.sensitive ? 'alias' : 'public'),
      };
    });
}

/**
 * Phase 1: Metadata-only inventory scan (no prompt content read).
 * Produces a compact list for the local Agent to present privacy options to the user.
 */
export async function scanInventory({
  homeDir = os.homedir(),
  year = new Date().getFullYear(),
  timeZone,
} = {}) {
  const { timeZone: tz, sessions, warnings } = await gatherRaw({
    homeDir,
    year,
    timeZone,
    includePrompts: false,
    inventoryOnly: true,
  });

  const clientStats = new Map();
  let minDate = null;
  let maxDate = null;

  for (const s of sessions) {
    if (!minDate || s.date < minDate) minDate = s.date;
    if (!maxDate || s.date > maxDate) maxDate = s.date;
    let c = clientStats.get(s.agentId);
    if (!c) {
      c = { id: s.agentId, name: s.agentName, sessions: 0, totalTokens: 0, hasTokens: false };
      clientStats.set(s.agentId, c);
    }
    c.sessions += 1;
    if (typeof s.totalTokens === 'number') {
      c.totalTokens += s.totalTokens;
      c.hasTokens = true;
    }
  }

  const projects = groupRawProjects(sessions);

  return {
    schemaVersion: 1,
    year,
    timeZone: tz,
    generatedAt: new Date().toISOString(),
    dateRange: minDate && maxDate ? { start: minDate, end: maxDate } : null,
    totalSessions: sessions.length,
    clients: Array.from(clientStats.values())
      .sort((a, b) => b.sessions - a.sessions)
      .map((c) => ({
        id: c.id,
        name: c.name,
        sessions: c.sessions,
        totalTokens: c.hasTokens ? c.totalTokens : null,
      })),
    projects: projects
      .filter((p) => !p.nonProject)
      .map((p, idx) => ({
        id: `p${idx + 1}`,
        name: p.name,
        shortPath: p.shortPath,
        sessions: p.sessions,
        tokens: p.tokens,
        primaryAgent: p.primaryAgent,
        sensitive: p.sensitive,
        sensitiveReason: p.sensitiveReason,
        suggestedAlias: assignCodename(idx),
        suggestedAction: p.suggestedAction,
      })),
    nonProjectSessions: projects
      .filter((p) => p.nonProject)
      .reduce((acc, p) => acc + p.sessions, 0),
    ...(warnings.length ? { warnings } : {}),
  };
}

function extractTopPhrases(promptSamples, sanitizeText) {
  const freq = new Map();
  let lenSum = 0;
  let lenCnt = 0;

  for (const raw of promptSamples) {
    const clean = sanitizeText(raw).replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    lenSum += clean.length;
    lenCnt += 1;

    // Count concise recurring commands (<= 24 chars) as developer catchphrases
    if (clean.length >= 2 && clean.length <= 24 && !/https?:\/\/|\/Users\/|C:\\/i.test(clean)) {
      const normalized = clean.replace(/[。！!？?,.，]+$/g, '').trim();
      if (normalized.length >= 2) {
        freq.set(normalized, (freq.get(normalized) || 0) + 1);
      }
    }
  }

  const topPhrases = Array.from(freq.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([text, count]) => ({ text, count }));

  return {
    avgPromptLength: lenCnt > 0 ? Math.round(lenSum / lenCnt) : null,
    topPhrases,
  };
}

/**
 * Phase 2: Privacy-hardened collection.
 * Strips excluded projects and replaces aliases/keywords BEFORE creating facts.json.
 */
export async function collectFacts({
  homeDir = os.homedir(),
  year = new Date().getFullYear(),
  timeZone,
  privacy = {},
  inventory = null,
  includeGit = true,
} = {}) {
  const redactor = createRedactor(privacy);
  const { timeZone: tz, sessions, extraMetrics, warnings } = await gatherRaw({
    homeDir,
    year,
    timeZone,
    includePrompts: true,
  });

  const rawProjects = groupRawProjects(sessions);
  const projectLookup = new Map();
  const sanitizedProjects = [];
  const allowedGitPaths = [];
  const excludedGitPaths = [];
  let excludedProjectCount = 0;

  // Ephemeral/generic directories count toward global totals, never pollute workspace rankings or Git scans
  for (const proj of rawProjects.filter((p) => p.nonProject)) {
    projectLookup.set(proj.key, { raw: proj, sanitized: { excluded: false, nonProject: true } });
  }

  // Decide what happens to every project first: names hidden by one rule must vanish everywhere
  const realProjects = rawProjects.filter((p) => !p.nonProject);
  const { ids, rules, unseen } = bindProjectRules(redactor.config.projects, realProjects, inventory);
  const planOf = (proj, id) => {
    const entry = { ...proj, id, suggestedAlias: assignCodename(Number(id.slice(1)) - 1) };
    return { entry, policy: redactor.resolveProjectPolicy(entry, rules.get(proj.shortPath)) };
  };
  const plans = realProjects.map((proj) => planOf(proj, ids.get(proj.shortPath)));
  const scrubNames = createNameScrubber(
    [...plans, ...unseen.map((p) => planOf(p, p.id))]
      .filter(({ policy }) => policy.action !== 'public')
      .map(({ entry, policy }) => ({ name: entry.name, label: policy.action === 'alias' ? policy.alias : '' }))
  );

  for (const { entry, policy } of plans) {
    const san = redactor.sanitizeProject(entry, policy, scrubNames);
    projectLookup.set(entry.key, { raw: entry, sanitized: san });
    if (san.excluded) {
      excludedProjectCount += 1;
      if (entry.path) excludedGitPaths.push(entry.path);
      continue;
    }
    if (entry.path) allowedGitPaths.push(entry.path);
    sanitizedProjects.push({
      id: san.id,
      action: san.action,
      displayName: san.displayName,
      displayPath: san.displayPath,
      isRedacted: san.isRedacted,
      sensitive: san.sensitive,
      sessions: entry.sessions,
      tokens: entry.tokens,
      costUsd: redactor.config.hideCost ? null : entry.costUsd,
      primaryAgent: entry.primaryAgent,
    });
  }

  // Someone who picked projects one by one should hear about names that were not on the list
  const reported = sanitizedProjects.slice(0, 10);
  if (inventory && rules.size) {
    const listed = new Set(inventory.projects.map((p) => p.id));
    const late = reported.filter((p) => p.action === 'public' && !listed.has(p.id)).map((p) => p.id);
    if (late.length) warnings.push(`Not in the scan list and kept public: ${late.join(', ')}. Add a rule for them if they are private.`);
  }

  const gitStats = includeGit
    ? collectGitStats({ workspacePaths: allowedGitPaths, excludedPaths: excludedGitPaths, year })
    : {
        gitReposCount: null,
        gitCommits: null,
        gitLinesAdded: null,
        gitLinesRemoved: null,
        gitAiCoAuthoredCommits: null,
        gitAiCommitRatioPct: null,
        warnings: [],
      };
  warnings.push(...gitStats.warnings);
  const deniedRepos = takeDenied().length;
  if (deniedRepos) warnings.push(`Git: permission denied for ${deniedRepos} project folder(s). Commit and line totals are incomplete.`);

  // Decide which sessions contribute to global totals
  const countedSessions = sessions.filter((s) => {
    const bucket = normalizeWorkspaceBucket(s.cwd, s.agentId, s.agentName);
    const match = projectLookup.get(bucket.key);
    const isExcluded = match?.sanitized?.excluded === true;
    if (isExcluded && !redactor.config.keepExcludedTotals) return false;
    return true;
  });

  // Never include prompt samples from excluded projects
  const allowedPromptSamples = [];
  for (const s of countedSessions) {
    const bucket = normalizeWorkspaceBucket(s.cwd, s.agentId, s.agentName);
    const match = projectLookup.get(bucket.key);
    if (match?.sanitized?.excluded) continue;
    if (Array.isArray(s.promptSamples)) {
      allowedPromptSamples.push(...s.promptSamples);
    }
  }

  // Aggregate daily, hourly, agent, model, and totals
  const dailyMap = new Map();
  const dayOf = (date) => {
    let day = dailyMap.get(date);
    if (!day) {
      day = { date, total: 0, tokens: 0, byAgent: {} };
      dailyMap.set(date, day);
    }
    return day;
  };
  const hourly = new Array(24).fill(0);
  const agentAgg = new Map();
  const modelAgg = new Map();

  let totalTokens = 0;
  let hasAnyTokens = false;
  let totalInput = 0;
  let totalCacheRead = 0;
  let hasCacheStats = false;
  let totalCostUsd = 0;
  let hasAnyCost = false;
  let totalTurns = 0;
  let maxTurnsSession = 0;
  let nightSessions = 0;

  for (const s of countedSessions) {
    hourly[s.hour] += 1;
    if (s.hour >= 22 || s.hour <= 3) nightSessions += 1;

    totalTurns += s.turns || 1;
    if ((s.turns || 1) > maxTurnsSession) maxTurnsSession = s.turns || 1;

    if (typeof s.totalTokens === 'number') {
      totalTokens += s.totalTokens;
      hasAnyTokens = true;
    }
    if (typeof s.cacheReadTokens === 'number' && typeof s.inputTokens === 'number') {
      totalCacheRead += s.cacheReadTokens;
      totalInput += s.inputTokens + s.cacheReadTokens;
      hasCacheStats = true;
    }
    if (typeof s.costUsd === 'number') {
      totalCostUsd += s.costUsd;
      hasAnyCost = true;
    }

    // A session counts on every day it was used: three days in one session are three working days.
    // Daily counts therefore add up to more than totalSessions.
    const tokensByDate = s.dailyTokensByDate || {};
    for (const date of new Set([s.date, ...(s.activeDates || []), ...Object.keys(tokensByDate)])) {
      const day = dayOf(date);
      day.total += 1;
      day.byAgent[s.agentId] = (day.byAgent[s.agentId] || 0) + 1;
      day.tokens += tokensByDate[date] || 0;
    }
    if (!s.dailyTokensByDate && typeof s.totalTokens === 'number') dayOf(s.date).tokens += s.totalTokens;

    // Agent bucket
    let ag = agentAgg.get(s.agentId);
    if (!ag) {
      const meta = AGENT_META_BY_ID[s.agentId] || { id: s.agentId, name: s.agentName, color: '#999' };
      ag = {
        id: meta.id,
        name: meta.name,
        color: meta.color,
        sessions: 0,
        tokens: 0,
        hasTokens: false,
        models: new Map(),
      };
      agentAgg.set(s.agentId, ag);
    }
    ag.sessions += 1;
    if (typeof s.totalTokens === 'number') {
      ag.tokens += s.totalTokens;
      ag.hasTokens = true;
    }
    if (s.model) {
      const weight = typeof s.totalTokens === 'number' && s.totalTokens > 0 ? s.totalTokens : 1;
      ag.models.set(s.model, (ag.models.get(s.model) || 0) + weight);
      modelAgg.set(s.model, (modelAgg.get(s.model) || 0) + weight);
    }
  }

  const activeDates = Array.from(dailyMap.entries())
    .filter(([, d]) => d.total > 0)
    .map(([date]) => date)
    .sort();
  const streak = findLongestStreak(activeDates);

  let busiestDay = null;
  let heaviestTokenDay = null;
  for (const d of dailyMap.values()) {
    if (d.total > 0 && (!busiestDay || d.total > busiestDay.sessions || (d.total === busiestDay.sessions && d.tokens > (busiestDay.tokens || 0)))) {
      busiestDay = { date: d.date, sessions: d.total, tokens: d.tokens || null };
    }
    if (d.tokens > 0 && (!heaviestTokenDay || d.tokens > heaviestTokenDay.tokens || (d.tokens === heaviestTokenDay.tokens && d.total > heaviestTokenDay.sessions))) {
      heaviestTokenDay = { date: d.date, sessions: d.total, tokens: d.tokens };
    }
  }

  let peakHour = null;
  let peakHourVal = 0;
  hourly.forEach((v, h) => {
    if (v > peakHourVal) {
      peakHourVal = v;
      peakHour = h;
    }
  });

  const calendarDates = buildYearCalendarDates(year);
  const heatmap = calendarDates.map((date) => {
    const d = dailyMap.get(date);
    return {
      date,
      total: d ? d.total : 0,
      byAgent: d ? d.byAgent : {},
    };
  });

  const agents = Array.from(agentAgg.values())
    .sort((a, b) => (b.hasTokens ? b.tokens : b.sessions) - (a.hasTokens ? a.tokens : a.sessions))
    .map((ag) => {
      let topModel = '';
      let maxM = 0;
      for (const [m, n] of ag.models.entries()) {
        if (n > maxM) {
          topModel = m;
          maxM = n;
        }
      }
      return {
        id: ag.id,
        name: ag.name,
        color: ag.color,
        model: topModel || '—',
        sessions: ag.sessions,
        tokens: ag.hasTokens ? ag.tokens : null,
      };
    });

  const { avgPromptLength, topPhrases } = extractTopPhrases(
    allowedPromptSamples,
    (text) => redactor.redactText(scrubNames(text))
  );

  return {
    schemaVersion: 1,
    year,
    timeZone: tz,
    generatedAt: new Date().toISOString(),
    privacySummary: {
      excludedProjectCount,
      keepExcludedTotals: redactor.config.keepExcludedTotals,
      hideCost: redactor.config.hideCost,
      defaultShareSafe: redactor.config.defaultShareSafe,
      preferredPoster: redactor.config.preferredPoster,
      keywordCount: redactor.config.redactKeywords.length,
    },
    summary: {
      activeDays: activeDates.length,
      longestStreak: streak ? streak.days : 0,
      streakRange: streak ? { start: streak.start, end: streak.end } : null,
      totalSessions: countedSessions.length,
      totalTurns,
      maxTurnsSession: maxTurnsSession || null,
      totalTokens: hasAnyTokens ? totalTokens : null,
      cacheHitRatioPct: hasCacheStats && totalInput > 0 ? Math.round((totalCacheRead / totalInput) * 100) : null,
      estimatedCostUsd: !redactor.config.hideCost && hasAnyCost ? Number(totalCostUsd.toFixed(2)) : null,
      peakHour,
      nightRatioPct: countedSessions.length > 0 ? Math.round((nightSessions / countedSessions.length) * 100) : null,
      busiestDay,
      heaviestTokenDay,
      avgPromptLength,
      aiCodeRatioPct: extraMetrics.aiCodeRatioPct ?? null,
      gitReposCount: gitStats.gitReposCount,
      gitCommits: gitStats.gitCommits,
      gitLinesAdded: gitStats.gitLinesAdded,
      gitLinesRemoved: gitStats.gitLinesRemoved,
      gitAiCoAuthoredCommits: gitStats.gitAiCoAuthoredCommits,
      gitAiCommitRatioPct: gitStats.gitAiCommitRatioPct,
    },
    agents,
    projects: reported,
    hourly,
    heatmap,
    topPhrases,
    ...(warnings.length ? { warnings } : {}),
  };
}
