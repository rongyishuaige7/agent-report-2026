import os from 'node:os';
import path from 'node:path';

const SENSITIVE_PATTERNS = [
  { re: /\b(corp|company|internal|intranet|enterprise|prod|production)\b/i, reason: '命中企业/内部目录关键词' },
  { re: /\b(client|customer|vendor|contract|nda|billing|fintech|clearing|paygate|bank)\b/i, reason: '命中客户/商业敏感词' },
  { re: /\b(private|secret|vault|confidential|personal|salary|tax|hr)\b/i, reason: '位于私密目录' },
  { re: /\/(work|jobs|office|clients)\//i, reason: '位于工作目录层级', foldersOnly: true },
  { re: /(公司|企业|内部|内网|生产环境|正式环境|政务|军工|国企|外包)/, reason: '命中中文企业/内部关键词' },
  { re: /(客户|甲方|合同|保密|商务|商业|电商|跨境|结算|支付|清算|金融|银行|账单|财务|税务|营收|投研|量化)/, reason: '命中中文商业/客户敏感词' },
  { re: /(私密|机密|私人|个人隐私|薪酬|薪资|工资|人事|简历|病历|护照|证件)/, reason: '命中中文私密目录关键词' },
];

const CODENAMES = [
  'Project Obsidian',
  'Project Horizon',
  'Project Cipher',
  'Project Atlas',
  'Project Meridian',
  'Project Echo',
  'Project Vanguard',
  'Project Solstice',
  'Project Cobalt',
  'Project Zenith',
  'Project Drift',
  'Project Northstar',
];

const ALLOWED_PRIVACY_KEYS = new Set([
  'projects',
  'redactKeywords',
  'hideCost',
  'keepExcludedTotals',
  'defaultShareSafe',
  'autoSafe',
  'language',
  'preferredPoster',
]);

const ALLOWED_ACTIONS = new Set(['public', 'alias', 'mask', 'exclude']);

export function normalizeProjectPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  let clean = rawPath.trim().replace(/\\/g, '/');
  if (clean.length > 1 && clean.endsWith('/')) clean = clean.slice(0, -1);
  return clean;
}

export function shortenHomePath(absPath) {
  if (!absPath) return '';
  const home = os.homedir().replace(/\\/g, '/');
  const norm = normalizeProjectPath(absPath);
  if (norm === home) return '~';
  if (norm.startsWith(`${home}/`)) return `~/${norm.slice(home.length + 1)}`;
  return norm;
}

export function deriveProjectName(rawPath) {
  const norm = normalizeProjectPath(rawPath);
  if (!norm || norm === '~' || norm === '/') return 'Home / Misc';
  const base = path.posix.basename(norm);
  return base || norm;
}

const PUBLIC_GIT_HOSTS = ['github.com', 'gitlab.com', 'gitee.com', 'codeberg.org'];

/** The server in a Git address, or '' when the address is a folder on this machine. */
function gitHost(remote) {
  if (/^file:/i.test(remote)) return '';
  const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:]+)/i.exec(remote);
  if (url) return url[1].toLowerCase();
  const scp = /^(?:[^/\\@:]+@)?([^/\\@:]{2,}):/.exec(remote); // git@host:repo; a single letter is a Windows drive
  return scp ? scp[1].toLowerCase() : '';
}

export function detectSensitivity(rawPath, gitRemote = '') {
  const remote = String(gitRemote || '').trim();
  const host = gitHost(remote);
  // Where a local clone was copied from says nothing about the project; its own path is checked anyway
  const address = host ? remote : '';
  for (const { re, reason, foldersOnly } of SENSITIVE_PATTERNS) {
    if (re.test(rawPath || '') || (!foldersOnly && re.test(address))) {
      return { sensitive: true, reason };
    }
  }
  if (host && !PUBLIC_GIT_HOSTS.some((name) => host === name || host.endsWith(`.${name}`))) {
    return { sensitive: true, reason: '命中自建/内网 Git 远端' };
  }
  return { sensitive: false, reason: '' };
}

export function assignCodename(index) {
  if (index < CODENAMES.length) return CODENAMES[index];
  return `Project Nova-${index + 1}`;
}

