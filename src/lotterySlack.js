// ═══════════════════════════════════════════════════════════
//  🎄 GRANDE LOTERIE DE NOËL : Slack (v4.6) — règles : src/lottery.js
//    • Accueil : bloc de la loterie (état, mes grilles, bouton « Jouer »)
//    • Fenêtre « Ma grille » : 5 numéros de 1 à 30, ou « au hasard »
//    • Jour de tirage (mardi, jeudi) 11h45 : DM d'ouverture à chaque inscrit (sauf congés), ~1/s
//    • Jour de tirage 12h30 : tirage ; DM du résultat à chaque joueur du jour ;
//      gagnant → DM au gagnant + annonce à tous les inscrits
//
//  ctx = {
//    sendDM(client, userId, msg) → Promise (lève une erreur si échec),
//    openModal(client, body, view, logger),
//    refreshHome(client, userId, logger),
//    recipients() → [userId] (joueurs inscrits), skip(userId) → boolean (congés),
//    delayMs? (tests : 0),
//  }
// ═══════════════════════════════════════════════════════════

const lottery = require('./lottery');
const credits = require('./credits');
const weekend = require('./weekend');

const plain = (text) => ({ type: 'plain_text', text, emoji: true });
const section = (text, accessory) => ({ type: 'section', text: { type: 'mrkdwn', text }, ...(accessory ? { accessory } : {}) });
const context = (text) => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] });
const button = (text, actionId, extra = {}) => ({ type: 'button', text: plain(text), action_id: actionId, ...extra });

const S = lottery.SEASON;
const balls = (nums, drawn = null) => nums.map((n) => (drawn && drawn.includes(n) ? `*[${n}]*` : `${n}`)).join(' · ');
const dayText = (day) => weekend.longDay(day);
const RULES = `5 numéros de 1 à ${lottery.MAX_NUMBER}, *${lottery.PRICE} JP$* la grille, ${lottery.MAX_TICKETS} grilles max par tirage. *Deux tirages par semaine (mardi et jeudi)* : vente de *11h45 à 12h30*, tirage à *12h30*. Les 5 bons numéros = *${lottery.PRIZE} JP$* tout de suite ! Personne ? Au dernier tirage, la meilleure grille du mois remporte les ${lottery.PRIZE} JP$ : *il y aura forcément un gagnant*.`;

const ERRORS = {
  closed: '⏰ La vente est fermée : elle ouvre les jours de tirage (mardi et jeudi) de 11h45 à 12h30.',
  invalid: `Coche exactement ${lottery.PICK} numéros différents (ou choisis « au hasard »).`,
  limit: `Tu as déjà tes ${lottery.MAX_TICKETS} grilles pour ce tirage.`,
  funds: `Il te faut ${lottery.PRICE} JP$ pour une grille.`,
  pause: '🌴 Pas de loterie pendant tes congés.',
};

/** Bloc de l'Accueil (vide hors saison). */
function buildHomeBlocks(userId, now = Date.now()) {
  const st = lottery.status(now);
  const head = `${S.emoji} *${S.name}* — *${lottery.PRIZE} JP$* à gagner !`;
  if (st.state === 'over') {
    if (!st.winner) return [];
    const ageDays = (now - st.winner.at) / 86400e3;
    if (ageDays > 7) return [];
    return [section(`${head}\n🏆 Gagnée par <@${st.winner.userId}> (${st.winner.how === 'jackpot' ? 'les 5 bons numéros !' : `${st.winner.matches} bon${st.winner.matches > 1 ? 's' : ''} numéro${st.winner.matches > 1 ? 's' : ''}, meilleure grille du mois`}). Bravo ! 🎉`), { type: 'divider' }];
  }
  const blocks = [];
  if (st.state === 'open') {
    const mine = lottery.ticketsOf(userId, st.day);
    const left = lottery.MAX_TICKETS - mine.length;
    const lines = mine.map((t) => `🎟️ ${balls(t.numbers)}`);
    const action = left > 0 ? button(`🎟️ Jouer (${lottery.PRICE} JP$)`, 'lottery_buy_open', { style: 'primary' }) : null;
    blocks.push(section(`${head}\n🔔 *La vente est ouverte jusqu'à 12h30 !* Tirage à 12h30${st.isFinal ? ' : *c\'est la finale*, il y aura un gagnant aujourd\'hui' : ''}.${lines.length ? `\n*Tes grilles :*\n${lines.join('\n')}` : ''}${left > 0 ? '' : '\n✅ Tu as tes 3 grilles pour aujourd\'hui.'}`, action));
  } else {
    const when = st.nextDay ? `Prochain tirage : *${dayText(st.nextDay)}* (vente de 11h45 à 12h30)${st.isFinal ? ' : *la finale*' : ''}.` : '';
    blocks.push(section(`${head}\n${when}`));
  }
  blocks.push(context(RULES), { type: 'divider' });
  return blocks;
}

