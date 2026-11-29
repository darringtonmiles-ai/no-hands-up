// Runs after `npm install`.
// 1. Copies the self-hosted fonts out of node_modules, so the repository contains no binary files.
// 2. Makes sure the web pages are in public/. If they were uploaded to the top level of the
//    repository by mistake, they are copied into public/ here, so the app still works.
const fs = require('fs');
const path = require('path');
const nm = path.join(__dirname, 'node_modules');
const pub = path.join(__dirname, 'public');

const fonts = [
  ['@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2', 'public/fonts'],
  ['@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2', 'public/fonts'],
  ['@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2', 'public/fonts'],
  ['@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff', 'pdf-fonts'],
  ['@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff', 'pdf-fonts'],
];
for (const [src, dir] of fonts) {
  try {
    const to = path.join(__dirname, dir);
    fs.mkdirSync(to, { recursive: true });
    fs.copyFileSync(path.join(nm, src), path.join(to, path.basename(src)));
  } catch (e) {
    console.warn('Font not copied (the app still works with system fonts):', src, e.message);
  }
}
console.log('Fonts ready');

const pages = ['index.html', 'teacher.html', 'board.html', 'style.css', 'pupil.css', 'teacher.css', 'board.css',
  'pupil.js', 'teacher.js', 'board.js', 'draw.js'];
fs.mkdirSync(pub, { recursive: true });
let moved = 0;
for (const f of pages) {
  const top = path.join(__dirname, f);
  const inPublic = path.join(pub, f);
  if (!fs.existsSync(inPublic) && fs.existsSync(top)) { fs.copyFileSync(top, inPublic); moved++; }
}
const missing = pages.filter((f) => !fs.existsSync(path.join(pub, f)));
if (moved) console.log(`Copied ${moved} web page files into public/`);
if (missing.length) console.warn('Missing web page files (upload the public folder):', missing.join(', '));
else console.log('Web pages ready');
