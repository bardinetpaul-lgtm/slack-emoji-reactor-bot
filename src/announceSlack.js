// ═══════════════════════════════════════════════════════════
//  📣 ANNONCES : Slack (v4.5) — règles et stockage : src/announce.js
//  Accueil admin :
//    • « 📣 Envoyer une pub »            → fenêtre (message, image) → aperçu en DM
//    • « 📰 Annoncer la mise à jour »    → aperçu en DM de la note de version en cours
//  L'aperçu porte « 📣 Envoyer à N joueurs » (avec confirmation) et « Annuler » :
//  rien ne part sans ce second clic.
//
//  ctx = {
//    isAdmin(userId) → boolean,
//    sendDM(client, userId, msg) → Promise<{ channel, ts }> (lève une erreur si échec),
//    openModal(client, body, view, logger),
//    recipients() → [userId] (joueurs inscrits),
//    skip(userId) → boolean (en congés : on ne dérange pas),
//    delayMs? (tests : 0),
//  }
// ═══════════════════════════════════════════════════════════

const announce = require('./announce');
const releases = require('./releases');

const plain = (text) => ({ type: 'plain_text', text, emoji: true });
const section = (text) => ({ type: 'section', text: { type: 'mrkdwn', text } });
const context = (text) => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] });

/** « mardi 8/12 à 10h30 », heure de Paris. */
function whenText(ms) {
  const day = new Date(ms).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'numeric' });
  const hour = new Date(ms).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' }).replace(':', 'h');
  return `${day} à ${hour}`;
}

/** 📣 Fenêtre « Envoyer une pub ». */
function buildPubModal() {
  return {
    type: 'modal',
    callback_id: 'admin_pub_submit',
    title: plain('Envoyer une pub'),
    submit: plain('Voir l\'aperçu'),
    close: plain('Annuler'),
    blocks: [
      section('Écris ton annonce. Tu recevras d\'abord un *aperçu en message privé* : rien ne part avant ton clic sur « Envoyer ».'),
      {
        type: 'input', block_id: 'text', label: plain('Message'),
        element: { type: 'plain_text_input', action_id: 'value', multiline: true, max_length: announce.TEXT_MAX, placeholder: plain('Ex : 🎄 Le booster de Noël arrive lundi à 9h !') },
        hint: plain('Mise en forme Slack possible : *gras*, _italique_, liens, emojis.'),
      },
      {
        type: 'input', block_id: 'image', optional: true, label: plain('Image (facultatif)'),
        element: { type: 'url_text_input', action_id: 'value', placeholder: plain('https://…') },
        hint: plain('Lien public d\'une image (Giphy, Imgur…). Un fichier Slack privé ne s\'affichera pas chez les joueurs.'),
      },
    ],
  };
}

/** DM d'aperçu à l'admin, selon l'état de l'annonce. */
function buildPreviewDM(item, { count = 0, alreadySent = null } = {}) {
  const what = item.kind === 'release' ? `l'annonce de la mise à jour v${item.version}` : `la pub n° ${item.id}`;
  const blocks = [section(`👀 *Aperçu de ${what}* : voici ce que recevront les joueurs inscrits.`), { type: 'divider' }];
  blocks.push(...announce.buildMessage(item).blocks.filter((b) => b.type !== 'actions'));
  blocks.push({ type: 'divider' });
  if (item.status === 'draft') {
    if (alreadySent) blocks.push(context(`⚠️ Cette mise à jour a déjà été annoncée le ${whenText(alreadySent.sentAt)} (${alreadySent.sent} joueurs).`));
    blocks.push({
      type: 'actions',
      block_id: `announce_${item.id}`,
      elements: [
        {
          type: 'button', text: plain(`📣 Envoyer à ${count} joueur${count > 1 ? 's' : ''}`), action_id: 'announce_send', value: String(item.id), style: 'primary',
          confirm: { title: plain('Envoyer l\'annonce ?'), text: plain(`Elle part en message privé à ${count} joueur${count > 1 ? 's' : ''} inscrit${count > 1 ? 's' : ''}. On ne peut pas l'annuler ensuite.`), confirm: plain('Envoyer'), deny: plain('Pas encore') },
        },
        { type: 'button', text: plain('✖️ Annuler'), action_id: 'announce_cancel', value: String(item.id) },
      ],
    });
  } else if (item.status === 'sending') {
    blocks.push(context('⏳ *Envoi en cours…* (environ un message par seconde)'));
  } else if (item.status === 'sent') {
    const extra = [item.failed ? `${item.failed} échec${item.failed > 1 ? 's' : ''}` : '', item.skipped ? `${item.skipped} en congés (pas dérangé${item.skipped > 1 ? 's' : ''})` : ''].filter(Boolean).join(' · ');
    blocks.push(context(`✅ *Envoyée* le ${whenText(item.sentAt)} à *${item.sent} joueur${item.sent > 1 ? 's' : ''}*${extra ? ` · ${extra}` : ''}.`));
  } else if (item.status === 'cancelled') {
    blocks.push(context('✖️ *Annulée* : rien n\'a été envoyé.'));
  }
  return { text: `👀 Aperçu de ${what}`, blocks };
}

