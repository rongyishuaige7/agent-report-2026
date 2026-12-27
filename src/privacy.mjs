import os from 'node:os';
import path from 'node:path';

const SENSITIVE_PATTERNS = [
  { re: /\b(corp|company|internal|intranet|enterprise|prod|production)\b/i, reason: '命中企业/内部目录关键词' },
  { re: /\b(client|customer|vendor|contract|nda|billing|fintech|clearing|paygate|bank)\b/i, reason: '命中客户/商业敏感词' },
  { re: /\b(private|secret|vault|confidential|personal|salary|tax|hr)\b/i, reason: '位于私密目录' },
  { re: /\/(work|jobs|office|clients)\//i, reason: '位于工作目录层级' },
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

export function detectSensitivity(rawPath, gitRemote = '') {
  const haystack = `${rawPath || ''} ${gitRemote || ''}`;
  for (const { re, reason } of SENSITIVE_PATTERNS) {
    if (re.test(haystack)) {
      return { sensitive: true, reason };
    }
  }
  if (gitRemote && !/github\.com|gitlab\.com|gitee\.com|codeberg\.org/i.test(gitRemote)) {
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
  if (rawConfig.projects && typeof rawConfig.projects === 'object') {
    for (const [k, v] of Object.entries(rawConfig.projects)) {
      const action = typeof v === 'string' ? v : v?.action;
      if (action && !ALLOWED_ACTIONS.has(action)) {
        throw new Error(`Invalid action "${action}" for project "${k}". Allowed: public, alias, mask, exclude.`);
      }
    }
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

export function createRedactor(privacyConfig) {
  const cfg = normalizePrivacyConfig(privacyConfig);
  const compiled = cfg.redactKeywords
    .filter((k) => k.length > 0)
    .sort((a, b) => b.length - a.length)
    .map((kw) => new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'));

  function redactText(text) {
    if (!text || typeof text !== 'string') return '';
    let out = text;
    for (const re of compiled) {
      out = out.replace(re, '██████');
    }
    return out;
  }

  function resolveProjectPolicy(projectEntry, fallbackIndex = 0) {
    const rule =
      cfg.projects[projectEntry.id] ||
      cfg.projects[projectEntry.name] ||
      cfg.projects[projectEntry.shortPath] ||
      cfg.projects[projectEntry.path];

    let action = rule?.action;
    if (!action) {
      action = cfg.autoSafe && projectEntry.sensitive ? 'alias' : 'public';
    }
    const alias = rule?.alias || projectEntry.suggestedAlias || assignCodename(fallbackIndex);
    return { action, alias };
  }

  /**
   * Hard-sanitize a project entry BEFORE it ever reaches facts.json, LLM insights, or HTML output.
   * For excluded/aliased/masked projects, the real name and real filesystem path are never written.
   */
  function sanitizeProject(projectEntry, fallbackIndex = 0) {
    const { action, alias } = resolveProjectPolicy(projectEntry, fallbackIndex);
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
      displayPath: redactText(projectEntry.shortPath),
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
