import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathExists } from '../logfiles.mjs';

const AI_TRAILER_RE = /co-authored-by:[^\n]*(claude|anthropic|codex|openai|antigravity|gemini|copilot|cursor|windsurf|aider|opencode)/i;

const NO_STATS = {
  gitReposCount: null,
  gitCommits: null,
  gitLinesAdded: null,
  gitLinesRemoved: null,
  gitAiCoAuthoredCommits: null,
  gitAiCommitRatioPct: null,
};

/** Too slow, or more output than we accept: the numbers would be incomplete. */
const isCutShort = (err) => err?.code === 'ETIMEDOUT' || err?.code === 'ENOBUFS';

/** Returns null when git says no (not a repository, no commits yet); being cut short is thrown. */
function runGit(args, cwd, timeout) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout,
    });
  } catch (err) {
    if (isCutShort(err)) throw err;
    return null;
  }
}

function getDefaultGitAuthor(cwd) {
  const email = runGit(['config', '--get', 'user.email'], cwd, 6000)?.trim();
  if (email) return email;
  return runGit(['config', '--get', 'user.name'], cwd, 6000)?.trim() || '';
}

function realPath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}

/** All worktrees of a repository share one common directory, which is what identifies it here. */
function inspectWorkspace(rawPath) {
  if (!rawPath || rawPath.includes('://') || !pathExists(rawPath) || !fs.statSync(rawPath).isDirectory()) return null;
  const out = runGit(['rev-parse', '--show-toplevel', '--git-common-dir', 'HEAD'], rawPath, 6000);
  const [top, common, head] = (out || '').trim().split(/\r?\n/);
  if (!head) return null;
  return { top: realPath(top), repo: realPath(path.resolve(rawPath, common)), head };
}

/**
 * Collect read-only Git commit & line stats strictly for non-excluded local workspaces.
 * Worktrees and extra clones are common with coding agents; every commit is counted once.
 */
export function collectGitStats({ workspacePaths = [], excludedPaths = [], year, maxRepos = 25 }) {
  let cutShort = 0;
  let overLimit = 0;
  const unlessCutShort = (fn) => {
    try {
      return fn();
    } catch (err) {
      if (!isCutShort(err)) throw err;
      cutShort += 1;
      return null;
    }
  };

  // An excluded repository stays out even when a public worktree of it was used as well
  const hiddenRepos = new Set();
  for (const rawPath of excludedPaths) {
    const found = unlessCutShort(() => inspectWorkspace(rawPath));
    if (found && found.top === realPath(rawPath)) hiddenRepos.add(found.repo);
  }

  const repos = new Map(); // common git dir -> { cwd, heads }
  for (const rawPath of workspacePaths) {
    const found = unlessCutShort(() => inspectWorkspace(rawPath));
    if (!found || hiddenRepos.has(found.repo)) continue;
    const known = repos.get(found.repo);
    if (known) known.heads.add(found.head);
    else if (repos.size < maxRepos) repos.set(found.repo, { cwd: found.top, heads: new Set([found.head]) });
    else overLimit += 1;
  }

  const seenCommits = new Set();
  let reposWithCommits = 0;
  let totalAdded = 0;
  let totalRemoved = 0;
  let aiCommits = 0;

  for (const { cwd, heads } of repos.values()) {
    const out = unlessCutShort(() => {
      const author = getDefaultGitAuthor(cwd);
      return runGit([
        'log',
        `--since=${year}-01-01T00:00:00`,
        `--until=${year}-12-31T23:59:59`,
        '--no-merges',
        '--numstat',
        '--format=COMMIT_SEP%x00%H%x00%B%x00',
        ...(author ? [`--author=${author}`] : []),
        ...heads,
        '--',
      ], cwd, 15000);
    });

    const before = seenCommits.size;
    for (const block of (out || '').split('COMMIT_SEP\x00').slice(1)) {
      const [hash, body = '', statPart = ''] = block.split('\x00');
      if (seenCommits.has(hash)) continue;
      seenCommits.add(hash);
      if (AI_TRAILER_RE.test(body)) aiCommits += 1;

      for (const line of statPart.split('\n')) {
        if (!line) continue;
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        const a = Number(parts[0]);
        const d = Number(parts[1]);
        // Skip binary files ('-') and massive generated/vendored blobs (> 50k lines in one file)
        if (Number.isFinite(a) && a <= 50000) totalAdded += a;
        if (Number.isFinite(d) && d <= 50000) totalRemoved += d;
      }
    }
    if (seenCommits.size > before) reposWithCommits += 1;
  }

  const warnings = [];
  if (cutShort) warnings.push(`Git: ${cutShort} project(s) took too long or were too large to read. Commit and line totals are incomplete.`);
  if (overLimit) warnings.push(`Git: only the ${maxRepos} most used repositories were counted; ${overLimit} more project(s) were left out.`);

  const totalCommits = seenCommits.size;
  if (totalCommits === 0) return { ...NO_STATS, warnings };
  return {
    gitReposCount: reposWithCommits,
    gitCommits: totalCommits,
    gitLinesAdded: totalAdded,
    gitLinesRemoved: totalRemoved,
    gitAiCoAuthoredCommits: aiCommits,
    gitAiCommitRatioPct: Math.round((aiCommits / totalCommits) * 100),
    warnings,
  };
}
