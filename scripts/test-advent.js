#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  🧪 Test v4.10 : calendrier de Noël (src/advent.js)
//
//  Dans une COPIE temporaire, horloge simulée (heure de Paris) :
//    • rien avant le 16/12 ni après le 24/12
//    • inscrits seulement, une case par jour, rien pendant le week-end
//    • +15 JP$ à la 5e case, jamais deux fois ; total maximum 71 JP$
//    • annonce unique, jamais un jour de loterie, pas deux messages le même jour
//    • Slack (faux client) : bouton dans l'Accueil, fenêtre de résultat
//
//  Usage : npx -y -p node@20 node scripts/test-advent.js
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jeanpip-avent-'));
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP, 'node_modules'), 'junction');
fs.mkdirSync(path.join(TMP, 'data'));

const RealDate = Date;
let NOW = 0;
global.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(NOW); }
  static now() { return NOW; }
};
const at = (day, hhmm) => { NOW = RealDate.parse(`${day}T${hhmm}:00+01:00`); return NOW; };

let failures = 0;
const check = (label, ok) => { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures += 1; };
const flat = (x) => JSON.stringify(x);

(async () => {
  at('2026-12-15', '10:00');
  const broadcast = require(path.join(TMP, 'src', 'broadcast'));
  const credits = require(path.join(TMP, 'src', 'credits'));
  const advent = require(path.join(TMP, 'src', 'advent'));
  for (const u of ['U1', 'U2', 'U3']) broadcast.subscribe(u);

  check('avant le 16 : rien dans l’Accueil', advent.buildHomeBlocks('U1').length === 0);
  check('avant le 16 : case fermée', advent.open('U1').error === 'closed');

  at('2026-12-16', '16:30');
  check('16/12 : bouton dans l’Accueil', flat(advent.buildHomeBlocks('U1')).includes('advent_open'));
  check('non inscrit : pas de bouton', !flat(advent.buildHomeBlocks('U9')).includes('advent_open'));
  check('non inscrit : refusé', advent.open('U9').error === 'subscribe');
  const first = advent.open('U1');
  check('16/12 : +3 JP$', first.ok && first.amount === 3 && credits.getBalance('U1') === 3);
  check('une seule case par jour', advent.open('U1').error === 'already' && credits.getBalance('U1') === 3);
  check('case ouverte : plus de bouton', !flat(advent.buildHomeBlocks('U1')).includes('advent_open'));
  check('maximum le 16 : 71 JP$', advent.remainingMax() === 71);

  at('2026-12-19', '11:00');
  check('samedi : rien à ouvrir', advent.open('U1').error === 'closed');

  let bonus = 0;
  for (const d of ['17', '18', '21', '22', '23', '24']) {
    at(`2026-12-${d}`, '09:00');
    const res = advent.open('U1');
    bonus += res.bonus || 0;
    if (d === '22') check('5e case (le 22) : bonus +15', res.ok && res.bonus === 15);
  }
  check('total sur la saison : 71 JP$', credits.getBalance('U1') === 71);
  check('bonus versé une seule fois', bonus === 15);

  at('2026-12-22', '09:00');
  check('arrivé tard : bonus hors de portée, pas affiché', !flat(advent.buildHomeBlocks('U2')).includes('bonus'));

  at('2026-12-25', '10:00');
  check('après le 24 : plus rien', advent.buildHomeBlocks('U1').length === 0 && advent.open('U2').error === 'closed');

  // Annonce unique
  const sent = [];
  const handlers = {};
  const app = { action: (id, fn) => { handlers[id] = fn; } };
  const modals = [];
  const hooks = advent.register(app, {
    sendDM: async (c, u, m) => sent.push([u, m]),
    recipients: () => ['U1', 'U2', 'U3'],
    skip: (u) => u === 'U3',
    openModal: async (c, b, view) => modals.push(view),
    refreshHome: async () => {},
  });
  const quiet = { info() {}, error() {} };

  await hooks.runTick({}, quiet, at('2026-12-17', '14:00'));
  check('jour de loterie : pas d’annonce', sent.length === 0);
  await hooks.runTick({}, quiet, at('2026-12-19', '14:00'));
  check('samedi : pas d’annonce', sent.length === 0);
  await hooks.runTick({}, quiet, at('2026-12-18', '10:00'));
  check('avant 11h30 : pas d’annonce', sent.length === 0);
  fs.writeFileSync(path.join(TMP, 'data', 'comeback.json'), JSON.stringify({ users: { U2: { sentAt: at('2026-12-18', '10:15') } } }));
  await hooks.runTick({}, quiet, at('2026-12-18', '14:00'));
  check('annonce : pas aux relancés du jour ni aux congés', sent.length === 1 && sent[0][0] === 'U1');
  await hooks.runTick({}, quiet, at('2026-12-18', '14:05'));
  await hooks.runTick({}, quiet, at('2026-12-21', '14:00'));
  check('annonce envoyée une seule fois', sent.length === 1);

  // Bouton Slack
  at('2026-12-18', '14:10');
  let acked = false;
  await handlers.advent_open({ ack: async () => { acked = true; }, body: { user: { id: 'U2' } }, client: {}, logger: quiet });
  check('clic : case ouverte et fenêtre de résultat', acked && modals.length === 1 && flat(modals[0]).includes('+5 JP$'));

  // L'Accueil complet se construit avec le bloc
  const home = require(path.join(TMP, 'src', 'home'));
  const view = home.buildHomeView('U3', {
    isAdmin: false, creditsPerJeanpipLabel: '1', targetEmoji: 'jeanpip', farmRemainingMs: 0,
    farmQuota: { used: 0, max: 10, nextFreeMs: 0 }, formatRemaining: () => '1 min',
  });
  check('Accueil complet : calendrier présent, moins de 100 blocs', flat(view).includes('advent_open') && view.blocks.length <= 100);

  console.log(failures ? `\n❌ ${failures} échec(s)` : '\n✅ Tout est bon');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
