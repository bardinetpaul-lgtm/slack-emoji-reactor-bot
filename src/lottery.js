// ═══════════════════════════════════════════════════════════
//  🎄 MODULE GRANDE LOTERIE DE NOËL (v4.6) — règles validées par Paul le 2026-12-08
//    • Deux tirages par semaine (mardi et jeudi) jusqu'à la finale du jeudi 24/12 :
//      vente de 11h45 à 12h30, tirage à 12h30 (Paris).
//    • Une grille = 5 numéros différents de 1 à 30, 10 JP$ ; 3 grilles max par
//      joueur et par tirage.
//    • À chaque tirage, 5 numéros sont tirés. Une grille avec les 5 bons gagne
//      500 JP$ tout de suite et la loterie s'arrête (plusieurs ? tirage au sort).
//    • Sinon, au DERNIER tirage du mois : la grille qui a eu le plus de bons
//      numéros (chacune comparée au tirage de SON jour) gagne ; égalité = tirage
//      au sort. → exactement 1 gagnant sur le mois (s'il y a eu au moins une grille).
//    • Lot : 500 JP$ fixes, offerts (les 10 JP$ des tickets sortent du jeu).
//    • Un jour de tirage en fermeture de l'entreprise est sauté (pas de vente, pas de
//      tirage) ; le dernier jour ouvert devient la finale.
//
//  DB = data/lottery.json
//    { seasons: { [key]: { nextTicketId, tickets: [{ id, userId, day, numbers, boughtAt }],
//      draws: { [day]: { numbers, drawnAt } }, opened: { [day]: at },
//      winner: { userId, ticketId, day, numbers, matches, how: 'jackpot'|'final', paid, at } | null,
//      noWinner?: true } } }
//  Pur : aucun appel Slack (voir lotterySlack.js).
// ═══════════════════════════════════════════════════════════

const path = require('path');
const crypto = require('crypto');
const { readJson, writeJsonAtomic } = require('./storage');
const credits = require('./credits');
const weekend = require('./weekend');
const events = require('./events');
const { parisDay, parisMinutes } = require('./octobreRose');

const LOTTERY_PATH = path.join(__dirname, '..', 'data', 'lottery.json');

const SEASON = {
  key: 'noel-2026',
  name: 'Grande loterie de Noël',
  emoji: '🎄',
  // Mardi + jeudi (2 tirages/semaine, demande de Paul le 2026-12-15) ; finale le jeudi 24 (décision du 2026-12-08).
  // Les 10 et 15/12 sont passés avant le déploiement : pas de tirage à vide.
  dates: ['2026-12-17', '2026-12-22', '2026-12-24'],
};
const PRICE = 10;
const PRIZE = 500;
const PICK = 5;          // numéros par grille
const MAX_NUMBER = 30;   // de 1 à 30
const MAX_TICKETS = 3;   // grilles par joueur et par tirage
const OPEN_MIN = 11 * 60 + 45;   // 11h45
const DRAW_MIN = 12 * 60 + 30;   // 12h30

function load() {
  try {
    const data = readJson(LOTTERY_PATH, {}) || {};
    return { seasons: data.seasons && typeof data.seasons === 'object' ? data.seasons : {} };
  } catch {
    return { seasons: {} };
  }
}
const save = (data) => writeJsonAtomic(LOTTERY_PATH, data);

function seasonOf(data, season = SEASON) {
  if (!data.seasons[season.key]) data.seasons[season.key] = { nextTicketId: 1, tickets: [], draws: {}, opened: {}, winner: null };
  return data.seasons[season.key];
}

/** Jeudis de tirage réels : ceux de la saison qui ne tombent pas pendant une fermeture. */
const drawDays = (season = SEASON) => season.dates.filter((d) => !weekend.isPausedDay(d));
/** Dernier jour de tirage (la finale). */
const finalDay = (season = SEASON) => drawDays(season).slice(-1)[0] || null;

