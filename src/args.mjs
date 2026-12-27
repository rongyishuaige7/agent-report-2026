/**
 * Strict CLI parsing. A slip such as `--excludes p1` or `--exclude p1 p2` must stop the run:
 * ignoring it would leave a private project in the report while the command still says "ok".
 */
const COMMON = ['year', 'tz', 'home', 'out'];
const COMMAND_FLAGS = {
  scan: COMMON,
  collect: [
    ...COMMON, 'config', 'inventory', 'exclude', 'alias', 'mask', 'redact', 'poster',
    'auto-safe', 'hide-cost', 'drop-excluded-totals', 'share-safe', 'no-git',
  ],
  render: [...COMMON, 'facts', 'insights', 'insights-json', 'insights-stdin', 'overwrite'],
  demo: [...COMMON, 'overwrite'],
};
const SWITCHES = new Set([
  'auto-safe', 'hide-cost', 'drop-excluded-totals', 'share-safe', 'no-git', 'insights-stdin', 'overwrite',
]);
const LISTS = new Set(['exclude', 'mask', 'alias', 'redact']);
const KNOWN = new Set(Object.values(COMMAND_FLAGS).flat());

function checkValue(name, value) {
  if (!value.trim() || (LISTS.has(name) && !/[^\s,，]/.test(value))) throw new Error(`--${name} needs a value.`);
  if (name === 'year' && !/^\d{4}$/.test(value.trim())) throw new Error(`--year expects four digits, got "${value}".`);
  if (name === 'poster' && !['panorama', 'card'].includes(value.trim())) {
    throw new Error(`--poster expects panorama or card, got "${value}".`);
  }
  if (name === 'tz') {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value.trim() });
    } catch {
      throw new Error(`Unknown time zone "${value}". Use an IANA name such as Asia/Shanghai.`);
    }
  }
}

export function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) return { command: 'help', flags: {} };

  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const eqIdx = token.indexOf('=');
    const name = eqIdx > 0 ? token.slice(2, eqIdx) : token.slice(2);
    if (!KNOWN.has(name)) throw new Error(`Unknown option --${name}. Run with --help to see the options.`);

    if (SWITCHES.has(name)) {
      if (eqIdx > 0) throw new Error(`--${name} is a switch and takes no value.`);
      flags[name] = true;
      continue;
    }
    let value = eqIdx > 0 ? token.slice(eqIdx + 1) : argv[i + 1];
    if (eqIdx <= 0) {
      if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value.`);
      i += 1;
    }
    checkValue(name, value);
    value = value.trim();
    flags[name] = LISTS.has(name) && flags[name] ? `${flags[name]},${value}` : value;
  }

  const [command = 'help', ...extra] = positional;
  const allowed = COMMAND_FLAGS[command];
  if (allowed) {
    if (extra.length) {
      throw new Error(`Unexpected argument "${extra[0]}". Join several items with commas and no spaces, e.g. --exclude p1,p2.`);
    }
    const misplaced = Object.keys(flags).find((name) => !allowed.includes(name));
    if (misplaced) throw new Error(`--${misplaced} does not apply to "${command}".`);
  }
  return { command, flags };
}
