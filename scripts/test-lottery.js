#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  🧪 Test v4.6 : Grande loterie de Noël (src/lottery.js, src/lotterySlack.js)
//
//  Dans une COPIE temporaire, avec une horloge simulée (heure de Paris) :
//    Règles (module seul, saison de test) :
//      • vente seulement les jours de tirage, 11h45-12h30 ; grille = 5 numéros différents 1-30 ;
//        3 grilles max ; 10 JP$ débités ; solde insuffisant refusé ; congés refusés
//      • 5 bons numéros → 500 JP$ tout de suite, loterie finie (plus de tirage)
//      • sinon finale : meilleure grille du mois (chacune vs SON tirage), 1 seul gagnant
//      • finale sans aucune grille → pas de gagnant ; jeudi de fermeture sauté
//      • tirage rejoué : rien n'est payé deux fois
//    Slack (vrai app.js, faux Slack) :
//      • Accueil : bloc « Grande loterie de Noël » avant/pendant la vente
//      • 11h45 : DM d'ouverture aux inscrits (pas aux joueurs en congés), une seule fois
//      • fenêtre de grille : 4 numéros refusés, « au hasard » accepté
//      • 12h30 : DM du résultat aux joueurs ; finale : gagnant payé, annonce à tous
//
//  Usage : npx -y -p node@20 node scripts/test-lottery.js
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jeanpip-lottery-'));
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP, 'node_modules'), 'junction');
fs.cpSync(path.join(ROOT, 'public'), path.join(TMP, 'public'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'data'));
fs.copyFileSync(path.join(ROOT, 'data', 'media-bank.json'), path.join(TMP, 'data', 'media-bank.json'));

// ⏰ Horloge simulée (heure de Paris = UTC+1 en décembre)
const RealDate = Date;
let NOW = RealDate.parse('2026-12-08T09:00:00Z');   // mardi 8/12, 10h
global.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(NOW); }
  static now() { return NOW; }
};
const at = (day, hhmm) => { NOW = RealDate.parse(`${day}T${hhmm}:00+01:00`); return NOW; };

process.env.WEB_PUBLIC_URL = '';
process.env.WEB_PORT = '3199';
process.env.TARGET_EMOJI = 'jeanpip';
process.env.SLACK_BOT_TOKEN = 'xoxb-fake';
process.env.SLACK_SIGNING_SECRET = 'fake';
process.env.SLACK_APP_TOKEN = 'xapp-fake';
process.env.JEANPIP_ADMINS = 'U_ADMIN';
process.env.ANNOUNCE_DELAY_MS = '0';
process.env.ANTHROPIC_API_KEY = '';

const posted = [];
const opened = [];
const fakeClient = {
  conversations: { open: async ({ users }) => ({ channel: { id: `D_${users}` } }), history: async () => ({ messages: [] }) },
  chat: {
    postMessage: async (m) => { posted.push(m); return { ok: true, channel: m.channel, ts: String(1000 + posted.length) }; },
    postEphemeral: async () => ({ ok: true }),
    update: async () => ({ ok: true }),
  },
  users: { info: async ({ user }) => ({ user: { id: user, is_bot: false, real_name: user, name: user, profile: {} } }) },
  auth: { test: async () => ({ user_id: 'B_BOT', user: 'jeanpip' }) },
  views: { publish: async () => ({ ok: true }), open: async (v) => { opened.push(v); return { ok: true }; }, update: async () => ({ ok: true }) },
  files: { info: async () => { throw new Error('fake'); } },
  reactions: { add: async () => ({ ok: true }) },
};
const handlers = { action: [], view: [] };
class FakeApp {
  constructor() { this.client = fakeClient; }
  action(id, fn) { handlers.action.push({ id, fn }); }
  view(id, fn) { handlers.view.push({ id, fn }); }
  event() {} message() {} command() {} error() {} shortcut() {} options() {}
  async start() {}
}
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '@slack/bolt') return { App: FakeApp, LogLevel: { INFO: 'info', DEBUG: 'debug' } };
  if (req === 'dotenv') return { config() {} };
  return origLoad.call(this, req, ...rest);
};

