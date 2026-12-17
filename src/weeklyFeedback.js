// ═══════════════════════════════════════════════════════════
//  💬 DEMANDE D'AVIS HEBDOMADAIRE (v4.12)
//  Décision de Paul le 2026-12-17 : chaque semaine, demander aux joueurs leur
//  avis / une note pour améliorer le jeu (les avis du 15/12 ont servi à choisir
//  les 3 dernières versions).
//
//  Règles :
//    • 1 DM par joueur et par semaine, le MERCREDI entre 14h00 et 15h30 (Paris),
//      jamais le week-end ni un jour de fermeture, jamais en congés. Le mercredi
//      n'a pas de vente de loterie, et 14h évite la relance des absents (10h-11h30)
//      → au plus un message groupé par jour.
//    • Seulement les inscrits à la liste de diffusion (comme les autres messages).
//    • Pas de demande à qui a déjà donné un avis depuis 6 jours.
//    • Le DM porte le bouton « 💬 Donner mon avis » (même fenêtre que l'Accueil,
//      +5 JP$ une fois par semaine, anonymat possible).
//
//  DB = data/weekly-feedback.json  { sent: { U123: <ms du dernier envoi> } }
//  Aucun appel Slack ici hors register() : sendDM est fourni par app.js.
// ═══════════════════════════════════════════════════════════

const path = require('path');
const { readJson, writeJsonAtomic } = require('./storage');
const feedback = require('./feedback');
const weekend = require('./weekend');
const { parisDay, parisMinutes } = require('./octobreRose');

const STATE_PATH = path.join(__dirname, '..', 'data', 'weekly-feedback.json');
const WEEKDAY = 3;                   // mercredi
const WINDOW_START = 14 * 60;        // 14h00
const WINDOW_END = 15 * 60 + 30;     // 15h30
const MIN_GAP_DAYS = 6;
const DAY_MS = 86400e3;

function load() {
  const data = readJson(STATE_PATH, { sent: {} });
  return data && data.sent && typeof data.sent === 'object' ? data : { sent: {} };
}
const save = (data) => writeJsonAtomic(STATE_PATH, data);

/** Jour de la semaine à Paris (0 = dimanche). */
const parisWeekday = (now) => new Date(`${parisDay(now)}T12:00:00Z`).getUTCDay();

/** Fenêtre d'envoi : mercredi ouvré, 14h00-15h30, Paris. */
function inWindow(now = Date.now()) {
  if (weekend.isPaused(now) || parisWeekday(now) !== WEEKDAY) return false;
  const m = parisMinutes(now);
  return m >= WINDOW_START && m < WINDOW_END;
}

/** Joueurs à solliciter maintenant. `onLeave(u)` → bool. */
function pickRecipients(users, now = Date.now(), { onLeave = () => false } = {}) {
  const sent = load().sent;
  const recent = new Set(feedback.list(500).filter((x) => now - x.at < MIN_GAP_DAYS * DAY_MS).map((x) => x.userId));
  return users.filter((u) => !onLeave(u) && !weekend.pauseFor(u, now) && !recent.has(u) && !(sent[u] && now - sent[u] < MIN_GAP_DAYS * DAY_MS));
}

function message() {
  const text = `💬 *Ton avis sur Jeanpip, cette semaine ?*\nUne note de 1 à 5, ce que tu aimes, ce qui te donne moins envie de jouer : ça prend 1 minute, tu peux rester *anonyme*, et ça nous sert à choisir les prochaines nouveautés (les derniers changements viennent des avis !). *+${feedback.REWARD} JP$* de remerciement (une fois par semaine).`;
  return {
    text: `Ton avis sur Jeanpip cette semaine ? +${feedback.REWARD} JP$ de remerciement`,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text } },
      { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: '💬 Donner mon avis', emoji: true }, action_id: 'avis_open', style: 'primary' }] },
    ],
  };
}

/**
 * ctx = { sendDM(client, userId, msg), recipients() → [userId], skip(userId) → bool (congés) }
 * → { runTick(client, logger, now) }
 */
function register(ctx) {
  async function runTick(client, logger = console, now = Date.now()) {
    if (!inWindow(now)) return;
    const todo = pickRecipients(ctx.recipients(), now, { onLeave: ctx.skip });
    for (const userId of todo) {
      const data = load();
      data.sent[userId] = now;
      save(data);   // noté AVANT l'envoi : jamais deux demandes, même si Slack échoue
      try {
        await ctx.sendDM(client, userId, message());
        logger.info(`💬 Demande d'avis hebdomadaire → <@${userId}>`);
      } catch (e) {
        logger.error(`❌ Demande d'avis → <@${userId}> :`, e.data ? e.data.error : e.message);
      }
    }
  }
  return { runTick };
}

module.exports = { register, inWindow, pickRecipients, message, STATE_PATH, WEEKDAY, WINDOW_START, WINDOW_END, MIN_GAP_DAYS };
