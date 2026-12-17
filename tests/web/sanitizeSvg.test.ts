// @vitest-environment jsdom
// OWNER: S13 diagrams. Attack corpus for sanitizeSvg plus the spec/example contract.
import { describe, expect, it } from 'vitest';
import { sanitizeSvg } from '../../web/src/diagrams/sanitizeSvg';
import { DIAGRAM_EXAMPLE_SVG, DIAGRAM_SPEC, extractSvg, splitSvgFences } from '../../shared/diagram';
import { MAX_SVG_BYTES } from '../../shared/ai';

/** Parse sanitiser output the way the page will (innerHTML into an HTML element). */
function mount(html: string | null): HTMLDivElement {
  const div = document.createElement('div');
  if (html) div.innerHTML = html;
  return div;
}

const wrap = (inner: string, attrs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"${attrs}>${inner}</svg>`;

const ALLOWED = new Set([
  'svg', 'g', 'path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text', 'tspan',
  'title', 'desc', 'defs', 'marker', 'use', 'lineargradient', 'stop',
]);

/** Generic invariants every output must meet, whatever the input was. */
function assertSafe(out: string | null) {
  if (out === null) return;
  const div = mount(out);
  const root = div.firstElementChild;
  expect(root?.localName).toBe('svg');
  expect(div.children).toHaveLength(1);
  for (const el of Array.from(div.querySelectorAll('*'))) {
    expect(ALLOWED.has(el.localName.toLowerCase()), `element <${el.localName}>`).toBe(true);
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      const v = a.value.replace(/\s+/g, '').toLowerCase();
      expect(name.startsWith('on'), `handler ${name}`).toBe(false);
      expect(v).not.toContain('javascript:');
      expect(v).not.toContain('data:');
      expect(v).not.toContain('expression(');
      expect(v).not.toContain('@import');
      if (name === 'href' || name === 'xlink:href') expect(a.value).toMatch(/^#[\w.-]+$/);
      const urls = a.value.match(/url\([^)]*\)/gi) ?? [];
      for (const u of urls) expect(u).toMatch(/^url\(#[\w.-]+\)$/);
    }
  }
  expect(out.toLowerCase()).not.toMatch(/<script|<style|<foreignobject|<iframe|<img|<image|<a[\s>]|<set|<animate|<object|<embed/);
}

describe('sanitizeSvg: attacks', () => {
  const attacks: [string, string][] = [
    ['script element', wrap('<script>alert(1)</script><rect width="10" height="10"/>')],
    ['script with xlink href', wrap('<script xlink:href="https://evil.example/x.js"></script>')],
    ['onload on root', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="5" height="5"/></svg>'],
    ['onclick / onmouseover on shapes', wrap('<rect onclick="alert(1)" onmouseover="alert(2)" width="5" height="5"/>')],
    ['javascript: href on <a>', wrap('<a href="javascript:alert(1)"><text x="1" y="9">click</text></a>')],
    ['javascript: xlink:href on <a>', wrap('<a xlink:href="javascript:alert(1)"><circle r="4"/></a>')],
    ['entity-encoded javascript: on use', wrap('<use href="&#106;avascript:alert(1)"/>')],
    ['tab-split javascript: on use', wrap('<use href="java\tscript:alert(1)"/>')],
    ['external <use> https', wrap('<use href="https://evil.example/sprite.svg#icon"/>')],
    ['external <use> protocol-relative xlink', wrap('<use xlink:href="//evil.example/s.svg#a"/>')],
    ['data URL in xlink:href', wrap('<use xlink:href="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+"/>')],
    ['foreignObject with html', wrap('<foreignObject width="100" height="100"><iframe src="javascript:alert(1)"></iframe><div onclick="alert(1)">hi</div></foreignObject>')],
    ['<style> with @import', wrap('<style>@import url(https://evil.example/x.css); rect{fill:red}</style><rect width="5" height="5"/>')],
    ['<style> with url() background', wrap('<style>svg{background:url(https://evil.example/track.png)}</style>')],
    ['style attr url(http)', wrap('<rect width="5" height="5" style="fill:url(https://evil.example/p.svg#g);stroke:var(--ink)"/>')],
    ['style attr behaviour and expression', wrap('<rect style="behavior:url(x.htc);width:expression(alert(1));-moz-binding:url(x.xml#y)"/>')],
    ['style attr escapes and comments', wrap('<rect style="fill:\\75 rl(x);stroke:/**/url(https://evil.example)"/>')],
    ['presentation fill url(http)', wrap('<rect width="5" height="5" fill="url(https://evil.example/p.svg#g)"/>')],
    ['filter / mask / clip-path urls', wrap('<rect filter="url(https://e.example#f)" mask="url(#m)" clip-path="url(//e.example#c)"/>')],
    ['SMIL <set> to javascript', wrap('<a><set attributeName="href" to="javascript:alert(1)"/><text>x</text></a>')],
    ['SMIL <animate> href values', wrap('<a><animate attributeName="href" values="javascript:alert(1)"/><text>x</text></a>')],
    ['animateTransform / animateMotion', wrap('<g><animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="1s"/><animateMotion path="M0 0 L9 9"/></g>')],
    ['<image> external pixel', wrap('<image href="https://tracker.example/p.png" width="1" height="1"/>')],
    ['<iframe> / <object> / <embed>', wrap('<iframe srcdoc="<script>alert(1)</script>"></iframe><object data="x.swf"></object><embed src="x.swf"/>')],
    ['<feImage> in a filter', wrap('<filter id="f"><feImage href="https://evil.example/i.png"/></filter><rect filter="url(#f)"/>')],
    ['mXSS via title breakout', wrap('<title><img src=x onerror=alert(1)></title><rect/>')],
    ['mXSS via style in svg', '<svg></p><style><a id="</style><img src=1 onerror=alert(1)>"></style></svg>'],
    ['CDATA breakout in desc', wrap('<desc><![CDATA[</desc><script>alert(1)</script>]]></desc>')],
    ['linearGradient external href', wrap('<defs><linearGradient id="g" href="https://evil.example/g.svg#x"><stop offset="0" stop-color="#000"/></linearGradient></defs><rect fill="url(#g)"/>')],
    ['data URL on gradient', wrap('<linearGradient id="g" xlink:href="data:image/svg+xml,&lt;svg onload=alert(1)&gt;"/>')],
    ['vbscript and odd protocols', wrap('<use href="vbscript:msgbox(1)"/><use href="javascript&colon;alert(1)"/>')],
    ['xml-stylesheet + doctype entities', '<?xml-stylesheet href="https://evil.example/x.css"?><!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg"><text>&b;</text></svg>'],
    ['html around the svg', '<img src=x onerror=alert(1)><svg xmlns="http://www.w3.org/2000/svg"><rect/></svg><script>alert(1)</script>'],
    ['nested svg with handler', wrap('<svg onload="alert(1)"><rect/></svg>')],
    ['data attribute smuggling', wrap('<g data-step="1" data-caption="ok" data-foo="javascript:alert(1)" data-x-href="x"><rect/></g>')],
    ['aria / class / tabindex', wrap('<rect class="hdr-danger" tabindex="0" aria-label="x" focusable="true"/>')],
  ];

  it.each(attacks)('%s is neutralised', (_name, input) => {
    const out = sanitizeSvg(input);
    // The drawing is cleaned, not thrown away: a safe <svg> is still returned.
    expect(out).not.toBeNull();
    assertSafe(out);
  });

  it('keeps safe drawing next to the attack', () => {
    const out = sanitizeSvg(wrap('<script>alert(1)</script><rect width="10" height="10" fill="none" stroke="var(--ink)"/>'))!;
    const div = mount(out);
    expect(div.querySelector('rect')?.getAttribute('stroke')).toBe('var(--ink)');
    expect(div.querySelector('script')).toBeNull();
  });

  it('drops the external <use> element entirely and keeps local ones', () => {
    const out = sanitizeSvg(
      wrap('<defs><path id="dot" d="M0 0 L1 1"/></defs><use href="#dot"/><use href="https://evil.example/s.svg#dot"/><use xlink:href="#dot" x="5"/>'),
      { idPrefix: 'p1-' },
    )!;
    const uses = mount(out).querySelectorAll('use');
    expect(uses).toHaveLength(2);
    for (const u of Array.from(uses)) {
      expect(u.getAttribute('href')).toBe('#p1-dot');
      expect(u.hasAttribute('xlink:href')).toBe(false);
    }
  });

  it('rejects <use> chains that could expand exponentially', () => {
    const out = sanitizeSvg(
      wrap('<g id="a"><rect/></g><g id="b"><use href="#a"/><use href="#a"/></g><g id="c"><use href="#b"/><use href="#b"/></g><use href="#c"/><use href="#c"/>'),
    )!;
    const div = mount(out);
    // No surviving <use> points at content that itself holds a <use>: expansion stays linear.
    const uses = Array.from(div.querySelectorAll('use'));
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) {
      const target = div.querySelector(u.getAttribute('href')!)!;
      expect(target).not.toBeNull();
      expect(target.localName).not.toBe('use');
      expect(target.querySelector('use')).toBeNull();
    }
  });

  it('rejects self-referencing <use>', () => {
    const out = sanitizeSvg(wrap('<g id="loop"><use href="#loop"/></g>'))!;
    expect(mount(out).querySelector('use')).toBeNull();
  });

  it('caps the number of <use> elements', () => {
    const many = Array.from({ length: 200 }, () => '<use href="#d"/>').join('');
    const out = sanitizeSvg(wrap(`<circle id="d" r="1"/>${many}`))!;
    expect(mount(out).querySelectorAll('use').length).toBeLessThanOrEqual(40);
  });

  it('rejects input over MAX_SVG_BYTES', () => {
    const big = wrap(`<desc>${'x'.repeat(MAX_SVG_BYTES)}</desc>`);
    expect(sanitizeSvg(big)).toBeNull();
    // Multi-byte characters count as bytes, not code units.
    const wide = wrap(`<desc>${'é'.repeat(Math.ceil(MAX_SVG_BYTES / 2))}</desc>`);
    expect(sanitizeSvg(wide)).toBeNull();
  });

  it('rejects absurd element counts that fit in the byte limit', () => {
    const tiny = Array.from({ length: 4000 }, () => '<g/>').join('');
    expect(tiny.length).toBeLessThan(MAX_SVG_BYTES);
    expect(sanitizeSvg(wrap(tiny))).toBeNull();
  });

  it('returns null for non-svg and empty input', () => {
    expect(sanitizeSvg('')).toBeNull();
    expect(sanitizeSvg('   ')).toBeNull();
    expect(sanitizeSvg('<div>hello</div>')).toBeNull();
    expect(sanitizeSvg('<math><mi xlink:href="javascript:alert(1)">x</mi></math>')).toBeNull();
    expect(sanitizeSvg(undefined as unknown as string)).toBeNull();
    expect(sanitizeSvg('<script>alert(1)</script>')).toBeNull();
  });

  it('prefixes ids so a drawing cannot clobber page globals', () => {
    const out = sanitizeSvg(
      wrap('<rect id="arrow"/><rect id="location"/><rect id="cookie"/><rect id="bad id"/><rect id="box"/><rect id="arrow"/>'),
      { idPrefix: 'q-' },
    )!;
    const ids = Array.from(mount(out).querySelectorAll('[id]')).map((e) => e.id);
    // Document-clobbering names are dropped outright; the rest are prefixed and unique.
    expect(ids).toEqual(['q-arrow', 'q-box']);
  });

  it('turns dangling local references into nothing', () => {
    const out = sanitizeSvg(wrap('<rect fill="url(#nope)" marker-end="url(#gone)" stroke="var(--ink)"/>'))!;
    const rect = mount(out).querySelector('rect')!;
    expect(rect.getAttribute('fill')).toBe('none');
    expect(rect.hasAttribute('marker-end')).toBe(false);
  });

  it('keeps only safe style declarations', () => {
    const out = sanitizeSvg(
      wrap('<rect style="fill: var(--wash); stroke-width: 1.5; position: fixed; top: 0; background: red; stroke: #000 !important"/>'),
    )!;
    expect(mount(out).querySelector('rect')!.getAttribute('style')).toBe(
      'fill:var(--wash);stroke-width:1.5;stroke:var(--ink)',
    );
  });

  it('clamps step numbers and captions', () => {
    const out = sanitizeSvg(
      wrap(`<g data-step="2" data-caption="  two  "><rect/></g><g data-step="-1"><rect/></g><g data-step="1e9"/><g data-step="3" data-caption="${'c'.repeat(400)}"/>`),
    )!;
    const groups = Array.from(mount(out).querySelectorAll('g'));
    expect(groups[0].getAttribute('data-step')).toBe('2');
    expect(groups[0].getAttribute('data-caption')).toBe('two');
    expect(groups[1].hasAttribute('data-step')).toBe(false);
    expect(groups[2].hasAttribute('data-step')).toBe(false);
    expect(groups[3].getAttribute('data-caption')).toHaveLength(200);
  });

  it('escapes markup-looking text instead of running it', () => {
    const out = sanitizeSvg(wrap('<text x="1" y="9">&lt;script&gt;alert(1)&lt;/script&gt; a &lt; b</text>'))!;
    const div = mount(out);
    expect(div.querySelector('script')).toBeNull();
    expect(div.querySelector('text')!.textContent).toBe('<script>alert(1)</script> a < b');
  });
});

describe('sanitizeSvg: theming and layout', () => {
  it('maps raw colours onto theme variables', () => {
    const out = sanitizeSvg(
      wrap(
        '<rect fill="#000" stroke="white"/><rect fill="#ffffff" stroke="rgb(20,20,20)"/><circle fill="#888" stroke="red"/>' +
          '<stop stop-color="black"/><rect fill="var(--ink, #000)" stroke="currentColor"/>',
      ),
    )!;
    const els = Array.from(mount(out).querySelectorAll('rect, circle, stop'));
    expect(els.map((e) => [e.getAttribute('fill'), e.getAttribute('stroke') ?? e.getAttribute('stop-color')])).toEqual([
      ['var(--ink)', 'var(--faint)'],
      ['var(--paper-raised)', 'var(--ink)'],
      ['var(--wash)', 'var(--anchor)'],
      [null, 'var(--ink)'],
      ['var(--ink)', 'currentColor'],
    ]);
  });

  it('forces width 100% / height auto and keeps the coordinate system', () => {
    const out = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" style="width:400px"><rect/></svg>')!;
    const svg = mount(out).querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 400 200');
    expect(svg.hasAttribute('width')).toBe(false);
    expect(svg.hasAttribute('height')).toBe(false);
    expect(svg.getAttribute('style')).toBe('width:100%;height:auto');
  });

  it('accepts a ```svg fenced block and svg wrapped in prose', () => {
    const fenced = 'Here you go:\n```svg\n' + wrap('<rect width="5" height="5"/>') + '\n```\nHope it helps.';
    expect(mount(sanitizeSvg(fenced)).querySelector('rect')).not.toBeNull();
    const prose = 'Sure. ' + wrap('<circle r="3"/>') + ' Done.';
    expect(mount(sanitizeSvg(prose)).querySelector('circle')).not.toBeNull();
  });
});

describe('DIAGRAM_EXAMPLE_SVG and DIAGRAM_SPEC', () => {
  it('the example survives intact', () => {
    const out = sanitizeSvg(DIAGRAM_EXAMPLE_SVG, { idPrefix: '' })!;
    expect(out).not.toBeNull();
    const before = mount(DIAGRAM_EXAMPLE_SVG);
    const after = mount(out);
    const shape = (d: HTMLElement) =>
      Array.from(d.querySelectorAll('*')).map((e) => {
        const attrs = Array.from(e.attributes)
          .filter((a) => !['style', 'xmlns'].includes(a.name))
          .map((a) => `${a.name}=${a.value}`)
          .sort();
        return `${e.localName}[${attrs.join(',')}]${e.children.length ? '' : e.textContent}`;
      });
    expect(shape(after)).toEqual(shape(before));
  });

  it('the example follows its own spec', () => {
    const div = mount(DIAGRAM_EXAMPLE_SVG);
    const svg = div.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBeTruthy();
    expect(svg.hasAttribute('width')).toBe(false);
    expect(svg.querySelector(':scope > title')?.textContent).toBeTruthy();
    const steps = Array.from(svg.querySelectorAll('[data-step]'));
    expect(steps.map((g) => g.getAttribute('data-step'))).toEqual(['1', '2', '3']);
    for (const g of steps) expect(g.getAttribute('data-caption')).toMatch(/\.$/);
    // Colours only through CSS variables.
    for (const el of Array.from(svg.querySelectorAll('[fill],[stroke]'))) {
      for (const a of ['fill', 'stroke']) {
        const v = el.getAttribute(a);
        if (v !== null) expect(v).toMatch(/^(none|var\(--[a-z-]+\))$/);
      }
    }
    expect(DIAGRAM_EXAMPLE_SVG).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    expect(new TextEncoder().encode(DIAGRAM_EXAMPLE_SVG).length).toBeLessThan(8 * 1024);
  });

  it('the spec is short and names the step markup and theme variables', () => {
    expect(DIAGRAM_SPEC.length).toBeLessThanOrEqual(1300);
    expect(DIAGRAM_SPEC).toContain('data-step');
    expect(DIAGRAM_SPEC).toContain('data-caption');
    for (const v of ['--ink', '--graphite', '--faint', '--anchor', '--ai-ink', '--paper-raised', '--font-voice', '--font-sans']) {
      expect(DIAGRAM_SPEC).toContain(v);
    }
  });
});

describe('fence helpers', () => {
  it('extractSvg finds the svg in a fence, in prose, or not at all', () => {
    expect(extractSvg('```svg\n<svg><rect/></svg>\n```')).toBe('<svg><rect/></svg>');
    expect(extractSvg('look: <svg viewBox="0 0 1 1"></svg>!')).toBe('<svg viewBox="0 0 1 1"></svg>');
    expect(extractSvg('no drawing here')).toBeNull();
    expect(extractSvg('<svg unclosed')).toBeNull();
  });

  it('splitSvgFences separates text from diagrams and leaves other code alone', () => {
    const md = 'Intro\n```svg\n<svg><rect/></svg>\n```\nMiddle\n```js\nconst a = 1;\n```\nEnd';
    const parts = splitSvgFences(md);
    expect(parts.map((p) => p.type)).toEqual(['text', 'svg', 'text']);
    expect(parts[1]).toEqual({ type: 'svg', svg: '<svg><rect/></svg>' });
    expect(parts[2].type === 'text' && parts[2].text).toContain('const a = 1;');
    expect(splitSvgFences('')).toEqual([]);
  });
});
