'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Only these assets enter the WebView. Keep test photos, reports and build tools out of the bundle.
const files = [
  'index.html',
  'css/style.css',
  'assets/paint-lab-icon.png',
  'assets/recolor-study-notices.txt',
  'js/desktop-files.js',
  'js/vision.js',
  'js/color-range-recolor.js',
  'js/recolor-correction.js',
  'js/recolor-edge-brush.js',
  'js/paint-light-anchor.js',
  'js/recolor-subtract.js',
  'js/recolor-range-job.js',
  'js/recolor-worker.js',
  'js/segment-worker.js',
  'js/paint-assists.js',
  'js/variant-detail.js',
  'js/paint-library.js',
  'js/paint-match.js',
  'js/paint-reference-sheet.js',
  'js/photo-hd-export.js',
  'js/project-persistence.js',
  'js/draft-worker.js',
  'js/palette-variants.js',
  'js/app.js',
  'js/paint-room-color.js',
  'js/paint-room-project.js',
];
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'desktop-dist');
// A frozen build tree already contains its selected kernel under js/.
// The working tree ships the separately verified daily desktop lighting rules.
const dailyKernel = path.join(root, 'js/desktop/color-range-recolor.js');
fs.mkdirSync(dist, { recursive: true });
for (const entry of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
  const relative = path.relative(dist, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
  if (entry.isDirectory() ? files.some(file => file.startsWith(relative + '/')) : entry.isFile() && files.includes(relative)) continue;
  throw new Error('Unexpected entry in desktop-dist: ' + relative);
}
for (const file of files) {
  const destination = path.join(dist, file);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const source = file === 'js/color-range-recolor.js' && fs.existsSync(dailyKernel) ? dailyKernel : path.join(root, file);
  fs.copyFileSync(source, destination);
}
console.log('Prepared ' + files.length + ' editor assets in desktop-dist');
