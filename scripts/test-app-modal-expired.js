#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  🧪 Fenêtre qui n'arrive pas à s'ouvrir (expired_trigger_id), avec un faux Slack
//
//  Charge le vrai src/app.js en remplaçant @slack/bolt, dans une COPIE
//  temporaire du projet. « 📰 Nouveautés » doit alors arriver en message
//  privé ; les autres fenêtres préviennent le joueur de recliquer.
//
//  Usage : node scripts/test-app-modal-expired.js
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jeanpip-modal-'));
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP, 'node_modules'), 'junction');
fs.cpSync(path.join(ROOT, 'public'), path.join(TMP, 'public'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'data'));
fs.copyFileSync(path.join(ROOT, 'data', 'media-bank.json'), path.join(TMP, 'data', 'media-bank.json'));

Object.assign(process.env, {
  WEB_PUBLIC_URL: '', WEB_PORT: '3197', TARGET_EMOJI: 'jeanpip',
  SLACK_BOT_TOKEN: 'xoxb-fake', SLACK_SIGNING_SECRET: 'fake', SLACK_APP_TOKEN: 'xapp-fake', JEANPIP_ADMINS: 'UADMIN',
});

const posted = [];
let failWith = null;
const fakeClient = {
  conversations: { open: async ({ users }) => ({ channel: { id: `D_${users}` } }) },
  chat: { postMessage: async (m) => { posted.push(m); return { ok: true, ts: '1' }; }, update: async () => ({ ok: true }) },
  users: { info: async () => ({ user: { is_bot: false } }) },
  auth: { test: async () => ({ user_id: 'B_BOT', user: 'jeanpip' }) },
  views: {
    publish: async () => ({ ok: true }),
    open: async () => {
      if (failWith) { const e = new Error(failWith); e.data = { error: failWith }; throw e; }
      return { ok: true };
    },
  },
  files: { info: async () => { throw new Error('fake'); } },
};
const actions = {};
class FakeApp {
  constructor() { this.client = fakeClient; }
  event() {} message() {} command() {}
  action(id, fn) { actions[String(id)] = fn; }
  view() {}
  error() {}
  use() {}
  async start() {}
}
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@slack/bolt') return { App: FakeApp, LogLevel: { INFO: 'info', DEBUG: 'debug' } };
  return load.call(this, request, ...rest);
};

const origLog = console.log;
console.log = () => {};
require(path.join(TMP, 'src', 'app.js'));
const releases = require(path.join(TMP, 'src', 'releases.js'));
console.log = origLog;

let failures = 0;
const check = (ok, msg) => { origLog(`  ${ok ? '✅' : '❌'} ${msg}`); if (!ok) failures += 1; };
const logs = [];
const logger = { info: () => {}, warn: (m) => logs.push(String(m)), error: (...a) => logs.push(a.join(' ')) };
const click = () => actions.release_notes_open({
  ack: async () => {}, client: fakeClient, logger,
  body: { user: { id: 'U1' }, trigger_id: 't', actions: [{ action_ts: String(Date.now() / 1000 - 4) }] },
});

(async () => {
  origLog('\n🧪 app.js — fenêtre expirée');
  await click();
  check(posted.length === 0, 'fenêtre ouverte : aucun message en plus');

  failWith = 'expired_trigger_id';
  await click();
  check(posted.length === 1 && posted[0].channel === 'U1', 'fenêtre expirée : un message privé au joueur');
  const text = JSON.stringify(posted[0] || {});
  check(text.includes(`v${releases.current().version}`), 'le message contient les nouveautés');
  check(((posted[0] || {}).blocks || []).length <= 50, 'limite Slack : 50 blocs par message');
  check(logs.some((l) => /[34][.,]\d s après le clic/.test(l)), 'journal : délai entre le clic et l\'ouverture');

  failWith = 'invalid_arguments';
  await click();
  check(posted.length === 1, 'autre erreur : pas de message');

  try { require(path.join(TMP, 'src', 'db.js')).close(); } catch { /* base jamais ouverte */ }
  fs.rmSync(TMP, { recursive: true, force: true });
  origLog(failures ? `\n❌ ${failures} échec(s)` : '\n✅ Tout est bon');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
