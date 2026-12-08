#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  🧪 Test v4.5 : pubs, annonce de mise à jour, récompense des auteurs
//  (src/announce.js, src/announceSlack.js, src/settings.js, branchement app.js)
//
//  Charge le vrai src/app.js avec un faux Slack, dans une COPIE temporaire :
//    • Accueil admin : 📣 Envoyer une pub, 📰 Annoncer la mise à jour, 🎨 Récompense
//    • pub : message vide / image non https refusés ; aperçu en DM à l'admin
//      SEULEMENT (personne d'autre ne reçoit rien) avec « Envoyer à N joueurs »
//    • un non-admin ne peut pas envoyer ; Envoyer → chaque inscrit reçoit, sauf
//      celui en congés ; un échec est compté ; double clic : rien n'est renvoyé
//    • Annuler → rien n'est envoyé
//    • annonce de mise à jour : contenu de la note de version + bouton Nouveautés ;
//      seconde annonce : avertissement « déjà annoncée »
//    • récompense des auteurs : valeurs invalides refusées, nouvelle valeur payée
//
//  Usage : npx -y -p node@20 node scripts/test-announce.js
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jeanpip-announce-'));
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP, 'node_modules'), 'junction');
fs.cpSync(path.join(ROOT, 'public'), path.join(TMP, 'public'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'data'));
fs.copyFileSync(path.join(ROOT, 'data', 'media-bank.json'), path.join(TMP, 'data', 'media-bank.json'));

process.env.WEB_PUBLIC_URL = '';
process.env.WEB_PORT = '3198';
process.env.TARGET_EMOJI = 'jeanpip';
process.env.SLACK_BOT_TOKEN = 'xoxb-fake';
process.env.SLACK_SIGNING_SECRET = 'fake';
process.env.SLACK_APP_TOKEN = 'xapp-fake';
process.env.JEANPIP_ADMINS = 'U_ADMIN';
process.env.CARD_REVIEWER = '';
process.env.ANNOUNCE_DELAY_MS = '0';
process.env.ANTHROPIC_API_KEY = '';

