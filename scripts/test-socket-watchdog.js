#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  🧪 Test : surveillance de la liaison Slack (src/socketWatchdog.js)
//  Usage : node scripts/test-socket-watchdog.js
// ═══════════════════════════════════════════════════════════
const path = require('path');
const { createWatchdog, MAX_DOWN } = require(path.join(__dirname, '..', 'src', 'socketWatchdog.js'));

let failures = 0;
const check = (label, ok) => { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures += 1; };
const quiet = { info() {}, warn() {}, error() {} };

function run(states) {
  let restarts = 0;
  let i = 0;
  const dog = createWatchdog({
    isUp: () => { const s = states[i]; i += 1; if (s === 'boom') throw new Error('x'); return s; },
    restart: () => { restarts += 1; },
    logger: quiet,
  });
  states.forEach(() => dog.check());
  return restarts;
}
const down = (n) => Array(n).fill(false);

check('liaison présente : aucun redémarrage', run([true, true, true, true, true, true]) === 0);
check(`coupure de ${MAX_DOWN - 1} minutes : pas encore de redémarrage`, run(down(MAX_DOWN - 1)) === 0);
check(`coupure de ${MAX_DOWN} minutes : un redémarrage`, run(down(MAX_DOWN)) === 1);
check('coupure qui dure : toujours un seul redémarrage', run(down(MAX_DOWN * 3)) === 1);
check('liaison revenue entre deux : le compteur repart de zéro', run([...down(4), true, ...down(4)]) === 0);
check('état illisible (erreur) compté comme coupure', run(Array(MAX_DOWN).fill('boom')) === 1);

console.log(failures ? `\n❌ ${failures} échec(s)` : '\n✅ Tout est bon');
process.exit(failures ? 1 : 0);
