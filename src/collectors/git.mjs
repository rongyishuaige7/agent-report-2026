import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const AI_TRAILER_RE = /co-authored-by:[^\n]*(claude|anthropic|codex|openai|antigravity|gemini|copilot|cursor|windsurf|aider|opencode)/i;

function runGit(args, cwd, timeout = 4000) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout,
    });
  } catch {
    return null;
  }
}

function getDefaultGitAuthor(cwd) {
  const email = runGit(['config', '--get', 'user.email'], cwd, 2500)?.trim();
  if (email) return email;
  const name = runGit(['config', '--get', 'user.name'], cwd, 2500)?.trim();
  return name || '';
}

/**
 * Collect read-only Git commit & line stats strictly for non-excluded local workspaces.
 * Deduplicates by git top-level repo root and caps scan budget so it finishes quickly.
 */
export function collectGitStats({ workspacePaths = [], year, maxRepos = 25 }) {
  const seenRoots = new Set();
  const repoRoots = [];

  for (const rawPath of workspacePaths) {
    if (!rawPath || rawPath.includes('://') || !fs.existsSync(rawPath)) continue;
    let stat;
    try {
      stat = fs.statSync(rawPath);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;

    const top = runGit(['rev-parse', '--show-toplevel'], rawPath, 4000)?.trim();
    if (!top || seenRoots.has(top)) continue;
    seenRoots.add(top);
    repoRoots.push(top);
    if (repoRoots.length >= maxRepos) break;
  }

  if (!repoRoots.length) {
    return {
      gitReposCount: null,
      gitCommits: null,
      gitLinesAdded: null,
      gitLinesRemoved: null,
      gitAiCoAuthoredCommits: null,
      gitAiCommitRatioPct: null,
    };
  }

  const since = `${year}-01-01T00:00:00`;
  const until = `${year}-12-31T23:59:59`;

  let reposWithCommits = 0;
  let totalCommits = 0;
  let totalAdded = 0;
  let totalRemoved = 0;
  let aiCommits = 0;

  for (const repo of repoRoots) {
    const author = getDefaultGitAuthor(repo);
    const args = [
      'log',
      `--since=${since}`,
      `--until=${until}`,
      '--no-merges',
      '--numstat',
      '--format=COMMIT_SEP%x00%B%x00',
    ];
    if (author) args.push(`--author=${author}`);

    const out = runGit(args, repo, 5000);
    if (!out || !out.includes('COMMIT_SEP')) continue;

    const blocks = out.split('COMMIT_SEP\x00').slice(1);
    if (!blocks.length) continue;

    reposWithCommits += 1;
    for (const block of blocks) {
      const sepIdx = block.indexOf('\x00');
      const body = sepIdx >= 0 ? block.slice(0, sepIdx) : '';
      const statPart = sepIdx >= 0 ? block.slice(sepIdx + 1) : '';

      totalCommits += 1;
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
  }

  if (totalCommits === 0) {
    return {
      gitReposCount: null,
      gitCommits: null,
      gitLinesAdded: null,
      gitLinesRemoved: null,
      gitAiCoAuthoredCommits: null,
      gitAiCommitRatioPct: null,
    };
  }

  return {
    gitReposCount: reposWithCommits,
    gitCommits: totalCommits,
    gitLinesAdded: totalAdded,
    gitLinesRemoved: totalRemoved,
    gitAiCoAuthoredCommits: aiCommits,
    gitAiCommitRatioPct: Math.round((aiCommits / totalCommits) * 100),
  };
}