/** Fenêtre « Ma grille ». */
function buildBuyModal(userId, now = Date.now()) {
  const st = lottery.status(now);
  const left = lottery.MAX_TICKETS - lottery.ticketsOf(userId, st.day).length;
  const options = Array.from({ length: lottery.MAX_NUMBER }, (_, i) => ({ text: plain(String(i + 1)), value: String(i + 1) }));
  return {
    type: 'modal',
    callback_id: 'lottery_buy_submit',
    title: plain('Loterie de Noël'),
    submit: plain(`Valider (${lottery.PRICE} JP$)`),
    close: plain('Annuler'),
    blocks: [
      section(`${S.emoji} *Ta grille pour le tirage de 12h30* — coche *${lottery.PICK} numéros* de 1 à ${lottery.MAX_NUMBER}.\n💰 Solde : *${credits.getBalance(userId)} JP$* · grilles encore possibles aujourd'hui : *${left}*`),
      {
        type: 'input', block_id: 'numbers', optional: true, label: plain(`Tes ${lottery.PICK} numéros`),
        element: { type: 'multi_static_select', action_id: 'value', placeholder: plain('Choisis 5 numéros'), max_selected_items: lottery.PICK, options },
      },
      {
        type: 'input', block_id: 'random', optional: true, label: plain('Pas d\'inspiration ?'),
        element: { type: 'checkboxes', action_id: 'value', options: [{ text: plain('🎲 Choisir 5 numéros au hasard pour moi'), value: 'random' }] },
      },
      context(RULES),
    ],
  };
}

/** DM d'ouverture des ventes (11h45). */
function buildOpenDM(st) {
  const text = `${S.emoji} *${S.name} : la vente est ouverte jusqu'à 12h30 !*\n*${lottery.PRIZE} JP$* à gagner. ${lottery.PRICE} JP$ la grille, 5 numéros de 1 à ${lottery.MAX_NUMBER}, tirage à 12h30${st.isFinal ? ' : *c\'est la finale, il y aura forcément un gagnant aujourd\'hui* !' : '.'}`;
  return { text: `${S.emoji} ${S.name} : la vente est ouverte jusqu'à 12h30 !`, blocks: [section(text, button(`🎟️ Jouer (${lottery.PRICE} JP$)`, 'lottery_buy_open', { style: 'primary' })), context(RULES)] };
}

/** DM du résultat à un joueur du jour. */
function buildResultDM(userId, res) {
  const mine = res.tickets.filter((t) => t.userId === userId);
  const lines = mine.map((t) => `🎟️ ${balls(t.numbers, res.numbers)} → *${t.matches} bon${t.matches > 1 ? 's' : ''}*`);
  let end;
  if (res.winner && res.winner.userId === userId) end = `🏆 *TU GAGNES ${lottery.PRIZE} JP$ !* ${res.winner.how === 'jackpot' ? 'Les 5 bons numéros !' : 'Meilleure grille du mois !'} Ils sont sur ton solde. 🎉`;
  else if (res.winner) end = `🏆 La loterie est remportée par <@${res.winner.userId}>. Merci d'avoir joué !`;
  else {
    const st = lottery.status(Date.now());
    end = `Personne n'a les 5 bons numéros. ${st.nextDay ? `Prochain tirage *${dayText(st.nextDay)}* à 12h30${st.isFinal ? ' : la finale, avec forcément un gagnant' : ''}. Tes grilles comptent aussi pour la finale !` : ''}`;
  }
  const text = `${S.emoji} *Tirage du ${dayText(res.day)}* : ${res.numbers.map((n) => `*${n}*`).join(' · ')}\n${lines.join('\n')}\n${end}`;
  return { text: `${S.emoji} Tirage de la loterie : ${res.numbers.join(' · ')}`, blocks: [section(text)] };
}

