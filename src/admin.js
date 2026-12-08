// ═══════════════════════════════════════════════════════════
//  👑 MODULE ADMIN
//  Logique des actions admin, partagée entre les commandes slash
//  (/jeanpip-give, /jeanpip-give-credits, /jeanpip-addmedia, /jeanpip-auto)
//  et le panneau « 👑 Admin » de l'onglet Accueil.
//
//  Chaque action fait le travail (+ notifie la personne ciblée si besoin)
//  et renvoie { ok, error?, text, blocks? } : c'est l'APPELANT qui décide
//  comment répondre à l'admin (DM pour une commande, erreur dans la modale
//  ou DM de confirmation pour l'Accueil).
// ═══════════════════════════════════════════════════════════

const scores = require('./scores');
const credits = require('./credits');
const targets = require('./targets');
const { addMedia, removeMedia, getRarityInfo } = require('./media');
const { buildMediaBlocks } = require('./blocks');
const { describeText: describeCharacter } = require('./game/characters');

// 🎨 Crédits offerts à l'auteur d'un média, selon sa rareté
// 🎨 v4.5 : récompense des auteurs réglable par un admin (src/settings.js, getAuthorRewards)
const settings = require('./settings');

/** Formate un nombre de crédits à la française (12.5 → « 12,5 »). */
function formatCredits(n) {
  return String(n).replace('.', ',');
}

/** Bloc section mrkdwn simple. */
function section(text) {
  return { type: 'section', text: { type: 'mrkdwn', text } };
}

/**
 * @param {Object} deps
 * @param {Function} deps.safeSendDM - (client, userId, message, logger) → bool
 * @param {Function} deps.isBot      - (client, userId) → bool
 * @param {string}   deps.targetEmoji
 */
