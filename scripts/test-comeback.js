#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  🧪 Test v4.7 : retour des absents (src/comeback.js)
//
//  Dans une COPIE temporaire, avec une horloge simulée (heure de Paris) :
//    • seuls les inscrits déjà vus et endormis depuis 7 jours sont relancés
//      (pas les actifs, pas ceux qui n'ont jamais joué, pas les congés)
//    • jamais avant 10h, après 11h30, ni le week-end
//    • 3 relances par jour au plus ; pas de 2e relance avant 21 jours
//    • +30 JP$ une seule fois quand le joueur rejoue, avec un DM
//    • relance non suivie : expirée après 14 jours, puis nouvelle relance possible
//
//  Usage : npx -y -p node@20 node scripts/test-comeback.js
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jeanpip-comeback-'));
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP, 'node_modules'), 'junction');
fs.mkdirSync(path.join(TMP, 'data'));

// ⏰ Horloge simulée (heure de Paris = UTC+1 en décembre)
const RealDate = Date;
let NOW = RealDate.parse('2026-12-16T09:30:00Z');   // mercredi 16/12, 10h30
global.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(NOW); }
  static now() { return NOW; }
};
const at = (day, hhmm) => { NOW = RealDate.parse(`${day}T${hhmm}:00+01:00`); return NOW; };

let failures = 0;
const check = (label, ok) => { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures += 1; };
const logger = { info() {}, warn() {}, error() {}, debug() {} };

(async () => {
  const req = (m) => require(path.join(TMP, 'src', m));
  const comeback = req('comeback.js');
  const events = req('events.js');
  const credits = req('credits.js');
  const leave = req('leave.js');
  const broadcast = req('broadcast.js');

  const ago = (days) => new RealDate(NOW - days * 86400e3).toISOString();
  const act = (u, days, type = 'reaction') => events.record(type, u, {}, { at: ago(days), dedup: `t:${u}:${type}:${days}:${NOW}` });
  const users = ['UACTIF', 'UJAMAIS', 'UA', 'UD', 'UE', 'UCONGES', 'UG', 'UH'];
  for (const u of users) broadcast.subscribe(u);
  act('UACTIF', 2); act('UA', 10); act('UD', 30); act('UE', 8, 'booster_opened'); act('UCONGES', 9); act('UG', 12); act('UH', 15);
  act('UACTIF', 40, 'booster_granted');                    // type système : ne compte pas comme une action de jeu
  leave.declareLeave('UCONGES', '2026-12-14', '2026-12-31', NOW);

  const sent = [];
  const ctx = { sendDM: async (c, u, m) => { sent.push({ u, m }); }, recipients: () => users, skip: (u) => Boolean(leave.activeLeave(u)) };
  const { runTick } = comeback.register(ctx);
  const to = () => sent.map((s) => s.u);

  at('2026-12-16', '09:30');   // 9h30 Paris
  await runTick({}, logger, NOW);
  check('avant 10h : aucune relance', sent.length === 0);

  at('2026-12-19', '10:30');   // samedi
  await runTick({}, logger, NOW);
  check('samedi : aucune relance', sent.length === 0);

  at('2026-12-16', '11:40');
  await runTick({}, logger, NOW);
  check('après 11h30 : aucune relance', sent.length === 0);

  at('2026-12-16', '10:30');
  await runTick({}, logger, NOW);
  check('mercredi 10h30 : 3 relances, les endormis les plus récents d\'abord (UE 8 j, UA 10 j, UG 12 j)', to().join(',') === 'UE,UA,UG');
  check('pas de relance pour l\'actif, le jamais-vu, le joueur en congés', !['UACTIF', 'UJAMAIS', 'UCONGES'].some((u) => to().includes(u)));
  check('le message annonce les jours d\'absence et +30 JP$', JSON.stringify(sent[0].m).includes('8 jours') && JSON.stringify(sent[0].m).includes('+30 JP$'));
  await runTick({}, logger, NOW);
  check('2e passage le même jour : toujours 3 relances au total', sent.length === 3);

  at('2026-12-17', '10:30');
  await runTick({}, logger, NOW);
  check('jeudi : les 2 restants (UH, UD), pas de 2e relance avant 21 jours', to().slice(3).join(',') === 'UH,UD' && sent.length === 5);

  // UE rejoue : bonus de bienvenue, une seule fois
  const before = credits.getBalance('UE');
  events.record('reaction', 'UE', {}, { at: new RealDate(NOW).toISOString(), dedup: 'ue-back' });
  await runTick({}, logger, NOW);
  check('UE rejoue : +30 JP$ et DM de bienvenue', credits.getBalance('UE') === before + 30 && JSON.stringify(sent[sent.length - 1].m).includes('Content de te revoir'));
  const n = sent.length;
  await runTick({}, logger, NOW);
  check('rien de plus au tic suivant : payé une seule fois', credits.getBalance('UE') === before + 30 && sent.length === n);

  // UA ne revient pas : relance expirée après 14 jours, nouvelle relance possible après 21 jours
  at('2027-01-04', '10:30');   // lundi, 19 jours après le 16/12
  await runTick({}, logger, NOW);
  const state = JSON.parse(fs.readFileSync(comeback.COMEBACK_PATH, 'utf8')).users;
  check('relance non suivie : expirée après 14 jours', Boolean(state.UA.expiredAt) && !state.UA.claimedAt);
  at('2027-01-07', '10:30');   // jeudi, 22 jours après
  const m = sent.length;
  await runTick({}, logger, NOW);
  check('après 21 jours : UA peut être relancé de nouveau', sent.slice(m).some((s) => s.u === 'UA') && sent.length - m <= 3);

  console.log(failures ? `\n❌ ${failures} échec(s)` : '\n✅ Tout est bon');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.log(e); process.exit(1); });
