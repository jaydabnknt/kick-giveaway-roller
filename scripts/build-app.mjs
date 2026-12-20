// Puts the pages in src/ into worker.js, so the whole bot stays one file:
//   src/app.html -> APP_HTML (the Mini App), src/connect.html -> CONNECT_HTML (the /connect page),
//   src/group-tools.js and src/raffles.js are pasted in as code
// Run after editing either page:  node scripts/build-app.mjs
import fs from 'node:fs';
const root = new URL('..', import.meta.url);
const file = new URL('worker.js', root);
let w = fs.readFileSync(file, 'utf8');
for (const [name, src] of [['APP_HTML', 'src/app.html'], ['CONNECT_HTML', 'src/connect.html'], ['PLAY_HTML', 'src/play.html']]) {
  const html = fs.readFileSync(new URL(src, root), 'utf8');
  const a = w.indexOf(`// ${name}_START`), b = w.indexOf(`// ${name}_END`);
  if (a < 0 || b < 0) throw new Error(`${name} markers not found in worker.js`);
  w = w.slice(0, a) + `// ${name}_START (generated from ${src} by scripts/build-app.mjs)\nconst ${name} = ` + JSON.stringify(html) + ';\n' + w.slice(b);
}
// the group tools and raffle code: pasted in as is
for (const [name, src] of [['GROUP_TOOLS', 'src/group-tools.js'], ['RAFFLES', 'src/raffles.js'], ['ENGINE', 'src/engine.js'], ['CARDS', 'src/cards.js']]) {
  const code = fs.readFileSync(new URL(src, root), 'utf8');
  const a = w.indexOf(`// ${name}_START`), b = w.indexOf(`// ${name}_END`);
  if (a < 0 || b < 0) throw new Error(`${name} markers not found in worker.js`);
  w = w.slice(0, a) + `// ${name}_START (copied from ${src} by scripts/build-app.mjs; edit that file, not this)\n` + code + '\n' + w.slice(b);
}
fs.writeFileSync(file, w);
console.log('worker.js updated');
