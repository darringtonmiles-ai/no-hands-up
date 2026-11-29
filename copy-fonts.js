// Copies the self-hosted fonts out of node_modules after `npm install`,
// so the repository itself contains no binary files.
const fs = require('fs');
const path = require('path');
const nm = path.join(__dirname, 'node_modules');
const jobs = [
  ['@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2', 'public/fonts'],
  ['@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2', 'public/fonts'],
  ['@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2', 'public/fonts'],
  ['@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff', 'pdf-fonts'],
  ['@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff', 'pdf-fonts'],
];
for (const [src, dir] of jobs) {
  const from = path.join(nm, src);
  const to = path.join(__dirname, dir);
  try {
    fs.mkdirSync(to, { recursive: true });
    fs.copyFileSync(from, path.join(to, path.basename(src)));
  } catch (e) {
    console.warn('Font not copied (the app still works with system fonts):', src, e.message);
  }
}
console.log('Fonts ready');