let failures = 0;
const check = (label, ok) => { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures += 1; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const find = (kind, id) => handlers[kind].find((x) => x.id === id).fn;
const flat = (x) => JSON.stringify(x);
const dmsTo = (u) => posted.filter((m) => m.channel === `D_${u}`);

(async () => {
  const origLog = console.log;
  console.log = () => {};
  require(path.join(TMP, 'src', 'app.js'));
  await wait(300);
  console.log = origLog;
  const req = (m) => require(path.join(TMP, 'src', m));
  const lottery = req('lottery.js');
  const credits = req('credits.js');
  const leave = req('leave.js');
  const closure = req('closure.js');
  const broadcast = req('broadcast.js');
  const lotterySlack = req('lotterySlack.js');
  const app = req('app.js');

  // ═══ Règles, sur une saison de test (jeudis 14/01 et 21/01/2027) ═══
  const T = { key: 'test-1', name: 'Test', emoji: '🎄', dates: ['2027-01-14', '2027-01-21'] };
  const first = () => 0;   // rand → toujours le 1er restant : tirage 1 2 3 4 5
  for (const u of ['UA', 'UB', 'UC', 'UPAUVRE']) credits.addCredit(u, u === 'UPAUVRE' ? 5 : 100, { source: 'test' });

  at('2027-01-14', '11:30');
  check('avant 11h45 : vente fermée', lottery.buy('UA', [1, 2, 3, 4, 6], NOW, { season: T }).error === 'closed');
  at('2027-01-14', '11:50');
  check('grille de 4 numéros : refusée', lottery.buy('UA', [1, 2, 3, 4], NOW, { season: T }).error === 'invalid');
  check('numéro 31 : refusé', lottery.buy('UA', [1, 2, 3, 4, 31], NOW, { season: T }).error === 'invalid');
  check('numéro en double : refusé', lottery.buy('UA', [1, 1, 3, 4, 5], NOW, { season: T }).error === 'invalid');
  const b0 = credits.getBalance('UA');
  const t1 = lottery.buy('UA', [30, 1, 2, 3, 6], NOW, { season: T });
  check('grille valide : acceptée, triée, 10 JP$ débités', t1.ok && flat(t1.ticket.numbers) === flat([1, 2, 3, 6, 30]) && credits.getBalance('UA') === b0 - 10);
  lottery.buy('UA', [1, 2, 3, 4, 7], NOW, { season: T });
  lottery.buy('UA', null, NOW, { season: T, rand: () => 5 });
  check('4e grille du jeudi : refusée (3 max)', lottery.buy('UA', [8, 9, 10, 11, 12], NOW, { season: T }).error === 'limit');
  check('solde insuffisant : refusé', lottery.buy('UPAUVRE', [1, 2, 3, 4, 5], NOW, { season: T }).error === 'funds');
  leave.declareLeave('UC', '2027-01-14', '2027-01-15', NOW);
  check('en congés : refusé', lottery.buy('UC', [1, 2, 3, 4, 5], NOW, { season: T }).error === 'pause');
  check('UB joue les 5 numéros 1 2 3 4 5', lottery.buy('UB', [5, 4, 3, 2, 1], NOW, { season: T }).ok);

  at('2027-01-14', '12:31');
  check('après 12h30 : vente fermée', lottery.buy('UA', [8, 9, 10, 11, 12], NOW, { season: T }).error === 'closed');
  const bB = credits.getBalance('UB');
  const r1 = lottery.draw('2027-01-14', NOW, { season: T, rand: first });
  check('tirage 1 2 3 4 5 : UB a les 5 bons → gagne (jackpot)', r1.winner && r1.winner.userId === 'UB' && r1.winner.how === 'jackpot' && flat(r1.numbers) === flat([1, 2, 3, 4, 5]));
  check('UB reçoit 500 JP$', credits.getBalance('UB') === bB + 500);
  check('nombre de bons numéros par grille (UA : 3, 4)', r1.tickets.filter((t) => t.userId === 'UA').map((t) => t.matches).slice(0, 2).join(',') === '3,4');
  check('tirage rejoué : rien payé deux fois', lottery.draw('2027-01-14', NOW, { season: T, rand: first }).already && credits.getBalance('UB') === bB + 500);
  at('2027-01-21', '11:50');
  check('après le jackpot : loterie finie, plus de vente', lottery.status(NOW, T).state === 'over' && lottery.buy('UA', [1, 2, 3, 4, 5], NOW, { season: T }).error === 'closed');

  // Finale sans jackpot : meilleure grille du mois
  const F = { key: 'test-2', name: 'Test', emoji: '🎄', dates: ['2027-02-04', '2027-02-11'] };
  at('2027-02-04', '12:00');
  lottery.buy('UA', [1, 2, 3, 28, 29], NOW, { season: F });   // 3 bons au 1er tirage
  lottery.buy('UB', [1, 2, 26, 27, 28], NOW, { season: F });  // 2 bons
  at('2027-02-04', '12:31');
  const f1 = lottery.draw('2027-02-04', NOW, { season: F, rand: first });
  check('1er jeudi sans 5 bons : pas de gagnant, la loterie continue', !f1.winner && lottery.status(NOW, F).state === 'drawn');
  at('2027-02-11', '12:00');
  lottery.buy('UB', [1, 2, 20, 21, 22], NOW, { season: F });  // 2 bons à la finale
  at('2027-02-11', '12:31');
  const bA = credits.getBalance('UA');
  const f2 = lottery.draw('2027-02-11', NOW, { season: F, rand: first });
  check('finale : la meilleure grille du MOIS gagne (UA, 3 bons, au 1er jeudi)', f2.isFinal && f2.winner && f2.winner.userId === 'UA' && f2.winner.matches === 3 && f2.winner.how === 'final');
  check('finale : UA reçoit 500 JP$', credits.getBalance('UA') === bA + 500);

  // Finale sans aucune grille, et jeudi de fermeture sauté
  const E = { key: 'test-3', name: 'Test', emoji: '🎄', dates: ['2027-03-04', '2027-03-11'] };
  check('fermeture le 11/03 : ce jeudi est sauté, finale le 04/03', closure.addClosure({ start: '2027-03-11', end: '2027-03-12', reason: 'test', by: 'U_ADMIN', now: RealDate.parse('2027-03-01T09:00:00Z') }).ok && lottery.finalDay(E) === '2027-03-04');
  at('2027-03-04', '12:31');
  const e1 = lottery.draw('2027-03-04', NOW, { season: E, rand: first });
  check('finale sans aucune grille : pas de gagnant, loterie finie', e1.isFinal && !e1.winner && lottery.status(NOW, E).state === 'over');

  // ═══ Slack, saison réelle (mardis et jeudis de décembre 2026) ═══
  check('saison réelle : jeudi 17, mardi 22, jeudi 24 décembre, finale le 24', lottery.drawDays().join(',') === '2026-12-17,2026-12-22,2026-12-24' && lottery.finalDay() === '2026-12-24');
  for (const u of ['U1', 'U2', 'UCONGES']) { broadcast.subscribe(u); credits.addCredit(u, 50, { source: 'test' }); }
  at('2026-12-15', '10:00');
  const home = (u) => flat(lotterySlack.buildHomeBlocks(u, NOW));
  check('Accueil (mardi) : loterie annoncée, prochain tirage jeudi 17 décembre', /Grande loterie de Noël/.test(home('U1')) && /jeudi 17 décembre/.test(home('U1')) && !/lottery_buy_open/.test(home('U1')));

  leave.declareLeave('UCONGES', '2026-12-17', '2026-12-18', NOW);
  at('2026-12-17', '11:46');
  const b1 = posted.length;
  await app.lotteryHooks.runTick(fakeClient, logger, NOW);
  check('11h45 : DM d\'ouverture à U1 et U2 avec « Jouer »', dmsTo('U1').some((m) => /vente est ouverte/.test(flat(m)) && /lottery_buy_open/.test(flat(m))) && dmsTo('U2').length === 1);
  check('11h45 : rien pour le joueur en congés', dmsTo('UCONGES').length === 0);
  const b2 = posted.length;
  await app.lotteryHooks.runTick(fakeClient, logger, NOW);
  check('tic suivant : pas de 2e DM d\'ouverture', posted.length === b2 && b2 > b1);
  check('Accueil : bouton « Jouer (10 JP$) » pendant la vente', /lottery_buy_open/.test(home('U1')));

  await find('action', 'lottery_buy_open')({ ack: async () => {}, body: { user: { id: 'U1' }, trigger_id: 'T' }, client: fakeClient, logger });
  check('fenêtre de grille : 30 numéros, 5 max', opened.some((o) => o.view.callback_id === 'lottery_buy_submit' && flat(o.view).includes('"max_selected_items":5')));
  const submit = async (user, nums, random = false) => {
    let r;
    await find('view', 'lottery_buy_submit')({
      ack: async (a) => { r = a; }, body: { user: { id: user } }, client: fakeClient, logger,
      view: { state: { values: { numbers: { value: { selected_options: nums.map((n) => ({ value: String(n) })) } }, random: { value: { selected_options: random ? [{ value: 'random' }] : [] } } } } },
    });
    return r;
  };
  check('fenêtre : 4 numéros → erreur sous le champ', (await submit('U1', [1, 2, 3, 4])).response_action === 'errors');
  check('fenêtre : 5 numéros → grille enregistrée + DM', !(await submit('U1', [7, 8, 9, 10, 11])) && dmsTo('U1').some((m) => /Grille enregistrée/.test(flat(m))));
  check('fenêtre : « au hasard » → grille enregistrée', !(await submit('U2', [], true)) && lottery.ticketsOf('U2', '2026-12-17').length === 1);

  at('2026-12-17', '12:31');
  await app.lotteryHooks.runTick(fakeClient, logger, NOW);
  const res1 = flat(dmsTo('U1').pop());
  check('12h30 : U1 reçoit le tirage et ses bons numéros', /Tirage du jeudi 17 décembre/.test(res1) && /bon/.test(res1));

  // Le mardi 22 : 2e tirage de la semaine, vente ouverte aussi ce jour-là
  at('2026-12-22', '11:50');
  await app.lotteryHooks.runTick(fakeClient, logger, NOW);
  check('mardi 22/12 : la vente est ouverte (2e tirage de la semaine)', lottery.status(NOW).state === 'open' && lottery.buy('U1', [12, 13, 14, 15, 16], NOW).ok);
  at('2026-12-22', '12:31');
  await app.lotteryHooks.runTick(fakeClient, logger, NOW);
  check('mardi 22/12 12h30 : tirage fait, finale pas encore', lottery.status(NOW).nextDay === '2026-12-24' && lottery.status(NOW).state === 'drawn');
  at('2026-12-24', '12:31');
  const before = { U1: credits.getBalance('U1'), U2: credits.getBalance('U2') };
  const b3 = posted.length;
  await app.lotteryHooks.runTick(fakeClient, logger, NOW);
  const st = lottery.status(NOW);
  const w = st.winner;
  check('finale du 24/12 : un gagnant parmi U1 et U2', w && ['U1', 'U2'].includes(w.userId) && w.how !== undefined);
  check('le gagnant reçoit 500 JP$', w && credits.getBalance(w.userId) === before[w.userId] + 500);
  const after = posted.slice(b3).map(flat);
  check('le gagnant reçoit son DM « TU GAGNES »', after.some((m) => m.includes(`D_${w.userId}`) && /TU GAGNES/.test(m)));
  check('annonce du gagnant aux autres inscrits', after.some((m) => m.includes('remporte 500 JP$')));
  check('Accueil après la finale : gagnant affiché', new RegExp(`Gagnée par <@${w.userId}>`).test(home('U1')));

  console.log(failures ? `\n❌ ${failures} échec(s)` : '\n✅ Tout est bon');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.log(e); process.exit(1); });