/** Annonce du gagnant à tous les inscrits. */
function buildWinnerDM(winner) {
  const how = winner.how === 'jackpot'
    ? `avec *les 5 bons numéros* (${winner.numbers.join(' · ')}) !`
    : `avec la *meilleure grille du mois* : ${winner.matches} bon${winner.matches > 1 ? 's' : ''} numéro${winner.matches > 1 ? 's' : ''}${winner.tied > 1 ? ` (tirée au sort parmi ${winner.tied} grilles à égalité)` : ''}.`;
  const text = `🏆 *${S.name} : <@${winner.userId}> remporte ${lottery.PRIZE} JP$* ${how}\nBravo, et merci à tous les joueurs ! ${S.emoji}`;
  return { text: `🏆 ${S.name} : gagnée par un joueur, ${lottery.PRIZE} JP$`, blocks: [section(text), context('_Annonce de l\'équipe Jeanpip, envoyée aux joueurs inscrits._')] };
}

function register(app, ctx) {
  const delayMs = ctx.delayMs ?? 1100;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Envoi à une liste, un message à la fois (~1/s), sans s'arrêter sur un échec. */
  async function sendEach(client, users, msgFor, logger) {
    let first = true;
    let sent = 0;
    for (const u of users) {
      if (ctx.skip(u)) continue;
      if (!first) await sleep(delayMs);
      first = false;
      try { await ctx.sendDM(client, u, msgFor(u)); sent += 1; } catch (e) { logger.error(`❌ Loterie → <@${u}> :`, e.data ? e.data.error : e.message); }
    }
    return sent;
  }

  app.action('lottery_buy_open', async ({ ack, body, client, logger }) => {
    await ack();
    await ctx.openModal(client, body, buildBuyModal(body.user.id), logger);
  });

  app.view('lottery_buy_submit', async ({ ack, body, view, client, logger }) => {
    const userId = body.user.id;
    const v = view.state.values;
    const random = Boolean(v.random && v.random.value.selected_options && v.random.value.selected_options.length);
    const picked = (v.numbers && v.numbers.value.selected_options || []).map((o) => Number(o.value));
    const res = lottery.buy(userId, random ? null : picked);
    if (!res.ok) return ack({ response_action: 'errors', errors: { [res.error === 'invalid' ? 'numbers' : 'numbers']: ERRORS[res.error] || 'Impossible pour le moment.' } });
    await ack();
    logger.info(`🎄 <@${userId}> joue à la loterie : ${res.ticket.numbers.join(' ')}`);
    const msg = `🎟️ *Grille enregistrée* : ${balls(res.ticket.numbers)}\nTirage à *12h30*. ${res.left > 0 ? `Tu peux encore jouer ${res.left} grille${res.left > 1 ? 's' : ''} aujourd'hui.` : 'Tu as tes 3 grilles pour aujourd\'hui.'} Bonne chance ! 🍀`;
    try { await ctx.sendDM(client, userId, { text: msg.replace(/\*/g, ''), blocks: [section(msg)] }); } catch { /* DM facultatif */ }
    await ctx.refreshHome(client, userId, logger);
  });

  /** ⏰ Toutes les 30 s : ouverture à 11h45, tirage à 12h30 (rattrapé après un redémarrage). */
  async function runTick(client, logger = console, now = Date.now()) {
    const st = lottery.status(now);
    if (st.state === 'open' && lottery.markOpened(st.day, now)) {
      logger.info(`🎄 Loterie : vente ouverte (${st.day}), DM aux inscrits`);
      await sendEach(client, ctx.recipients(), () => buildOpenDM(st), logger);
    }
    for (const day of lottery.dueDraws(now)) {
      const res = lottery.draw(day, now);
      if (!res || res.already) continue;
      logger.info(`🎄 Loterie : tirage du ${day} → ${res.numbers.join(' ')} · ${res.tickets.length} grille(s)${res.winner ? ` · gagnant <@${res.winner.userId}> (${res.winner.how})` : ''}`);
      const players = [...new Set(res.tickets.map((t) => t.userId))];
      await sendEach(client, players, (u) => buildResultDM(u, res), logger);
      if (res.winner) {
        // Le gagnant de la finale peut avoir joué un autre jour : il reçoit aussi son DM
        if (!players.includes(res.winner.userId)) await sendEach(client, [res.winner.userId], (u) => buildResultDM(u, res), logger);
        await sendEach(client, ctx.recipients().filter((u) => u !== res.winner.userId), () => buildWinnerDM(res.winner), logger);
        await ctx.refreshHome(client, res.winner.userId, logger);
      }
    }
  }

  return { runTick };
}

module.exports = { register, buildHomeBlocks, buildBuyModal, buildOpenDM, buildResultDM, buildWinnerDM, ERRORS };