function splitList(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Validate privacy config strictly so typos like `excludeProjects` or `keywords`
 * fail loudly instead of silently leaking sensitive workspaces.
 */
export function validatePrivacyConfig(rawConfig) {
  if (rawConfig == null) return;
  if (typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    throw new Error('Invalid privacy config: expected a JSON object.');
  }
  const unknownKeys = Object.keys(rawConfig).filter((k) => !ALLOWED_PRIVACY_KEYS.has(k));
  if (unknownKeys.length > 0) {
    throw new Error(
      `Unknown privacy config key(s): ${unknownKeys.join(', ')}. Allowed keys: ${Array.from(ALLOWED_PRIVACY_KEYS).join(', ')}.`
    );
  }
  const { projects, redactKeywords } = rawConfig;
  if (projects != null) {
    if (typeof projects !== 'object' || Array.isArray(projects)) {
      throw new Error('Invalid privacy config: "projects" must be an object of project -> action.');
    }
    for (const [k, v] of Object.entries(projects)) {
      const action = typeof v === 'string' ? v : v?.action;
      if (!ALLOWED_ACTIONS.has(action)) {
        throw new Error(`Invalid action "${action}" for project "${k}". Allowed: public, alias, mask, exclude.`);
      }
      const extra = typeof v === 'object' ? Object.keys(v).filter((key) => key !== 'action' && key !== 'alias') : [];
      if (extra.length) throw new Error(`Unknown key(s) for project "${k}": ${extra.join(', ')}. Allowed: action, alias.`);
    }
  }
  if (redactKeywords != null && !Array.isArray(redactKeywords)) {
    throw new Error('Invalid privacy config: "redactKeywords" must be an array of strings.');
  }
}

export function mergeCliPrivacyFlags(baseConfig = {}, flags = {}) {
  validatePrivacyConfig(baseConfig);
  const merged = {
    ...baseConfig,
    projects: { ...(baseConfig.projects || {}) },
    redactKeywords: Array.isArray(baseConfig.redactKeywords) ? [...baseConfig.redactKeywords] : [],
  };

  for (const item of splitList(flags.exclude)) {
    merged.projects[item] = { action: 'exclude' };
  }
  for (const item of splitList(flags.mask)) {
    merged.projects[item] = { action: 'mask' };
  }
  for (const item of splitList(flags.alias)) {
    const eqIdx = item.indexOf('=');
    if (eqIdx > 0) {
      const key = item.slice(0, eqIdx).trim();
      const alias = item.slice(eqIdx + 1).trim();
      if (key) merged.projects[key] = { action: 'alias', alias };
    } else {
      merged.projects[item] = { action: 'alias' };
    }
  }
  for (const kw of splitList(flags.redact)) {
    if (!merged.redactKeywords.includes(kw)) merged.redactKeywords.push(kw);
  }

  if (flags['auto-safe']) merged.autoSafe = true;
  if (flags['hide-cost']) merged.hideCost = true;
  if (flags['drop-excluded-totals']) merged.keepExcludedTotals = false;
  if (flags['share-safe']) merged.defaultShareSafe = true;
  if (typeof flags.poster === 'string' && (flags.poster === 'panorama' || flags.poster === 'card')) {
    merged.preferredPoster = flags.poster;
  }

  return merged;
}

export function normalizePrivacyConfig(rawConfig = {}) {
  validatePrivacyConfig(rawConfig);
  const projects = {};
  if (rawConfig.projects && typeof rawConfig.projects === 'object') {
    for (const [key, val] of Object.entries(rawConfig.projects)) {
      if (typeof val === 'string') {
        projects[key] = { action: val };
      } else if (val && typeof val === 'object') {
        projects[key] = {
          action: val.action || 'public',
          alias: val.alias || '',
        };
      }
    }
  }
  const redactKeywords = Array.isArray(rawConfig.redactKeywords)
    ? rawConfig.redactKeywords.map((s) => String(s).trim()).filter(Boolean)
    : [];

  return {
    projects,
    redactKeywords,
    autoSafe: Boolean(rawConfig.autoSafe),
    hideCost: Boolean(rawConfig.hideCost),
    keepExcludedTotals: rawConfig.keepExcludedTotals !== false,
    defaultShareSafe: Boolean(rawConfig.defaultShareSafe),
    language: rawConfig.language || 'zh-CN',
    preferredPoster: rawConfig.preferredPoster || 'panorama',
  };
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Tie every privacy rule to a concrete project before anything is written.
 *
 * `pN` always means the number the user saw in `scan`. Counting again here would not do: collect
 * reads more than scan does, so the order, and with it the numbers, can come out differently.
 * A rule that matches nothing stops the run instead of silently protecting nothing.
 *
 * Returns { ids, rules }, both keyed by shortPath, plus `unseen`: the scanned projects that are
 * covered by a rule but have no session in this run (their names may still turn up in prompts).
 */
export function bindProjectRules(ruleByRef, projects, inventory = null) {
  const scanned = inventory?.projects || [];
  const idByPath = new Map(scanned.map((p) => [p.shortPath, p.id]));
  let nextId = scanned.reduce((max, p) => Math.max(max, Number(p.id.slice(1)) || 0), 0);
  const ids = new Map(projects.map((p) => [p.shortPath, idByPath.get(p.shortPath) || `p${(nextId += 1)}`]));

  const present = new Set(projects.map((p) => p.shortPath));
  const known = [...projects, ...scanned.filter((p) => !present.has(p.shortPath))];
  const bound = new Map(); // shortPath -> { rank, rule }
  const unknown = [];

  for (const [ref, rule] of Object.entries(ruleByRef)) {
    const target = normalizeProjectPath(ref);
    const byNumber = scanned.find((p) => p.id === target.toLowerCase());
    let hits = 0;
    for (const p of known) {
      const rank = byNumber ? (p.shortPath === byNumber.shortPath ? 4 : 0)
        : p.name === target ? 3 : p.shortPath === target ? 2 : p.path === target ? 1 : 0;
      if (!rank) continue;
      hits += 1;
      if (rank > (bound.get(p.shortPath)?.rank || 0)) bound.set(p.shortPath, { rank, rule });
    }
    if (!hits) unknown.push(ref);
  }

  if (unknown.length) {
    const needsScan = !inventory && unknown.every((ref) => /^p\d+$/i.test(ref));
    throw new Error(needsScan
      ? `Project number(s) ${unknown.join(', ')} refer to a scan list that was not found. Run scan first with the same --year and --home, or use the project name.`
      : `No project matches: ${unknown.join(', ')}. Nothing was written. Run scan to see the project list.`);
  }

  const rules = new Map(Array.from(bound, ([key, { rule }]) => [key, rule]));
  const unseen = known.filter((p) => !present.has(p.shortPath) && rules.has(p.shortPath));
  return { ids, rules, unseen };
}

/**
 * Removes the names of hidden projects from free text and folder paths, so an alias is not undone
 * by a catchphrase like "看看 zeus-core". Separators and case are ignored (zeus_core, ZeusCore);
 * a name never matches inside a longer word ("app" leaves "happy" alone).
 */
export function createNameScrubber(hidden) {
  const compiled = [...hidden]
    .sort((a, b) => b.name.length - a.name.length)
    .map(({ name, label }) => {
      const parts = name.split(/[-_.\s]+/).filter(Boolean);
      const letters = parts.join('');
      if (Array.from(letters).length < 2) return null;
      const before = /^[a-z0-9]/i.test(letters) ? '(?<![a-z0-9])' : '';
      const after = /[a-z0-9]$/i.test(letters) ? '(?![a-z0-9])' : '';
      return { re: new RegExp(before + parts.map(escapeRegExp).join('[-_.\\s]*') + after, 'gi'), label };
    })
    .filter(Boolean);
  return (text) => compiled.reduce((out, { re, label }) => out.replace(re, () => label || '██████'), String(text || ''));
}

export function createRedactor(privacyConfig) {
  const cfg = normalizePrivacyConfig(privacyConfig);
  const compiled = cfg.redactKeywords
    .filter((k) => k.length > 0)
    .sort((a, b) => b.length - a.length)
    .map((kw) => new RegExp(escapeRegExp(kw), 'gi'));

  function redactText(text) {
    if (!text || typeof text !== 'string') return '';
    let out = text;
    for (const re of compiled) {
      out = out.replace(re, '██████');
    }
    return out;
  }

  /** `rule` comes from bindProjectRules; projects without one follow --auto-safe or stay public. */
  function resolveProjectPolicy(projectEntry, rule) {
    const action = rule?.action || (cfg.autoSafe && projectEntry.sensitive ? 'alias' : 'public');
    return { action, alias: rule?.alias || projectEntry.suggestedAlias };
  }

  function scrubParents(shortPath, scrubNames) {
    const cut = shortPath.lastIndexOf('/') + 1;
    return scrubNames(shortPath.slice(0, cut)) + shortPath.slice(cut);
  }

  /**
   * Hard-sanitize a project entry BEFORE it ever reaches facts.json, LLM insights, or HTML output.
   * For excluded/aliased/masked projects, the real name and real filesystem path are never written.
   * A public project can sit inside a hidden one, so its parent folders are scrubbed as well.
   */
  function sanitizeProject(projectEntry, { action, alias }, scrubNames) {
    if (action === 'exclude') {
      return { excluded: true, action: 'exclude', id: projectEntry.id };
    }
    if (action === 'alias') {
      return {
        excluded: false,
        action: 'alias',
        id: projectEntry.id,
        displayName: alias,
        displayPath: `workspace://${alias.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')}`,
        isRedacted: true,
        sensitive: false,
      };
    }
    if (action === 'mask') {
      return {
        excluded: false,
        action: 'mask',
        id: projectEntry.id,
        displayName: '████████',
        displayPath: '~/████████/████████',
        isRedacted: true,
        sensitive: true,
      };
    }
    return {
      excluded: false,
      action: 'public',
      id: projectEntry.id,
      displayName: redactText(projectEntry.name),
      displayPath: redactText(scrubParents(projectEntry.shortPath, scrubNames)),
      isRedacted: false,
      sensitive: Boolean(projectEntry.sensitive),
    };
  }

  return {
    config: cfg,
    redactText,
    resolveProjectPolicy,
    sanitizeProject,
  };
}