function register(app, ctx) {
  const delayMs = ctx.delayMs ?? announce.SEND_DELAY_MS;

  async function refreshPreview(client, item, extra) {
    if (!item || !item.preview) return;
    const msg = buildPreviewDM(item, extra);
    try {
      await client.chat.update({ channel: item.preview.channel, ts: item.preview.ts, text: msg.text, blocks: msg.blocks });
    } catch (e) {
      console.error('❌ Annonce (aperçu) :', e.data ? e.data.error : e.message);
    }
  }

  async function sendPreview(client, item, logger) {
    const extra = { count: ctx.recipients().length, alreadySent: item.kind === 'release' ? announce.releaseSent(item.version) : null };
    try {
      const ref = await ctx.sendDM(client, item.createdBy, buildPreviewDM(item, extra));
      announce.update(item.id, (a) => { a.preview = ref ? { channel: ref.channel, ts: ref.ts } : null; });
    } catch (e) {
      logger.error('❌ Annonce : aperçu impossible :', e.data ? e.data.error : e.message);
    }
  }

  app.action('admin_pub_open', async ({ ack, body, client, logger }) => {
    await ack();
    if (!ctx.isAdmin(body.user.id)) return;
    await ctx.openModal(client, body, buildPubModal(), logger);
  });

  app.view('admin_pub_submit', async ({ ack, body, view, client, logger }) => {
    const adminId = body.user.id;
    if (!ctx.isAdmin(adminId)) return ack({ response_action: 'errors', errors: { text: 'Réservé aux admins.' } });
    const values = view.state.values;
    const text = ((values.text && values.text.value.value) || '').trim();
    const imageUrl = ((values.image && values.image.value.value) || '').trim() || null;
    if (!text) return ack({ response_action: 'errors', errors: { text: 'Écris un message.' } });
    if (imageUrl && !/^https:\/\//i.test(imageUrl)) return ack({ response_action: 'errors', errors: { image: 'Le lien doit commencer par https://.' } });
    await ack();
    const item = announce.createDraft({ kind: 'pub', text, imageUrl, createdBy: adminId });
    logger.info(`📣 <@${adminId}> prépare la pub n° ${item.id}`);
    await sendPreview(client, item, logger);
  });

  app.action('admin_release_announce', async ({ ack, body, client, logger }) => {
    await ack();
    const adminId = body.user.id;
    if (!ctx.isAdmin(adminId)) return;
    const item = announce.createDraft({ kind: 'release', version: releases.currentVersion(), createdBy: adminId });
    logger.info(`📰 <@${adminId}> prépare l'annonce de la v${item.version}`);
    await sendPreview(client, item, logger);
  });

  app.action('announce_send', async ({ ack, body, action, client, logger }) => {
    await ack();
    if (!ctx.isAdmin(body.user.id)) return;
    const item = announce.claim(action.value);
    if (!item) return;   // déjà envoyée, en cours ou annulée
    await refreshPreview(client, item);
    const recipients = ctx.recipients();
    logger.info(`📣 Annonce n° ${item.id} : envoi à ${recipients.length} joueur(s) par <@${body.user.id}>`);
    const res = await announce.sendAll(item, recipients, {
      send: (userId, msg) => ctx.sendDM(client, userId, msg),
      skip: ctx.skip,
      delayMs,
    });
    const done = announce.update(item.id, (a) => Object.assign(a, res, { status: 'sent', sentAt: Date.now() }));
    logger.info(`📣 Annonce n° ${item.id} envoyée : ${res.sent} reçus, ${res.failed} échecs, ${res.skipped} en congés`);
    await refreshPreview(client, done);
  });

  app.action('announce_cancel', async ({ ack, body, action, client }) => {
    await ack();
    if (!ctx.isAdmin(body.user.id)) return;
    const item = announce.update(action.value, (a) => {
      if (a.status !== 'draft') return false;
      a.status = 'cancelled';
      return true;
    });
    await refreshPreview(client, item);
  });
}

module.exports = { register, buildPubModal, buildPreviewDM };
