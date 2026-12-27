import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderReportHtml } from '../src/render/render.mjs';
import { buildYearCalendarDates } from '../src/time.mjs';

/** Accepts any property access or call, so page code can set itself up without a browser. */
function anything() {
  const own = new Map();
  return new Proxy(function stub() {}, {
    get(_, key) {
      if (key === Symbol.toPrimitive) return () => 0;
      if (key === Symbol.iterator) return function* none() {};
      if (!own.has(key)) own.set(key, anything());
      return own.get(key);
    },
    set(_, key, value) { own.set(key, value); return true; },
    apply: () => anything(),
  });
}

/** A canvas that remembers every string written on it. */
function recordingCanvas(drawn) {
  const own = { font: '10px x' };
  const sizeOf = () => Number(/([\d.]+)px/.exec(own.font)[1]);
  const ctx = new Proxy(own, {
    get(_, key) {
      if (key in own) return own[key];
      if (key === 'measureText') return (s) => ({ width: Array.from(String(s)).length * sizeOf(), actualBoundingBoxLeft: 0 });
      if (key === 'getTransform') return () => ({ a: 1 });
      if (key === 'createImageData') return () => ({ data: [] });
      if (key === 'fillText') return (s) => { drawn.push(String(s)); };
      return () => anything();
    },
    set(_, key, value) { own[key] = value; return true; },
  });
  return { getContext: () => ctx };
}

/** Runs the report's own script up to the point where it would start drawing on screen. */
function loadPage(facts, insights) {
  const html = renderReportHtml({ facts, insights });
  const code = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (m) => m[1]).at(-1);
  const [setup, start] = code.split(/\n\s*\/\/ =+\n\s*\/\/ START\n/);
  assert.ok(start, 'the page script must still have its START section');

  const drawn = [];
  const noop = () => {};
  const document = {
    documentElement: anything(),
    querySelector: () => anything(),
    querySelectorAll: () => [],
    addEventListener: noop,
    createElement: (tag) => (tag === 'canvas' ? recordingCanvas(drawn) : anything()),
  };
  const window = { addEventListener: noop, devicePixelRatio: 1 };
  const page = vm.runInNewContext(
    `${setup}\n;({ CARDS, SHAPES, Posters, setShareSafe, freeText, state })`,
    {
      document, window, navigator: {}, performance, localStorage: anything(), DOMMatrix: function DOMMatrix() {},
      matchMedia: () => ({ matches: false, addEventListener: noop }),
      innerWidth: 1280, innerHeight: 800, setTimeout: noop, clearTimeout: noop, requestAnimationFrame: () => 1,
    }
  );
  const poster = (style) => {
    drawn.length = 0;
    page.Posters.render(recordingCanvas(drawn), style, 1);
    return drawn.join('\n');
  };
  return { ...page, poster };
}

const heatmap = buildYearCalendarDates(2026).map((date) => {
  const total = date.startsWith('2026-07') ? 3 : 0;
  return { date, total, byAgent: total ? { claude: total } : {} };
});
const project = (id, action, displayName) => ({
  id, action, displayName, displayPath: `~/${displayName}`, isRedacted: false, sensitive: false,
  sessions: 40, tokens: 1000, costUsd: null, primaryAgent: 'Claude Code',
});
const facts = {
  year: 2026,
  timeZone: 'Asia/Shanghai',
  generatedAt: '2026-12-27T00:00:00.000Z',
  privacySummary: {},
  summary: { totalSessions: 93, peakHour: 3 },
  agents: [{ id: 'claude', name: 'Claude Code', color: '#e07b53', model: 'x', sessions: 93, tokens: 1000 }],
  projects: [project('p1', 'public', 'zeus-core'), project('p2', 'public', 'notes')],
  hourly: Array.from({ length: 24 }, (_, h) => (h === 3 ? 93 : 0)),
  heatmap,
  topPhrases: [
    { text: '看看 zeus-core', count: 50 },
    { text: '再试试', count: 40 },
    { text: '跑zeus-core', count: 20 },
  ],
};
const insights = { personaTitle: '守着 zeus-core 的人', promptStyleNote: '三句话不离 zeus-core。' };

test('the seal switch covers project names inside catchphrases, on the page and in both posters', () => {
  const page = loadPage(facts, insights);
  const quote = () => page.CARDS.phrases.text(null, null, page.SHAPES.wide).replace(/<[^>]+>/g, '');
  const note = () => page.CARDS.phrases.copy({ unit: 1 }).note;

  // Untaped, the names are there: this proves the recorder sees what the posters print
  assert.match(quote(), /「看看 zeus-core」/);
  assert.match(note(), /跑zeus-core/);
  for (const style of ['panorama', 'card']) assert.match(page.poster(style), /「看看 zeus-core」/, style);

  page.setShareSafe(true);
  assert.equal(quote(), '「看看 ██」');
  assert.doesNotMatch(note(), /zeus/);
  assert.match(note(), /再试试/);
  for (const style of ['panorama', 'card']) {
    const text = page.poster(style);
    assert.doesNotMatch(text, /zeus/, style);
    assert.match(text, /「看看 ██」/, style);
  }

  page.setShareSafe(false);
  assert.match(quote(), /zeus-core/);
});
