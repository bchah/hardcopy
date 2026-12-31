// Bundles everything, including the WebAssembly QR reader, into one file: hardcopy.html
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const common = { bundle: true, minify: true, write: false, format: 'iife', target: 'es2022', loader: { '.wasm': 'binary' }, legalComments: 'none', logLevel: 'error', external: ['module', 'node:*'] };
const bundle = async (f) => (await build({ ...common, entryPoints: [f] })).outputFiles[0].text;
const workers = { 'worker:scan': await bundle('src/worker.js'), 'worker:pages': await bundle('src/pages.js'), 'worker:jobs': await bundle('src/jobs.js') };
const app = (await build({ ...common, entryPoints: ['src/app.js'], plugins: [{ name: 'worker-source', setup(b) {
  b.onResolve({ filter: /^worker:/ }, ({ path }) => ({ path, namespace: 'w' }));
  b.onLoad({ filter: /.*/, namespace: 'w' }, ({ path }) => ({ contents: workers[path], loader: 'text' }));
} }] })).outputFiles[0].text;
const logo = readFileSync('src/logo.svg', 'utf8').trim();
const html = readFileSync('src/template.html', 'utf8')
  .replace('/*ICON*/', () => `data:image/svg+xml,${encodeURIComponent(logo)}`)
  .replace('<!--LOGO-->', () => logo.replace('<svg ', '<svg class="logo" aria-hidden="true" '))
  .replace('/*CSS*/', () => readFileSync('src/style.css', 'utf8'))
  .replace('<script>/*JS*/', () => `<!-- Hardcopy. License: GNU AGPL v3. Source: https://github.com/bchah/hardcopy -->\n<!-- Includes qrcode-generator (MIT, Kazuhiko Arase), fflate (MIT, Arjun Barrett), noble-hashes and noble-ciphers (MIT, Paul Miller), zxing-wasm (MIT, Ze-Zheng Wu) and zxing-cpp (Apache-2.0) -->\n<script>${app.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')}`);
writeFileSync('hardcopy.html', html);

// site/: the same app plus install and offline files, to upload to any https host
const page = html
  .replace("worker-src blob:", "worker-src blob: 'self'; manifest-src 'self'")
  .replace("img-src blob: data:", "img-src 'self' blob: data:")
  .replace('<!--SITE-->', '<link rel="manifest" href="manifest.webmanifest">\n<link rel="apple-touch-icon" href="icon-180.png">\n<meta name="theme-color" media="(prefers-color-scheme: light)" content="#d3ddec">\n<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#161f2e">');
mkdirSync('site', { recursive: true });
const hash = createHash('sha256').update(page);
writeFileSync('site/index.html', page);
for (const f of ['licenses.txt', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png']) { hash.update(readFileSync(`src/site/${f}`)); copyFileSync(`src/site/${f}`, `site/${f}`); }
writeFileSync('site/sw.js', readFileSync('src/site/sw.js', 'utf8').replace('__VERSION__', hash.digest('hex').slice(0, 12)));
// Experimental page format test, at test/ on the site and as a file for a computer
const lab = { ...workers, 'worker:page': await bundle('lab/worker.js') };
const labApp = (await build({ ...common, entryPoints: ['lab/app.js'], plugins: [{ name: 'worker-source', setup(b) {
  b.onResolve({ filter: /^worker:/ }, ({ path }) => ({ path, namespace: 'w' }));
  b.onLoad({ filter: /.*/, namespace: 'w' }, ({ path }) => ({ contents: lab[path], loader: 'text' }));
} }] })).outputFiles[0].text;
const labPage = readFileSync('lab/template.html', 'utf8').replace('/*JS*/', () => labApp.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--'));
mkdirSync('site/test', { recursive: true });
writeFileSync('site/test/index.html', labPage); writeFileSync('format-test.html', labPage);
console.log(`hardcopy.html ${(html.length / 1e6).toFixed(2)} MB, and site/`);
