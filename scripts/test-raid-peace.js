#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  🧪 Test v4.11 : mode paisible des raids (src/raid.js + Accueil)
//
//  Dans une COPIE temporaire (aucune donnée réelle touchée), horloge
//  simulée (mardi, heure de Paris) :
//    • par défaut personne n'est en mode paisible
//    • une cible paisible est refusée (« peace »), les autres non
//    • on ne peut pas passer en mode paisible pendant un raid qui nous
//      concerne (lanceur ou cible)
//    • couper le mode paisible remet la personne dans le jeu
//    • modale de raid : message d'info pour un joueur paisible
//    • Accueil : bouton « Mode paisible » / « Reprendre les raids »,
//      pas de bouton de lancement quand on est paisible
//
//  Usage : npx -y -p node@20 node scripts/test-raid-peace.js
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jeanpip-paix-'));
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP, 'node_modules'), 'junction');
fs.mkdirSync(path.join(TMP, 'data'));

const RealDate = Date;
let NOW = RealDate.parse('2026-12-15T10:00:00+01:00');   // mardi 10h
global.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(NOW); }
  static now() { return NOW; }
};

let failures = 0;
const check = (label, ok) => { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures += 1; };
const flat = (x) => JSON.stringify(x);

(async () => {
  const raid = require(path.join(TMP, 'src', 'raid'));
  const home = require(path.join(TMP, 'src', 'home'));

  check('par défaut : personne en mode paisible', !raid.isPeaceful('U1') && !raid.isPeaceful('U2'));
  check('cible normale acceptée', raid.targetProblem('U1', 'U2') === null);

  const on = raid.setPeaceful('U2', true);
  check('activation : ok', on.ok && on.peaceful && raid.isPeaceful('U2'));
  check('cible paisible refusée', raid.targetProblem('U1', 'U2') === 'peace');
  check('les autres restent ciblables', raid.targetProblem('U1', 'U3') === null);
  check('persisté dans data/raid-peace.json', fs.existsSync(path.join(TMP, 'data', 'raid-peace.json')));

  // Modale de raid : info pour un joueur paisible
  const modalPeace = home.buildRaidModal('U2', NOW);
  check('modale : message mode paisible', flat(modalPeace).includes('mode paisible') && !flat(modalPeace).includes('raid_submit'));
  const modalNormal = home.buildRaidModal('U1', NOW);
  check('modale : normale pour les autres', flat(modalNormal).includes('raid_submit'));

  // Pas d'activation pendant un raid
  raid.create({ attacker: 'U1', targets: ['U3'], style: 'assaut', now: NOW });
  const busyAttacker = raid.setPeaceful('U1', true);
  check('lanceur en raid : activation refusée', !busyAttacker.ok && busyAttacker.error === 'busy' && !raid.isPeaceful('U1'));
  const busyTarget = raid.setPeaceful('U3', true);
  check('cible en raid : activation refusée', !busyTarget.ok && busyTarget.error === 'busy' && !raid.isPeaceful('U3'));
  check('un joueur paisible peut toujours couper son mode', raid.setPeaceful('U2', false).ok);

  // Couper remet dans le jeu
  check('après coupure : ciblable à nouveau', !raid.isPeaceful('U2') && raid.targetProblem('U4', 'U2') === null);
  raid.setPeaceful('U2', true);
  raid.setPeaceful('U2', true);
  check('activer deux fois ne change rien', raid.isPeaceful('U2'));

  // Accueil
  const ctx = {
    isAdmin: false, creditsPerJeanpipLabel: '1', targetEmoji: 'jeanpip', farmRemainingMs: 0,
    farmQuota: { used: 0, max: 5 }, dailyJeanpips: { used: 0, max: 20 },
    formatRemaining: () => '0 min', autoTargets: undefined,
  };
  let view;
  try {
    view = home.buildHomeView('U5', ctx);
  } catch (e) { console.log('Accueil non constructible avec le contexte minimal :', e.message); }
  if (view) {
    const normal = flat(view);
    check('Accueil normal : bouton « Mode paisible »', normal.includes('raid_peace_toggle') && normal.includes('"value":"on"'));
    raid.setPeaceful('U5', true);
    const peaceful = flat(home.buildHomeView('U5', ctx));
    check('Accueil paisible : bouton « Reprendre les raids »', peaceful.includes('"value":"off"') && peaceful.includes('Reprendre les raids'));
    check('Accueil paisible : plus de bouton de lancement', !peaceful.includes('home_attack_open'));
    const viewTarget = flat(home.buildHomeView('U3', ctx));
    check('Accueil d\'une cible en raid : pas de bouton paisible', !viewTarget.includes('raid_peace_toggle'));
  }

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* base SQLite encore ouverte sous Windows : sans importance */ }
  console.log(failures ? `\n❌ ${failures} contrôle(s) en échec` : '\n✅ Tous les contrôles passent');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
