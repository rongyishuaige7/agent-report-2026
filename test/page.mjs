import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderReportHtml } from '../src/render/render.mjs';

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
export function loadPage(facts, insights, { width = 1280, height = 800, getComputedStyle } = {}) {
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
    `${setup}\n;({ REPO, REPO_CODE, CARDS, SHAPES, KINDS, Deck, Posters, fitText, readSeconds, rowAt, setPhrase, startOf, stepRuler, setShareSafe, freeText, state })`,
    {
      document, window, navigator: {}, performance, localStorage: anything(), DOMMatrix: function DOMMatrix() {},
      matchMedia: () => ({ matches: false, addEventListener: noop }),
      innerWidth: width, innerHeight: height, getComputedStyle, setTimeout: noop, clearTimeout: noop, requestAnimationFrame: () => 1,
    }
  );
  const poster = (style) => {
    drawn.length = 0;
    page.Posters.render(recordingCanvas(drawn), style, 1);
    return drawn.join('\n');
  };
  return { ...page, poster };
}
