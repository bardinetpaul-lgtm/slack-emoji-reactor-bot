#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  🧪 Test v4.12 : demande d'avis hebdomadaire (src/weeklyFeedback.js)
//
//  Dans une COPIE temporaire, avec une horloge simulée (heure de Paris) :
//    • seulement le mercredi, entre 14h00 et 15h30
//    • jamais le week-end ni en congés
//    • 1 DM par joueur et par semaine (pas de doublon dans la fenêtre)
//    • pas de demande à qui a donné un avis depuis moins de 6 jours
//    • le message porte le bouton « Donner mon avis » (action avis_open)
//
//  Usage : npx -y -p node@20 node scripts/test-weekly-feedback.js
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jeanpip-wfeedback-'));
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP, 'node_modules'), 'junction');
fs.mkdirSync(path.join(TMP, 'data'));

const RealDate = Date;
let NOW = RealDate.parse('2026-12-23T13:00:00Z');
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
  const wf = req('weeklyFeedback.js');
  const feedback = req('feedback.js');
  const leave = req('leave.js');

  const users = ['UA', 'UB', 'UCONGES', 'UAVIS'];
  leave.declareLeave('UCONGES', '2026-12-20', '2026-12-31', RealDate.parse('2026-12-18T10:00:00+01:00'));
  at('2026-12-21', '09:00');
  feedback.add('UAVIS', { rating: 4, likes: 'Les cartes sont drôles', improve: '', anonymous: true }, NOW);   // avis lundi 21/12

  const sent = [];
  const ctx = { sendDM: async (c, u, m) => { sent.push({ u, m }); }, recipients: () => users, skip: (u) => Boolean(leave.activeLeave(u)) };
  const { runTick } = wf.register(ctx);
  const to = () => sent.map((s) => s.u);

  at('2026-12-23', '13:59');   // mercredi, trop tôt
  await runTick({}, logger, NOW);
  check('mercredi 13h59 : rien', sent.length === 0);

  at('2026-12-23', '14:00');
  await runTick({}, logger, NOW);
  check('mercredi 14h00 : envoyé à UA et UB', to().join() === 'UA,UB');
  check('pas d\'envoi aux congés ni à qui a donné un avis il y a 2 jours', !to().includes('UCONGES') && !to().includes('UAVIS'));

  at('2026-12-23', '14:30');
  await runTick({}, logger, NOW);
  check('2e passage dans la fenêtre : aucun doublon', sent.length === 2);

  const m = sent[0].m;
  const btn = m.blocks.find((b) => b.type === 'actions').elements[0];
  check('le message porte le bouton « Donner mon avis » (avis_open)', btn.action_id === 'avis_open');

  at('2026-12-30', '14:00');   // mercredi suivant (7 jours plus tard)
  await runTick({}, logger, NOW);
  check('mercredi suivant : de nouveau envoyé (UA, UB, et UAVIS dont l\'avis a plus de 6 jours)', sent.length === 2 + 3 && to().slice(2).sort().join() === 'UA,UAVIS,UB');

  const n = sent.length;
  at('2027-01-06', '14:00');   // mercredi
  at('2026-12-26', '14:00');   // samedi
  await runTick({}, logger, NOW);
  check('samedi 14h00 : rien', sent.length === n);
  at('2026-12-24', '14:00');   // jeudi
  await runTick({}, logger, NOW);
  check('jeudi 14h00 : rien', sent.length === n);

  at('2026-12-23', '15:30');
  check('15h30 : fenêtre fermée', wf.inWindow(NOW) === false);
  at('2026-12-23', '15:29');
  check('15h29 : fenêtre ouverte (mercredi ouvré)', wf.inWindow(NOW) === true);

  console.log(failures ? `\n❌ ${failures} échec(s)` : '\n✅ Tout est bon');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