function createAdminActions({ safeSendDM, isBot, targetEmoji }) {
  // ─────────────────────────────────────────────
  // 🎁 Offrir un Raid gratuit (v3.4 : l'Attaque est devenue le Raid)
  // ─────────────────────────────────────────────
  async function giveAttack(client, adminId, targetId, logger) {
    if (await isBot(client, targetId)) {
      return { ok: false, error: 'bot', text: `🤖 *Impossible de créditer un bot.*` };
    }

    if (!scores.giveAttack(targetId)) {
      logger.info(`ℹ️ <@${targetId}> avait déjà une attaque, give ignoré`);
      return { ok: false, error: 'already', text: `ℹ️ *<@${targetId}> a déjà un Raid gratuit disponible.*\nRien à faire.` };
    }

    await safeSendDM(client, targetId, {
      text: `🎁 On t'a offert un Raid gratuit !`,
      blocks: [section(`🎁 *On t'a offert un Raid gratuit !* :${targetEmoji}:\n\nUn admin vient de te créditer un Raid Jeanpip 🎉\n\n*Comment le lancer :*\nClique sur ⚔️ dans l'onglet *Accueil* du bot (ou tape \`/jeanpip-attack\`), choisis jusqu'à 5 cibles et ton style secret. Celles qui ne devinent pas ta tactique te donnent une carte !\n\n⚠️ _Les raids se lancent en semaine, de 9h à 17h40. Ton raid gratuit est perdu dimanche à 20h s'il n'a pas servi._`)],
    }, logger);

    logger.info(`🎁 <@${adminId}> a offert un raid gratuit à <@${targetId}>`);
    return { ok: true, text: `✅ *Raid gratuit offert à <@${targetId}> !*\nLa personne a été notifiée.` };
  }

  // ─────────────────────────────────────────────
  // 💳 Ajouter (montant > 0, notifie) ou retirer (montant < 0, sans notif)
  //    des crédits. Arrondi au demi-crédit.
  // ─────────────────────────────────────────────
  async function adjustCredits(client, adminId, targetId, rawAmount, logger) {
    const amount = Math.round(Number(rawAmount) * 2) / 2;
    if (!Number.isFinite(amount) || amount === 0) {
      return { ok: false, error: 'amount', text: `❓ *Montant invalide.* Il doit être non nul (demi-JP$ acceptés, ex. \`2,5\` ou \`-10\`).` };
    }

    if (await isBot(client, targetId)) {
      return { ok: false, error: 'bot', text: `🤖 *Impossible de créditer un bot.*` };
    }

    if (amount > 0) {
      // ➕ Cadeau : on ajoute et on notifie la personne
      const newBalance = credits.addCredit(targetId, amount, { source: 'admin_gift', ref: adminId });

      await safeSendDM(client, targetId, {
        text: `🎁 Un admin t'a offert ${formatCredits(amount)} JP$ !`,
        blocks: [section(`🎁 *Un admin t'a offert ${formatCredits(amount)} JP$ !* 💰\n\nNouveau solde : *${formatCredits(newBalance)}* JP$\n\nDépense-les avec \`/jeanpip-booster\` ou depuis l'onglet *Accueil* du bot ! 🎁`)],
      }, logger);

      logger.info(`💳 <@${adminId}> a crédité +${amount} à <@${targetId}> (solde ${newBalance})`);
      return { ok: true, text: `✅ *${formatCredits(amount)} JP$ offert(s) à <@${targetId}>.*\nNouveau solde de la personne : *${formatCredits(newBalance)}*.` };
    }

    // ➖ Correction : on retire (solde jamais négatif), sans notifier la personne
    const before = credits.getBalance(targetId);
    const newBalance = credits.setBalance(targetId, before + amount, { source: 'admin_adjust', ref: adminId }); // amount négatif
    const removed = before - newBalance;

    logger.info(`💳 <@${adminId}> a corrigé <@${targetId}> : ${before} → ${newBalance}`);
    return { ok: true, text: `✅ *Correction appliquée à <@${targetId}>.*\nAncien solde : *${formatCredits(before)}* → nouveau solde : *${formatCredits(newBalance)}* (retiré : ${formatCredits(removed)}).\n\n_La personne n'a pas été notifiée._` };
  }

  // ─────────────────────────────────────────────
  // 🖼️ Ajouter un média à la banque (rareté déjà normalisée)
  //    `authorId` (optionnel, jamais un bot : à vérifier AVANT) = la personne
  //    qui a fourni l'image : elle est créditée de settings.getAuthorRewards()[rareté].
  //    Synchrone (utilisable avant l'ack d'une modale) : le DM à l'auteur
  //    se fait ensuite avec notifyMediaAuthor().
  //    Renvoie un aperçu du média dans `blocks`.
  // ─────────────────────────────────────────────
  function addMediaToBank(adminId, { url, rarity, title, authorId }, logger) {
    const result = addMedia({ url, rarity, title, author: authorId });

    if (!result.ok) {
      const reason = {
        url_invalide: 'Le lien est invalide (il doit commencer par http:// ou https://).',
        rarete_invalide: 'La rareté est invalide.',
        ecriture: `Erreur d'écriture du fichier${result.detail ? ` : ${result.detail}` : ''}.`,
      }[result.error] || 'Erreur inconnue.';
      return { ok: false, error: result.error, text: `❌ *Impossible d'ajouter le média.*\n${reason}` };
    }

    const info = getRarityInfo(rarity);
    logger.info(`🖼️ <@${adminId}> a ajouté un média ${rarity} (${result.media.type}) : ${url}${authorId ? ` — auteur <@${authorId}>` : ''}`);

    // 🎨 Récompense de l'auteur
    let author = null;
    let authorLine = '';
    if (authorId) {
      const reward = settings.getAuthorRewards()[rarity];
      const newBalance = credits.addCredit(authorId, reward, { source: 'media_author', item: rarity, ref: url });
      author = { id: authorId, reward, newBalance };
      logger.info(`🎨 <@${authorId}> a reçu +${reward} pour son média ${rarity} (solde ${newBalance})`);
      authorLine = `\n🎨 Attribué à <@${authorId}> : *+${formatCredits(reward)} JP$* (nouveau solde : *${formatCredits(newBalance)}*). La personne a été notifiée.`;
    }

    const text = `✅ *Média ajouté à la banque !*\n\n🔢 Numéro attribué : *Surprise #${result.number}*\n${info.emoji} Rareté : *${info.label}* · Type : *${result.media.type}*\n📊 Il y a maintenant *${result.count}* média(s) en ${info.label}.${authorLine}\n⚔️ Son personnage d'Arène est né : ${describeCharacter(result.media)}\n\n👇 Aperçu :`;

    return {
      ok: true,
      text,
      blocks: [
        section(text),
        ...buildMediaBlocks({ headerText: `🖼️ *Nouveau Jeanpip ${info.label}*`, media: result.media }),
      ],
      media: result.media,
      number: result.number,
      author,
    };
  }

  /** 🎨 DM à l'auteur d'un média ajouté (résultat ok de addMediaToBank). Ne fait rien sans auteur. */
  async function notifyMediaAuthor(client, result, logger) {
    if (!result.ok || !result.author) return;
    const { id, reward, newBalance } = result.author;
    const info = getRarityInfo(result.media.rarity);

    await safeSendDM(client, id, {
      text: `🎨 Ton image est entrée dans la banque JeanPip : +${formatCredits(reward)} JP$ !`,
      blocks: [
        section(`🎨 *Ton image est entrée dans la banque JeanPip !* :${targetEmoji}:\n\nMerci pour ta contribution 🙏 Elle a été ajoutée en ${info.emoji} *${info.label}* (*Surprise #${result.number}*).\n\n💰 *+${formatCredits(reward)} JP$* — nouveau solde : *${formatCredits(newBalance)}*\n\nDépense-les avec \`/jeanpip-booster\` ou depuis l'onglet *Accueil* du bot ! 🎁`),
        ...buildMediaBlocks({ headerText: `🖼️ *Ta carte ${info.label}*`, media: result.media }),
      ],
    }, logger);
  }

  // ─────────────────────────────────────────────
  // 🗑️ Retirer un média ajouté en live (« Surprise #number »)
  //    Il ne sort plus au tirage. Ceux qui l'ont déjà le gardent
  //    (classeur : « Hors série ») et son numéro n'est jamais réattribué.
  //    Les crédits déjà versés à l'auteur ne sont PAS repris.
  // ─────────────────────────────────────────────
  function removeMediaFromBank(adminId, number, logger) {
    const result = removeMedia(number);
    if (!result.ok) {
      const reason = {
        introuvable: `Le média Surprise #${number} n'est pas (ou plus) dans la banque.`,
        ecriture: `Erreur d'écriture du fichier${result.detail ? ` : ${result.detail}` : ''}.`,
      }[result.error] || 'Erreur inconnue.';
      return { ok: false, error: result.error, text: `❌ *Impossible de retirer le média.*\n${reason}` };
    }

    const { media } = result;
    const info = getRarityInfo(media.rarity);
    logger.info(`🗑️ <@${adminId}> a retiré le média #${number} (${media.rarity}) : ${media.url}`);

    const authorLine = media.author
      ? `\n🎨 Les JP$ versés à <@${media.author}> pour cette carte ne sont pas repris (utilise *💳 JP$ ±* si besoin).`
      : '';
    const text = `🗑️ *Média retiré de la banque : ${media.title}*\n\n${info.emoji} Il ne sortira plus au tirage — il reste *${result.count}* média(s) en ${info.label}.\n📒 Ceux qui l'ont déjà le gardent (rangé en « Hors série » du classeur). Son numéro ne sera pas réattribué.${authorLine}`;

    return {
      ok: true,
      text,
      blocks: [
        section(text),
        ...buildMediaBlocks({ headerText: `🗑️ *Média retiré*`, media }),
      ],
      media,
    };
  }

  // ─────────────────────────────────────────────
  // 🎪 Cibles auto-react
  // ─────────────────────────────────────────────
  function addAutoTarget(adminId, targetId, logger) {
    const res = targets.addTarget(targetId);
    logger.info(`🎪 add <@${targetId}> par <@${adminId}> → ${res}`);
    return {
      ok: res === 'added',
      error: res === 'added' ? undefined : res,
      text: {
        added: `✅ <@${targetId}> est maintenant une cible auto-react ! :${targetEmoji}:`,
        already: `ℹ️ <@${targetId}> est déjà une cible auto-react.`,
        env: `ℹ️ <@${targetId}> est déjà défini comme cible fixe dans le .env.`,
      }[res],
    };
  }

  function removeAutoTarget(adminId, targetId, logger) {
    const res = targets.removeTarget(targetId);
    logger.info(`🎪 remove <@${targetId}> par <@${adminId}> → ${res}`);
    return {
      ok: res === 'removed',
      error: res === 'removed' ? undefined : res,
      text: {
        removed: `✅ <@${targetId}> n'est plus une cible auto-react.`,
        not_found: `ℹ️ <@${targetId}> n'était pas une cible auto-react.`,
        env: `⚠️ <@${targetId}> est une cible fixe du .env, impossible de la retirer en live. Modifie le .env et redémarre le bot.`,
      }[res],
    };
  }

  /** Liste des cibles : [{ id, fixed }] (fixed = définie dans le .env). */
  function listAutoTargets() {
    const envSet = new Set(targets.ENV_TARGETS);
    return targets.getTargets().map((id) => ({ id, fixed: envSet.has(id) }));
  }

  return {
    giveAttack,
    adjustCredits,
    addMediaToBank,
    notifyMediaAuthor,
    removeMediaFromBank,
    addAutoTarget,
    removeAutoTarget,
    listAutoTargets,
  };
}

module.exports = { createAdminActions, formatCredits };