const posted = [];
const updated = [];
const opened = [];
const published = [];
const failFor = new Set(['U_CASSE']);
const fakeClient = {
  conversations: {
    open: async ({ users }) => { if (failFor.has(users)) { const e = new Error('fake'); e.data = { error: 'cannot_dm_bot' }; throw e; } return { channel: { id: `D_${users}` } }; },
    history: async () => ({ messages: [] }),
  },
  chat: {
    postMessage: async (m) => { posted.push(m); return { ok: true, channel: m.channel, ts: String(1000 + posted.length) }; },
    postEphemeral: async () => ({ ok: true }),
    update: async (m) => { updated.push(m); return { ok: true }; },
  },
  users: { info: async ({ user }) => ({ user: { id: user, is_bot: false, real_name: user, name: user, profile: {} } }) },
  auth: { test: async () => ({ user_id: 'B_BOT', user: 'jeanpip' }) },
  views: { publish: async (v) => { published.push(v); return { ok: true }; }, open: async (v) => { opened.push(v); return { ok: true }; }, update: async () => ({ ok: true }) },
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
const find = (kind, id) => {
  const h = handlers[kind].find((x) => (x.id instanceof RegExp ? x.id.test(id) : x.id === id));
  if (!h) throw new Error(`handler ${kind} ${id} introuvable`);
  return h.fn;
};
const flat = (x) => JSON.stringify(x);
const dmsTo = (u) => posted.filter((m) => m.channel === `D_${u}`);

(async () => {
  const origLog = console.log;
  console.log = () => {};
  require(path.join(TMP, 'src', 'app.js'));
  await wait(300);
  console.log = origLog;
  const req = (m) => require(path.join(TMP, 'src', m));
  const broadcast = req('broadcast.js');
  const leave = req('leave.js');
  const settings = req('settings.js');
  const credits = req('credits.js');
  const home = req('home.js');
  const releases = req('releases.js');
  const media = req('media.js');

  for (const u of ['U_A', 'U_B', 'U_CONGES', 'U_CASSE']) broadcast.subscribe(u);
  const today = new Date().toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });
  const inTwoDays = new Date(Date.now() + 2 * 86400e3).toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });
  check('congés déclarés pour U_CONGES', leave.declareLeave('U_CONGES', today, inTwoDays).ok);

  // ─── 🏠 Accueil admin ───
  const adminHome = flat(home.buildHomeView('U_ADMIN', { isAdmin: true, creditsPerJeanpipLabel: '1', targetEmoji: 'jeanpip', farmRemainingMs: 0, farmQuota: { used: 0, max: 10, nextFreeMs: 0 }, formatRemaining: String }));
  check('Accueil admin : 📣 Envoyer une pub', adminHome.includes('admin_pub_open'));
  check(`Accueil admin : 📰 Annoncer la mise à jour v${releases.currentVersion()}`, adminHome.includes('admin_release_announce') && adminHome.includes(`v${releases.currentVersion()}`));
  check('Accueil admin : 🎨 Récompense des auteurs + valeurs actuelles', adminHome.includes('admin_author_rewards_open') && /auteurs : ⚪ 10 · 🔵 15 · 🟣 20 · 🟡 30/.test(adminHome));

  // ─── 📣 Pub ───
  const ack = (box) => async (a) => { box.v = a; };
  const submitPub = async (text, image = '', user = 'U_ADMIN') => {
    const box = {};
    await find('view', 'admin_pub_submit')({ ack: ack(box), body: { user: { id: user } }, view: { state: { values: { text: { value: { value: text } }, image: { value: { value: image } } } } }, client: fakeClient, logger });
    return box.v;
  };
  await find('action', 'admin_pub_open')({ ack: async () => {}, body: { user: { id: 'U_ADMIN' }, trigger_id: 'T' }, client: fakeClient, logger });
  check('bouton pub : la fenêtre s\'ouvre', opened.some((o) => o.view && o.view.callback_id === 'admin_pub_submit'));
  check('message vide : refusé', (await submitPub('   ')).response_action === 'errors');
  check('image non https : refusée', (await submitPub('Coucou', 'http://x.test/a.png')).response_action === 'errors');

  const before = posted.length;
  await submitPub('🎄 *Le booster de Noël* arrive lundi !', 'https://media.giphy.com/media/noel/giphy.gif');
  const sentNow = posted.slice(before);
  check('aperçu : envoyé à l\'admin SEULEMENT', sentNow.length === 1 && sentNow[0].channel === 'D_U_ADMIN');
  const preview = flat(sentNow[0]);
  check('aperçu : le message, l\'image, « Envoyer à 4 joueurs », Annuler', /booster de Noël/.test(preview) && /giphy/.test(preview) && /Envoyer à 4 joueurs/.test(preview) && /announce_cancel/.test(preview));
  const pubId = JSON.parse(preview.match(/"action_id":"announce_send","value":"(\d+)"/) ? `"${preview.match(/"action_id":"announce_send","value":"(\d+)"/)[1]}"` : '"0"');

  const click = (id, value, user = 'U_ADMIN') => find('action', id)({ ack: async () => {}, body: { user: { id: user } }, action: { value: String(value) }, client: fakeClient, logger });
  const b2 = posted.length;
  await click('announce_send', pubId, 'U_A');
  check('non-admin : rien n\'est envoyé', posted.length === b2);

  await click('announce_send', pubId);
  check('envoi : U_A et U_B reçoivent la pub', dmsTo('U_A').some((m) => /booster de Noël/.test(flat(m))) && dmsTo('U_B').some((m) => /booster de Noël/.test(flat(m))));
  check('envoi : U_CONGES (en congés) ne reçoit rien', dmsTo('U_CONGES').length === 0);
  check('envoi : l\'admin (pas inscrit) ne reçoit pas la pub elle-même', dmsTo('U_ADMIN').length === 1);
  const last = flat(updated[updated.length - 1]);
  check('aperçu mis à jour : « Envoyée à 2 joueurs · 1 échec · 1 en congés »', /Envoyée/.test(last) && /2 joueurs/.test(last) && /1 échec/.test(last) && /1 en congés/.test(last));
  const b3 = posted.length;
  await click('announce_send', pubId);
  check('double clic : rien n\'est renvoyé', posted.length === b3);

  // Annuler
  await submitPub('Pub à annuler');
  const cancelId = flat(posted[posted.length - 1]).match(/"action_id":"announce_cancel","value":"(\d+)"/)[1];
  const b4 = posted.length;
  await click('announce_cancel', cancelId);
  await click('announce_send', cancelId);
  check('Annuler : rien n\'est envoyé, aperçu « Annulée »', posted.length === b4 && /Annulée/.test(flat(updated[updated.length - 1])));

  // ─── 📰 Annonce de la mise à jour ───
  const r = releases.current();
  await click('admin_release_announce', '');
  const relPreview = flat(posted[posted.length - 1]);
  check('annonce de mise à jour : aperçu avec le titre de la version', relPreview.includes(r.title) && relPreview.includes(`v${r.version}`));
  const relId = relPreview.match(/"action_id":"announce_send","value":"(\d+)"/)[1];
  await click('announce_send', relId);
  const relA = dmsTo('U_A').map(flat).find((m) => m.includes(`Mise à jour Jeanpip v${r.version}`));
  check('annonce reçue : titre, changements, bouton « Toutes les nouveautés »', relA && relA.includes('release_notes_open') && relA.includes(r.changes[0].slice(0, 30)));
  await click('admin_release_announce', '');
  check('seconde annonce : avertissement « déjà annoncée »', /déjà été annoncée/.test(flat(posted[posted.length - 1])));

  // ─── 🎨 Récompense des auteurs ───
  const submitRewards = async (v) => {
    const box = {};
    const values = Object.fromEntries(Object.entries(v).map(([k, n]) => [k, { value: { value: String(n) } }]));
    await find('view', 'admin_author_rewards_submit')({ ack: ack(box), body: { user: { id: 'U_ADMIN' } }, view: { state: { values } }, client: fakeClient, logger });
    return box.v;
  };
  await find('action', 'admin_author_rewards_open')({ ack: async () => {}, body: { user: { id: 'U_ADMIN' }, trigger_id: 'T' }, client: fakeClient, logger });
  check('bouton récompense : la fenêtre s\'ouvre avec 4 champs', opened.some((o) => o.view && o.view.callback_id === 'admin_author_rewards_submit' && o.view.blocks.filter((b) => b.type === 'input').length === 4));
  check('valeur invalide (-1) : refusée', (await submitRewards({ common: -1, rare: 15, epic: 20, legendary: 30 })).response_action === 'errors');
  check('valeur trop grande (999) : refusée', (await submitRewards({ common: 10, rare: 999, epic: 20, legendary: 30 })).response_action === 'errors');
  await submitRewards({ common: 12, rare: 25, epic: 40, legendary: 80 });
  check('nouvelles valeurs enregistrées', flat(settings.getAuthorRewards()) === flat({ common: 12, rare: 25, epic: 40, legendary: 80 }));
  check('admin prévenu', /Récompense des auteurs enregistrée/.test(flat(dmsTo('U_ADMIN').pop())));

  const auteurAvant = credits.getBalance('U_AUTEUR');
  let box = {};
  await find('view', 'admin_addmedia_submit')({
    ack: ack(box), body: { user: { id: 'U_ADMIN' } },
    view: { state: { values: { url: { value: { value: 'https://media.giphy.com/media/carte-v45/giphy.gif' } }, rarity: { value: { selected_option: { value: 'epic' } } }, title: { value: { value: '' } }, author: { value: { selected_user: 'U_AUTEUR' } } } } },
    client: fakeClient, logger,
  });
  await wait(50);
  check('carte épique ajoutée : l\'auteur reçoit 40 JP$ (nouvelle valeur)', media.getAllMedia().some((m) => m.url.includes('carte-v45')) && credits.getBalance('U_AUTEUR') - auteurAvant === 40);

  console.log(failures ? `\n❌ ${failures} échec(s)` : '\n✅ Tout est bon');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.log(e); process.exit(1); });
