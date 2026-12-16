// ═══════════════════════════════════════════════════════════
//  🎄 MODULE CALENDRIER DE NOËL (v4.10)
//  Du 16 au 24/12, une case par jour ouvré à ouvrir dans l'Accueil.
//
//  Règles :
//    • réservé aux inscrits à la liste de diffusion ;
//    • une case par jour, elle ne s'ouvre que le jour même (ratée = perdue) ;
//    • rien pendant une pause (week-end, fermeture, congés) ;
//    • des JP$ à chaque case (de plus en plus), +15 JP$ à la 5e case ouverte ;
//    • chaque versement est unique (source « advent » + jour).
//  Une annonce unique est envoyée aux inscrits, un jour sans loterie
//  (la loterie envoie déjà son message ces jours-là).
//
//  DB = data/advent.json  { opened: { U123: ['2026-12-16', …] }, announcedAt }
// ═══════════════════════════════════════════════════════════

const path = require('path');
const { readJson, writeJsonAtomic } = require('./storage');
const credits = require('./credits');
const broadcast = require('./broadcast');
const weekend = require('./weekend');
const lottery = require('./lottery');
const { parisDay, parisMinutes } = require('./octobreRose');

const ADVENT_PATH = path.join(__dirname, '..', 'data', 'advent.json');
const COMEBACK_PATH = path.join(__dirname, '..', 'data', 'comeback.json');
const DOORS = {
  '2026-12-16': 3,
  '2026-12-17': 4,
  '2026-12-18': 5,
  '2026-12-21': 6,
  '2026-12-22': 8,
  '2026-12-23': 10,
  '2026-12-24': 20,
};
const DAYS = Object.keys(DOORS);
const BONUS = 15;
const BONUS_AT = 5;                  // la 5e case ouverte
const ANNOUNCE_START = 11 * 60 + 30; // après la fenêtre des relances « retour des absents »
const ANNOUNCE_END = 17 * 60;

function load() {
  const data = readJson(ADVENT_PATH, { opened: {} }) || {};
  return { ...data, opened: data.opened && typeof data.opened === 'object' ? data.opened : {} };
}
const save = (data) => writeJsonAtomic(ADVENT_PATH, data);

const inSeason = (now = Date.now()) => {
  const day = parisDay(now);
  return day >= DAYS[0] && day <= DAYS[DAYS.length - 1];
};

/** Situation d'un joueur aujourd'hui. */
function status(userId, now = Date.now()) {
  const today = parisDay(now);
  const opened = load().opened[userId] || [];
  const doneToday = opened.includes(today);
  const pause = weekend.pauseFor(userId, now);
  const left = DAYS.filter((d) => d >= today && !opened.includes(d) && !weekend.isPausedDay(d)).length;
  return {
    today,
    opened,
    doneToday,
    pause,
    amount: DOORS[today] || 0,
    subscribed: broadcast.isSubscribed(userId),
    canOpen: Boolean(DOORS[today]) && !doneToday && !pause,
    toBonus: Math.max(0, BONUS_AT - opened.length),
    bonusReachable: opened.length < BONUS_AT && opened.length + left >= BONUS_AT,
  };
}

/**
 * Ouvre la case du jour.
 * → { ok: true, amount, bonus, count } | { ok: false, error: 'closed'|'paused'|'subscribe'|'already' }
 */
function open(userId, now = Date.now()) {
  const s = status(userId, now);
  if (!DOORS[s.today]) return { ok: false, error: 'closed' };
  if (s.pause) return { ok: false, error: 'paused' };
  if (!s.subscribed) return { ok: false, error: 'subscribe' };
  if (s.doneToday) return { ok: false, error: 'already' };
  const paid = credits.addCreditOnce(userId, s.amount, { source: 'advent', ref: s.today });
  const data = load();
  data.opened[userId] = [...(data.opened[userId] || []), s.today];
  save(data);
  if (!paid) return { ok: false, error: 'already' };
  const count = data.opened[userId].length;
  const bonus = count === BONUS_AT && credits.addCreditOnce(userId, BONUS, { source: 'advent', ref: `bonus-${DAYS[0].slice(0, 4)}` }) ? BONUS : 0;
  return { ok: true, amount: s.amount, bonus, count };
}

/** Ce qu'un joueur peut encore gagner à partir d'aujourd'hui (annonce). */
function remainingMax(now = Date.now()) {
  const left = DAYS.filter((d) => d >= parisDay(now) && !weekend.isPausedDay(d));
  return left.reduce((sum, d) => sum + DOORS[d], 0) + (left.length >= BONUS_AT ? BONUS : 0);
}

// ─────────────────────────────────────────────
// 🧱 Slack
// ─────────────────────────────────────────────

const plain = (text) => ({ type: 'plain_text', text, emoji: true });
const section = (text, accessory) => ({ type: 'section', text: { type: 'mrkdwn', text }, ...(accessory ? { accessory } : {}) });
const context = (text) => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] });
const button = (text, actionId) => ({ type: 'button', text: plain(text), action_id: actionId, style: 'primary' });