/** 5 numéros différents de 1 à 30, triés. `rand(max)` → entier de 0 à max-1. */
function randomGrid(rand = crypto.randomInt) {
  const pool = Array.from({ length: MAX_NUMBER }, (_, i) => i + 1);
  const out = [];
  for (let i = 0; i < PICK; i += 1) out.push(pool.splice(rand(pool.length), 1)[0]);
  return out.sort((a, b) => a - b);
}

/** Grille valide (5 entiers différents de 1 à 30) → triée, sinon null. */
function cleanGrid(numbers) {
  const n = (numbers || []).map(Number);
  if (n.length !== PICK || new Set(n).size !== PICK || !n.every((x) => Number.isInteger(x) && x >= 1 && x <= MAX_NUMBER)) return null;
  return n.sort((a, b) => a - b);
}

const matchesOf = (grid, drawn) => grid.filter((x) => drawn.includes(x)).length;

/**
 * Où en est la loterie maintenant :
 * { state, day, nextDay, isFinal, winner }
 *   state : 'upcoming' (avant le 1er tirage) | 'waiting' (entre deux tirages, ou jour de tirage avant 11h45)
 *         | 'open' (jeudi 11h45-12h30) | 'drawn' (jeudi après le tirage) | 'over' (gagnant ou saison finie)
 */
function status(now = Date.now(), season = SEASON) {
  const s = seasonOf(load(), season);
  const days = drawDays(season);
  const today = parisDay(now);
  const m = parisMinutes(now);
  const nextDay = days.find((d) => d > today || (d === today && m < DRAW_MIN)) || null;
  const base = { day: today, nextDay, finalDay: days.slice(-1)[0] || null, winner: s.winner || null, isFinal: nextDay !== null && nextDay === days.slice(-1)[0] };
  if (s.winner || s.noWinner || (!nextDay && !days.includes(today))) return { ...base, state: 'over' };
  if (days.includes(today)) {
    if (m >= DRAW_MIN) return { ...base, state: s.winner ? 'over' : (today === base.finalDay ? 'over' : 'drawn') };
    if (m >= OPEN_MIN) return { ...base, state: 'open' };
    return { ...base, state: 'waiting' };
  }
  if (days.length && today < days[0]) return { ...base, state: 'upcoming' };
  return { ...base, state: nextDay ? 'waiting' : 'over' };
}

/** Grilles d'un joueur pour un jeudi. */
function ticketsOf(userId, day, season = SEASON) {
  return seasonOf(load(), season).tickets.filter((t) => t.userId === userId && t.day === day);
}

/**
 * Achète une grille. `numbers` = 5 numéros, ou null pour une grille au hasard.
 * → { ok: true, ticket, left } | { ok: false, error: 'closed'|'invalid'|'limit'|'funds'|'pause' }
 */
function buy(userId, numbers, now = Date.now(), { season = SEASON, rand = crypto.randomInt } = {}) {
  const st = status(now, season);
  if (st.state !== 'open') return { ok: false, error: 'closed' };
  if (weekend.pauseFor(userId, now)) return { ok: false, error: 'pause' };
  const grid = numbers ? cleanGrid(numbers) : randomGrid(rand);
  if (!grid) return { ok: false, error: 'invalid' };
  const data = load();
  const s = seasonOf(data, season);
  const mine = s.tickets.filter((t) => t.userId === userId && t.day === st.day);
  if (mine.length >= MAX_TICKETS) return { ok: false, error: 'limit' };
  const id = s.nextTicketId;
  if (!credits.spend(userId, PRICE, { source: 'lottery_ticket', ref: `${season.key}:${id}` })) return { ok: false, error: 'funds' };
  const ticket = { id, userId, day: st.day, numbers: grid, boughtAt: now };
  s.nextTicketId += 1;
  s.tickets.push(ticket);
  save(data);
  events.record('lottery_ticket', userId, { season: season.key, day: st.day, numbers: grid, price: PRICE }, { at: new Date(now).toISOString(), dedup: `lottery:${season.key}:${id}` });
  return { ok: true, ticket, left: MAX_TICKETS - mine.length - 1 };
}

