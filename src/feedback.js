// ═══════════════════════════════════════════════════════════
//  💬 MODULE AVIS DES JOUEURS (v4.8)
//  Un joueur donne son avis sur Jeanpip depuis l'Accueil : une note de
//  1 à 5, ce qu'il aime, ce qui lui donne moins envie de jouer, et
//  « anonyme » s'il ne veut pas que son nom soit affiché.
//
//  Règles :
//    • au moins la note + un texte de 5 caractères (« aime » ou « à améliorer ») ;
//    • 3 avis par joueur et par 24 h au maximum (pas de spam) ;
//    • +5 JP$ de remerciement, au plus UNE fois par 7 jours et par joueur
//      (jamais pendant une pause : week-end, congés, fermeture).
//    • « anonyme » : le nom n'apparaît ni dans l'Accueil admin ni dans
//      scripts/show-feedback.js (il reste stocké pour la limite et le
//      remerciement, jamais affiché).
//
//  DB = data/feedback.json
//    { nextId, items: [{ id, userId, rating, likes, improve, anonymous, at, rewarded }] }
// ═══════════════════════════════════════════════════════════

const path = require('path');
const { readJson, writeJsonAtomic } = require('./storage');
const credits = require('./credits');
const weekend = require('./weekend');

const FEEDBACK_PATH = path.join(__dirname, '..', 'data', 'feedback.json');
const REWARD = 5;
const REWARD_EVERY_DAYS = 7;
const DAILY_MAX = 3;
const MIN_TEXT = 5;
const TEXT_MAX = 1000;
const DAY_MS = 86400e3;

function load() {
  try {
    const data = readJson(FEEDBACK_PATH, {}) || {};
    return { nextId: Number(data.nextId) || 1, items: Array.isArray(data.items) ? data.items : [] };
  } catch {
    return { nextId: 1, items: [] };
  }
}
const save = (data) => writeJsonAtomic(FEEDBACK_PATH, data);
const clean = (t) => String(t || '').replace(/\r/g, '').trim().slice(0, TEXT_MAX);

/**
 * Enregistre un avis.
 * → { ok: true, item, rewarded } | { ok: false, error: 'rating'|'empty'|'limit' }
 */
function add(userId, { rating, likes, improve, anonymous }, now = Date.now()) {
  const r = Number(rating);
  if (!Number.isInteger(r) || r < 1 || r > 5) return { ok: false, error: 'rating' };
  const l = clean(likes);
  const i = clean(improve);
  if (l.length < MIN_TEXT && i.length < MIN_TEXT) return { ok: false, error: 'empty' };
  const data = load();
  const mine = data.items.filter((x) => x.userId === userId);
  if (mine.filter((x) => now - x.at < DAY_MS).length >= DAILY_MAX) return { ok: false, error: 'limit' };
  const id = data.nextId;
  const canReward = !weekend.pauseFor(userId, now) && !mine.some((x) => x.rewarded && now - x.at < REWARD_EVERY_DAYS * DAY_MS);
  const rewarded = canReward ? credits.addCreditOnce(userId, REWARD, { source: 'feedback', ref: `avis:${id}` }) : false;
  const item = { id, userId, rating: r, likes: l, improve: i, anonymous: Boolean(anonymous), at: now, rewarded };
  data.nextId += 1;
  data.items.push(item);
  save(data);
  return { ok: true, item, rewarded };
}

/** Avis du plus récent au plus ancien. */
const list = (limit = 50) => load().items.slice().reverse().slice(0, limit);

/** Compteurs : total et moyenne, sur tout et sur les 7 derniers jours. */
function stats(now = Date.now()) {
  const items = load().items;
  const avg = (xs) => (xs.length ? Math.round((xs.reduce((s, x) => s + x.rating, 0) / xs.length) * 10) / 10 : null);
  const week = items.filter((x) => now - x.at < 7 * DAY_MS);
  return { total: items.length, avg: avg(items), week: week.length, weekAvg: avg(week) };
}

/** Nom affichable : jamais celui d'un avis anonyme. */
const authorLabel = (item) => (item.anonymous ? 'Anonyme' : `<@${item.userId}>`);

module.exports = { add, list, stats, authorLabel, FEEDBACK_PATH, REWARD, REWARD_EVERY_DAYS, DAILY_MAX, MIN_TEXT, TEXT_MAX };
