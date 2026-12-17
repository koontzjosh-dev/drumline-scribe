// Puts a content hash on every script and stylesheet address in index.html (an import map
// does this for the ES modules), so after a change browsers load the new files instead
// of ones they cached. Run `npm run stamp` before committing; `npm test` checks it was.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);
const hash = (p) => createHash('sha1').update(readFileSync(new URL(p, root))).digest('hex').slice(0, 10);
const modules = readdirSync(new URL('js/', root)).filter((f) => f.endsWith('.js')).sort();

export function stamped() {
  let html = readFileSync(new URL('index.html', root), 'utf8');
  const map = { imports: Object.fromEntries(modules.map((f) => [`./js/${f}`, `./js/${f}?v=${hash('js/' + f)}`])) };
  const block = `<script type="importmap">\n${JSON.stringify(map, null, 1)}\n  </script>`;
  html = html.replace(/<script type="importmap">[\s\S]*?<\/script>/, block);
  html = html.replace(/href="css\/style\.css[^"]*"/, `href="css/style.css?v=${hash('css/style.css')}"`);
  html = html.replace(/src="vendor\/vexflow\.js[^"]*"/, `src="vendor/vexflow.js?v=${hash('vendor/vexflow.js')}"`);
  html = html.replace(/src="js\/app\.js[^"]*"/, `src="js/app.js?v=${hash('js/app.js')}"`);
  return html;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  writeFileSync(new URL('index.html', root), stamped());
  console.log('index.html stamped');
}