/** Bloc de l'Accueil (vide hors saison). */
function buildHomeBlocks(userId, now = Date.now()) {
  if (!inSeason(now)) return [];
  const s = status(userId, now);
  const doors = DAYS.map((d) => {
    const n = d.slice(8);
    if (s.opened.includes(d)) return `✅ ${n}`;
    if (d < s.today) return `▫️ ${n}`;
    return d === s.today && !s.pause ? `🎁 ${n}` : `🔒 ${n}`;
  }).join('   ');
  let text = `🎄 *Calendrier de Noël* — une case à ouvrir chaque jour ouvré jusqu'au 24.\n${doors}`;
  let accessory;
  if (!s.subscribed) text += '\n_Rejoins la liste de diffusion (plus bas) pour ouvrir tes cases._';
  else if (s.canOpen) accessory = button(`🎁 Ouvrir (+${s.amount} JP$)`, 'advent_open');
  else if (s.doneToday) text += `\n_Case du ${s.today.slice(8)} ouverte : +${s.amount} JP$.${s.today < DAYS[DAYS.length - 1] ? ' La suivante t’attend au prochain jour ouvré.' : ' Joyeux Noël !'}_`;
  const out = [section(text, accessory)];
  if (s.bonusReachable) out.push(context(`⭐ Encore ${s.toBonus} case(s) pour le bonus de *+${BONUS} JP$*. Une case ratée ne se rattrape pas.`));
  out.push({ type: 'divider' });
  return out;
}

function buildResultModal(res) {
  const lines = [`🎁 *+${res.amount} JP$* ajoutés à ton solde.`];
  if (res.bonus) lines.push(`⭐ ${BONUS_AT}e case ouverte : *bonus de +${res.bonus} JP$* !`);
  else if (res.count < BONUS_AT) lines.push(`Encore ${BONUS_AT - res.count} case(s) pour le bonus de +${BONUS} JP$.`);
  return { type: 'modal', callback_id: 'advent_result', title: plain('Calendrier de Noël'), close: plain('Fermer'), blocks: [section(lines.join('\n'))] };
}

function announcement(now = Date.now()) {
  const max = remainingMax(now);
  const msg = `🎄 *Le calendrier de Noël de Jeanpip est ouvert !*\nChaque jour ouvré jusqu'au 24, une case à ouvrir dans l'onglet *Accueil* du bot : des JP$ à chaque fois, jusqu'à *${max} JP$* en tout. La première t'attend.`;
  return { text: `Le calendrier de Noël de Jeanpip est ouvert : jusqu'à ${max} JP$ à gagner`, blocks: [section(msg)] };
}

/** Joueurs déjà relancés aujourd'hui (un seul message automatique par jour). */
function nudgedToday(now) {
  const users = (readJson(COMEBACK_PATH, { users: {} }) || {}).users || {};
  return new Set(Object.keys(users).filter((u) => parisDay(users[u].sentAt) === parisDay(now)));
}

function announceDue(now = Date.now()) {
  const day = parisDay(now);
  const m = parisMinutes(now);
  if (!DOORS[day] || day === DAYS[DAYS.length - 1] || weekend.isPaused(now)) return false;
  if (lottery.SEASON.dates.includes(day)) return false;
  return m >= ANNOUNCE_START && m < ANNOUNCE_END && !load().announcedAt;
}

/**
 * ctx = { sendDM(client, userId, msg), recipients() → [userId], skip(userId) → bool (congés),
 *         openModal(client, body, view, logger), refreshHome(client, userId, logger) }
 */
function register(app, ctx) {
  app.action('advent_open', async ({ ack, body, client, logger }) => {
    await ack();
    const res = open(body.user.id);
    if (res.ok) {
      logger.info(`🎄 Calendrier : <@${body.user.id}> +${res.amount + res.bonus} JP$ (case n° ${res.count})`);
      await ctx.openModal(client, body, buildResultModal(res), logger);
    }
    await ctx.refreshHome(client, body.user.id, logger);
  });

  async function runTick(client, logger = console, now = Date.now()) {
    if (!announceDue(now)) return;
    const data = load();
    data.announcedAt = now;
    save(data);   // noté AVANT l'envoi : jamais deux annonces, même si Slack échoue
    const nudged = nudgedToday(now);
    let sent = 0;
    for (const userId of ctx.recipients()) {
      if (nudged.has(userId) || ctx.skip(userId)) continue;
      try { await ctx.sendDM(client, userId, announcement(now)); sent += 1; } catch (e) { logger.error(`❌ Calendrier → <@${userId}> :`, e.data ? e.data.error : e.message); }
    }
    logger.info(`🎄 Calendrier de Noël annoncé à ${sent} inscrit(s)`);
  }
  return { runTick };
}

module.exports = {
  DOORS, DAYS, BONUS, BONUS_AT, ADVENT_PATH,
  inSeason, status, open, remainingMax, announceDue, announcement,
  buildHomeBlocks, buildResultModal, register,
};
