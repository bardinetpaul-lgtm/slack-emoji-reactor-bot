// ═══════════════════════════════════════════════════════════
//  📣 MODULE ANNONCES (v4.5) : « pubs » et annonces de mise à jour
//  Un admin écrit une annonce (ou annonce la note de version en cours) ;
//  il reçoit d'abord un APERÇU en DM, et rien ne part sans son clic sur
//  « Envoyer ». L'annonce va en DM à chaque joueur inscrit (/jeanpip),
//  sauf ceux en congés (promis : « aucune notification »).
//
//  DB = data/announcements.json
//    { nextId, items: [{ id, kind: 'pub'|'release', text, imageUrl, version,
//      createdBy, createdAt, status: 'draft'|'sending'|'sent'|'cancelled',
//      preview: { channel, ts }, sent, failed, skipped, recipients, sentAt }] }
//  Pur sauf sendAll (qui reçoit sa fonction d'envoi) : aucun appel Slack direct.
// ═══════════════════════════════════════════════════════════

const path = require('path');
const { readJson, writeJsonAtomic } = require('./storage');
const releases = require('./releases');

const ANNOUNCE_PATH = path.join(__dirname, '..', 'data', 'announcements.json');
const TEXT_MAX = 2900;        // limite Slack d'une section (3 000)
const SEND_DELAY_MS = 1100;   // ~1 message par seconde : sous les limites de Slack

function load() {
  try {
    const data = readJson(ANNOUNCE_PATH, {}) || {};
    return { nextId: Number(data.nextId) || 1, items: Array.isArray(data.items) ? data.items : [] };
  } catch {
    return { nextId: 1, items: [] };
  }
}
const save = (data) => writeJsonAtomic(ANNOUNCE_PATH, data);

/** Nouveau brouillon → l'annonce créée. */
function createDraft({ kind, text = '', imageUrl = null, version = null, createdBy }, now = Date.now()) {
  const data = load();
  const item = {
    id: data.nextId, kind, text: String(text).trim().slice(0, TEXT_MAX), imageUrl: imageUrl || null, version,
    createdBy, createdAt: now, status: 'draft', preview: null, sent: 0, failed: 0, skipped: 0, recipients: 0, sentAt: null,
  };
  data.nextId += 1;
  data.items.push(item);
  save(data);
  return item;
}

const get = (id) => load().items.find((a) => a.id === Number(id)) || null;

/** Modifie une annonce (`fn` retourne false pour ne rien écrire) → l'annonce, ou null. */
function update(id, fn) {
  const data = load();
  const item = data.items.find((a) => a.id === Number(id));
  if (!item) return null;
  if (fn(item) === false) return item;
  save(data);
  return item;
}

/** Brouillon → « en cours d'envoi » (une seule fois : pas de double envoi sur deux clics). */
function claim(id) {
  let ok = false;
  const item = update(id, (a) => {
    if (a.status !== 'draft') return false;
    a.status = 'sending';
    ok = true;
    return true;
  });
  return ok ? item : null;
}

/** Dernière annonce envoyée de cette version de la note de version, ou null. */
const releaseSent = (version) => load().items.filter((a) => a.kind === 'release' && a.version === version && a.status === 'sent').pop() || null;

const section = (text) => ({ type: 'section', text: { type: 'mrkdwn', text } });
const context = (text) => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] });

/** Message reçu par les joueurs. */
function buildMessage(item) {
  if (item.kind === 'release') {
    const r = releases.RELEASES.find((x) => x.version === item.version) || releases.current();
    const head = `📰 *Mise à jour Jeanpip v${r.version} : ${r.title}*`;
    const lines = r.changes.map((c) => `• ${c}`);
    const blocks = [section(head)];
    let cur = '';
    for (const line of lines) {   // découpe en sections de moins de 3 000 caractères
      if (cur && cur.length + line.length + 1 > TEXT_MAX) { blocks.push(section(cur)); cur = ''; }
      cur = cur ? `${cur}\n${line}` : line.slice(0, TEXT_MAX);
    }
    if (cur) blocks.push(section(cur));
    blocks.push({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: '📰 Toutes les nouveautés', emoji: true }, action_id: 'release_notes_open' }] });
    blocks.push(context('_Annonce de l\'équipe Jeanpip, envoyée aux joueurs inscrits._'));
    return { text: `📰 Mise à jour Jeanpip v${r.version} : ${r.title}`, blocks };
  }
  const blocks = [section(`📣 *Jeanpip*\n${item.text}`)];
  if (item.imageUrl) blocks.push({ type: 'image', image_url: item.imageUrl, alt_text: 'Annonce Jeanpip' });
  blocks.push(context('_Annonce de l\'équipe Jeanpip, envoyée aux joueurs inscrits._'));
  return { text: `📣 Jeanpip : ${item.text.replace(/[*_~`]/g, '').slice(0, 150)}`, blocks };
}

/**
 * Envoie l'annonce à chaque destinataire, l'un après l'autre.
 * @param {string[]} recipients
 * @param {{ send(userId, msg) → Promise, skip?(userId) → boolean, delayMs?, sleep? }} opts
 * → { sent, failed, skipped, recipients }
 */
async function sendAll(item, recipients, { send, skip = () => false, delayMs = SEND_DELAY_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const msg = buildMessage(item);
  const out = { sent: 0, failed: 0, skipped: 0, recipients: recipients.length };
  let first = true;
  for (const userId of recipients) {
    if (skip(userId)) { out.skipped += 1; continue; }
    if (!first) await sleep(delayMs);
    first = false;
    try {
      await send(userId, msg);
      out.sent += 1;
    } catch (e) {
      out.failed += 1;
      console.error(`❌ Annonce n° ${item.id} → <@${userId}> :`, e.data ? e.data.error : e.message);
    }
  }
  return out;
}

module.exports = { TEXT_MAX, SEND_DELAY_MS, ANNOUNCE_PATH, createDraft, get, update, claim, releaseSent, buildMessage, sendAll };