/** Marque l'ouverture des ventes d'un jeudi → true la première fois seulement (DM d'ouverture). */
function markOpened(day, now = Date.now(), season = SEASON) {
  const data = load();
  const s = seasonOf(data, season);
  if (s.opened[day]) return false;
  s.opened[day] = now;
  save(data);
  return true;
}

/** Jeudis passés (ou aujourd'hui après 12h30) pas encore tirés, du plus ancien au plus récent. */
function dueDraws(now = Date.now(), season = SEASON) {
  const s = seasonOf(load(), season);
  if (s.winner || s.noWinner) return [];
  const today = parisDay(now);
  const m = parisMinutes(now);
  return drawDays(season).filter((d) => !s.draws[d] && (d < today || (d === today && m >= DRAW_MIN)));
}

/**
 * Tire les numéros d'un jeudi (une seule fois) et désigne le gagnant s'il y en a un.
 * → { day, numbers, tickets: [{ ...ticket, matches }], winner, isFinal, already } | null (saison finie)
 */
function draw(day, now = Date.now(), { season = SEASON, rand = crypto.randomInt } = {}) {
  const data = load();
  const s = seasonOf(data, season);
  if (s.draws[day]) return { day, numbers: s.draws[day].numbers, tickets: [], winner: s.winner, isFinal: day === finalDay(season), already: true };
  if (s.winner || s.noWinner) return null;
  const numbers = randomGrid(rand);
  s.draws[day] = { numbers, drawnAt: now };
  const scored = s.tickets.filter((t) => t.day === day).map((t) => ({ ...t, matches: matchesOf(t.numbers, numbers) }));
  const isFinal = day === finalDay(season);

  let winner = null;
  const jackpots = scored.filter((t) => t.matches === PICK);
  if (jackpots.length) {
    const t = jackpots[rand(jackpots.length)];
    winner = { userId: t.userId, ticketId: t.id, day, numbers: t.numbers, matches: t.matches, how: 'jackpot' };
  } else if (isFinal) {
    // Finale : meilleure grille du mois, chacune comparée au tirage de son jeudi
    const all = s.tickets.map((t) => ({ ...t, matches: s.draws[t.day] ? matchesOf(t.numbers, s.draws[t.day].numbers) : 0 }));
    if (all.length) {
      const best = Math.max(...all.map((t) => t.matches));
      const tied = all.filter((t) => t.matches === best);
      const t = tied[rand(tied.length)];
      winner = { userId: t.userId, ticketId: t.id, day: t.day, numbers: t.numbers, matches: t.matches, how: 'final', tied: tied.length };
    } else {
      s.noWinner = true;
    }
  }
  if (winner) {
    winner.at = now;
    winner.paid = credits.addCreditOnce(winner.userId, PRIZE, { source: 'lottery_prize', ref: season.key });
    s.winner = winner;
  }
  save(data);
  events.record('lottery_draw', null, { season: season.key, day, numbers, tickets: scored.length, winner: winner ? winner.userId : null, how: winner ? winner.how : null },
    { at: new Date(now).toISOString(), dedup: `lottery_draw:${season.key}:${day}` });
  return { day, numbers, tickets: scored, winner, isFinal, already: false };
}

/** Joueurs qui ont joué ce jeudi (sans doublon). */
const playersOf = (day, season = SEASON) => [...new Set(seasonOf(load(), season).tickets.filter((t) => t.day === day).map((t) => t.userId))];

module.exports = {
  SEASON, PRICE, PRIZE, PICK, MAX_NUMBER, MAX_TICKETS, OPEN_MIN, DRAW_MIN, LOTTERY_PATH,
  drawDays, finalDay, randomGrid, cleanGrid, matchesOf, status, ticketsOf, buy, markOpened, dueDraws, draw, playersOf,
};
