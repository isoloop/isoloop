// Moves the inline <script> and <style> blocks of each rendered diagram into
// shared files next to it, so the pages run under `script-src 'self'` and
// `style-src 'self'`, as the hosting guide's policy does, and the seven pages
// share one copy of the viewer. JSON data blocks (`type="application/json"`) stay
// inline: a CSP doesn't apply to them. Archify renders the same viewer code
// and styles into every page, so the files are named by content hash.
//
// A <style> inside an <svg> (archify puts one in its architecture diagrams)
// can't become a <link> in place: in SVG, <link> isn't a void element, so the
// parser makes it the parent of everything after it, and none of that is
// drawn. Those stylesheets go to the <head> instead, which also repairs pages
// externalized before this rule.
//
// The viewer's Export puts the fonts into every file it makes, and reads them
// as text from the element with the id `archify-fonts`. Archify gives that id
// to the <style> that holds them, which becomes a <link> here, and a <link> has
// no text. So each page gets an empty data block with the id, and a shared
// viewer script fills it with the font stylesheet. A page externalized before
// this rule gets both too.
//
// A shape whose colour is a `style="fill: …"` attribute (the lifecycle's start
// marker) gets a `fill="…"` attribute instead. `style-src 'self'` refuses the
// style, and the site's build turns it into a class that Export leaves out, so
// the marker came out black.
//
// Run after re-rendering (README.md): node docs/diagrams/externalize.mjs
// Same approach as isoloop/web apps/dashboards/plant/architecture/externalize.mjs.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = /<script(\s[^>]*)?>([\s\S]*?)<\/script>/g;
const STYLE = /<style(\s[^>]*)?>([\s\S]*?)<\/style>/g;
const SVG = /<svg[\s>][\s\S]*?<\/svg>/g;
const VIEWER_LINK = /<link rel="stylesheet" href="\.\/viewer-[0-9a-f]{10}\.css">/g;
const hash = (body) => createHash('sha256').update(body).digest('hex').slice(0, 10);

/** Moves every viewer stylesheet link found inside an <svg> into the <head>. */
export function hoistSvgLinks(html) {
  const hoisted = [];
  const out = html.replace(SVG, (svg) =>
    svg.replace(VIEWER_LINK, (link) => {
      hoisted.push(link);
      return '';
    }),
  );
  const head = out.slice(0, out.indexOf('</head>'));
  const missing = [...new Set(hoisted)].filter((link) => !head.includes(link));
  if (missing.length === 0) return out;
  return out.replace('</head>', `${missing.map((link) => `  ${link}\n`).join('')}</head>`);
}

/** Turns a shape's `style="fill: …"` into a `fill="…"` attribute. */
export function fillAttributes(html) {
  return html.replace(SVG, (svg) => svg.replace(/ style="fill: ([^";]+);?"/g, ' fill="$1"'));
}

const FONTS_BLOCK = '<script type="text/plain" id="archify-fonts"></script>';

/** The script that gives a page's data block the font stylesheet's text. */
const fontsScript = (css) =>
  "// The font stylesheet as text, for the viewer's Export (externalize.mjs).\n" +
  `document.getElementById('archify-fonts').textContent = ${JSON.stringify(css)};\n`;

/**
 * Gives a page whose styles are moved out the `archify-fonts` element the
 * viewer's Export reads. `read` and `write` take a file name in the page's folder.
 */
export function keepFonts(html, read, write) {
  if (/\sid="archify-fonts"/.test(html)) return html;
  const fonts = [...html.matchAll(VIEWER_LINK)]
    .map(([link]) => ({ link, css: read(/viewer-[0-9a-f]{10}\.css/.exec(link)[0]) }))
    .find(({ css }) => css.includes('@font-face'));
  if (!fonts) throw new Error('no viewer stylesheet has the fonts that Export needs');
  const body = fontsScript(fonts.css);
  const file = `viewer-${hash(body)}.js`;
  write(file, body);
  return html.replace(
    fonts.link,
    (link) => `${link}\n  ${FONTS_BLOCK}\n  <script src="./${file}" defer></script>`,
  );
}

/** Externalizes every page in `dir` and deletes viewer files no page uses. */
function externalize(dir) {
  const used = new Set();
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.html'))) {
    const path = join(dir, name);
    let html = readFileSync(path, 'utf8');
    let moved = 0;
    html = html.replace(SCRIPT, (whole, attrs = '', body) => {
      if (/\btype=/.test(attrs) || /\bsrc=/.test(attrs) || body.trim() === '') return whole;
      const file = `viewer-${hash(body)}.js`;
      writeFileSync(join(dir, file), body);
      moved++;
      return `<script src="./${file}"></script>`;
    });
    html = html.replace(STYLE, (_whole, _attrs, body) => {
      const file = `viewer-${hash(body)}.css`;
      writeFileSync(join(dir, file), body);
      moved++;
      return `<link rel="stylesheet" href="./${file}">`;
    });
    html = fillAttributes(hoistSvgLinks(html));
    html = keepFonts(
      html,
      (file) => readFileSync(join(dir, file), 'utf8'),
      (file, body) => writeFileSync(join(dir, file), body),
    );
    for (const m of html.matchAll(/(?:src|href)="\.\/(viewer-[0-9a-f]{10}\.(?:js|css))"/g))
      used.add(m[1]);
    writeFileSync(path, html);
    console.log(`${name}: ${moved} block(s) moved`);
  }

  // Drop viewer files no page references any more (after a re-render).
  for (const f of readdirSync(dir).filter((f) => /^viewer-[0-9a-f]{10}\.(js|css)$/.test(f))) {
    if (!used.has(f)) {
      unlinkSync(join(dir, f));
      console.log(`${f}: unused, deleted`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  externalize(dirname(fileURLToPath(import.meta.url)));
}
