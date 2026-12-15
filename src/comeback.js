// ═══════════════════════════════════════════════════════════
//  👋 RETOUR DES ABSENTS (v4.7) — relance douce des inscrits endormis
//  Constat du 2026-12-15 (journal d'événements) : ~10 joueurs actifs par
//  jour sur 25 inscrits, 0 nouveau joueur en 7 jours : le levier de
//  rétention est de faire revenir ceux qui ont décroché.
//
//  Règles :
//    • Endormi = inscrit, déjà vu au moins une fois, sans action de jeu
//      (réaction, booster, ticket, ferme, raid) depuis 7 jours.
//    • 1 DM de relance au plus tous les 21 jours par joueur, 3 par jour
//      maximum, en semaine seulement, entre 10h et 11h30 (Paris).
//      Jamais pendant les congés, le week-end ni une fermeture.
//    • Bonus de bienvenue : +30 JP$ s'il rejoue dans les 14 jours
//      (payé une seule fois par relance), avec un DM de confirmation.
//
//  DB = data/comeback.json  { users: { U123: { sentAt, days, claimedAt?, expiredAt? } } }
//  Pas d'appel Slack ici hors register() : sendDM est fourni par app.js.
// ═══════════════════════════════════════════════════════════

const path = require('path');
const { readJson, writeJsonAtomic } = require('./storage');
const { getDb } = require('./db');
const credits = require('./credits');
const weekend = require('./weekend');
const { parisDay, parisMinutes } = require('./octobreRose');

const COMEBACK_PATH = path.join(__dirname, '..', 'data', 'comeback.json');
const DORMANT_DAYS = 7;
const RESEND_DAYS = 21;
const CLAIM_DAYS = 14;
const DAILY_MAX = 3;
const BONUS = 30;
const WINDOW_START = 10 * 60;        // 10h00
const WINDOW_END = 11 * 60 + 30;     // 11h30 (la vente de la loterie ouvre à 11h45)
const DAY_MS = 86400e3;
const ACTIVE_TYPES = ['reaction', 'booster_opened', 'booster_bought', 'scratch_ticket', 'farm_collect', 'raid_launched'];

function load() {
  const data = readJson(COMEBACK_PATH, { users: {} });
  return data && data.users && typeof data.users === 'object' ? data : { users: {} };
}
const save = (data) => writeJsonAtomic(COMEBACK_PATH, data);

/** Dernière action de jeu d'un joueur (ms), ou null s'il n'a jamais joué. */
function lastActivity(userId) {
  const row = getDb()
    .prepare(`SELECT MAX(at) AS a FROM events WHERE user_id = ? AND type IN (${ACTIVE_TYPES.map(() => '?').join(',')})`)
    .get(userId, ...ACTIVE_TYPES);
  return row && row.a ? Date.parse(row.a) : null;
}

/** Fenêtre d'envoi : semaine ouvrée, 10h00-11h30, Paris. */
function inWindow(now = Date.now()) {
  if (weekend.isPaused(now)) return false;
  const m = parisMinutes(now);
  return m >= WINDOW_START && m < WINDOW_END;
}

/**
 * Joueurs à relancer maintenant, du plus récemment actif au plus ancien (ceux qui
 * ont le plus de chances de revenir d'abord). `users` = inscrits, `onLeave(u)` → bool.
 */
function pickDormants(users, now = Date.now(), { onLeave = () => false } = {}) {
  const state = load().users;
  const out = [];
  for (const userId of users) {
    if (onLeave(userId) || weekend.pauseFor(userId, now)) continue;
    const s = state[userId];
    if (s && now - s.sentAt < RESEND_DAYS * DAY_MS) continue;
    const last = lastActivity(userId);
    if (last === null || now - last < DORMANT_DAYS * DAY_MS) continue;
    out.push({ userId, last, days: Math.floor((now - last) / DAY_MS) });
  }
  return out.sort((a, b) => b.last - a.last);
}

const sentToday = (now) => Object.values(load().users).filter((s) => parisDay(s.sentAt) === parisDay(now)).length;

function messages(days) {
  const t1 = `👋 *Tu nous manques sur Jeanpip !*\nÇa fait ${days} jours qu'on ne t'a pas vu. Réagis avec :jeanpip: ou ouvre un booster dans les ${CLAIM_DAYS} prochains jours et reçois *+${BONUS} JP$* de bienvenue.\nAu menu : la *Grande loterie de Noël* (500 JP$ à gagner), ta ferme, l'Arène… Tout est dans l'onglet *Accueil* du bot.`;
  const t2 = `🎉 *Content de te revoir !* *+${BONUS} JP$* viennent d'être ajoutés à ton solde. Bon jeu !`;
  return {
    invite: { text: `Tu nous manques sur Jeanpip ! +${BONUS} JP$ si tu rejoues dans les ${CLAIM_DAYS} jours`, blocks: [{ type: 'section', text: { type: 'mrkdwn', text: t1 } }] },
    welcome: { text: `Content de te revoir ! +${BONUS} JP$`, blocks: [{ type: 'section', text: { type: 'mrkdwn', text: t2 } }] },
  };
}

/**
 * ctx = { sendDM(client, userId, msg), recipients() → [userId], skip(userId) → bool (congés) }
 * → { runTick(client, logger, now) }
 */
function register(ctx) {
  async function runTick(client, logger = console, now = Date.now()) {
    if (weekend.isPaused(now)) return;
    const data = load();

    // 1) Bonus de bienvenue : relancé puis revenu (après la relance), dans les 14 jours
    for (const [userId, s] of Object.entries(data.users)) {
      if (s.claimedAt || s.expiredAt) continue;
      const last = lastActivity(userId);
      if (last !== null && last > s.sentAt) {
        const paid = credits.addCreditOnce(userId, BONUS, { source: 'comeback', ref: String(s.sentAt) });
        s.claimedAt = now;
        save(data);
        logger.info(`👋 Retour : <@${userId}> est revenu${paid ? `, +${BONUS} JP$` : ' (déjà payé)'}`);
        if (paid && !weekend.pauseFor(userId, now)) {
          try { await ctx.sendDM(client, userId, messages(s.days).welcome); } catch (e) { logger.error(`❌ Retour → <@${userId}> :`, e.data ? e.data.error : e.message); }
        }
      } else if (now - s.sentAt > CLAIM_DAYS * DAY_MS) {
        s.expiredAt = now;
        save(data);
      }
    }

    // 2) Nouvelles relances (3 par jour au plus, fenêtre du matin)
    if (!inWindow(now)) return;
    const room = DAILY_MAX - sentToday(now);
    if (room <= 0) return;
    const todo = pickDormants(ctx.recipients(), now, { onLeave: ctx.skip }).slice(0, room);
    for (const d of todo) {
      const fresh = load();
      fresh.users[d.userId] = { sentAt: now, days: d.days };
      save(fresh);   // noté AVANT l'envoi : jamais deux relances, même si Slack échoue
      try {
        await ctx.sendDM(client, d.userId, messages(d.days).invite);
        logger.info(`👋 Retour : relance de <@${d.userId}> (${d.days} jours d'absence)`);
      } catch (e) {
        logger.error(`❌ Relance → <@${d.userId}> :`, e.data ? e.data.error : e.message);
      }
    }
  }
  return { runTick };
}

module.exports = {
  register, pickDormants, lastActivity, inWindow, messages, sentToday,
  DORMANT_DAYS, RESEND_DAYS, CLAIM_DAYS, DAILY_MAX, BONUS, COMEBACK_PATH, ACTIVE_TYPES,
};
