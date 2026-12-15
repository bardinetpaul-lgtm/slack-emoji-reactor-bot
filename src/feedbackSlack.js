// ═══════════════════════════════════════════════════════════
//  💬 AVIS DES JOUEURS ↔ SLACK (v4.8) — règles et stockage : src/feedback.js
//    • Accueil (tout le monde) : bouton « 💬 Donner mon avis »
//    • Fenêtre : note 1-5, ce que j'aime, ce qui m'aide moins à jouer, anonyme
//    • Accueil admin : moyenne, derniers avis, bouton « 🔎 Tous les avis »
//  Constructeurs (build*) purs → testés par scripts/test-feedback.js.
// ═══════════════════════════════════════════════════════════

const feedback = require('./feedback');

const plain = (text) => ({ type: 'plain_text', text, emoji: true });
const section = (text, accessory) => ({ type: 'section', text: { type: 'mrkdwn', text }, ...(accessory ? { accessory } : {}) });
const context = (text) => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] });
const button = (text, actionId, extra = {}) => ({ type: 'button', text: plain(text), action_id: actionId, ...extra });

// Texte saisi par un joueur : `&`, `<` et `>` échappés → jamais de fausse mention (<@admin>, <!channel>) ni de faux lien
const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const quote = (text) => esc(text).split('\n').map((l) => `> ${l}`).join('\n');
const short = (text, n = 600) => { const t = String(text).trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const day = (ms) => new Date(ms).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
const stars = (n) => '⭐'.repeat(n);
const RATINGS = { 1: 'Bof', 2: 'Moyen', 3: 'Correct', 4: 'Bien', 5: 'Super' };

const ERRORS = {
  rating: 'Choisis une note de 1 à 5.',
  empty: `Écris au moins quelques mots (${feedback.MIN_TEXT} caractères) dans l'une des deux cases.`,
  limit: `Tu as déjà donné ${feedback.DAILY_MAX} avis aujourd'hui, merci ! Reviens demain.`,
};

/** Bloc de l'Accueil, pour tout le monde. */
function buildHomeBlocks() {
  return [section(
    `💬 *Ton avis compte !* Dis-nous ce que tu aimes dans Jeanpip et ce qui te donne moins envie de jouer. *+${feedback.REWARD} JP$* de remerciement (une fois par semaine).`,
    button('💬 Donner mon avis', 'avis_open'),
  )];
}

/** Panneau admin : moyenne et derniers avis. */
function buildAdminBlocks(now = Date.now()) {
  const s = feedback.stats(now);
  const head = s.total
    ? `💬 *Avis des joueurs* — ${s.total} avis, moyenne *${s.avg}/5* · 7 derniers jours : ${s.week} avis${s.weekAvg ? `, moyenne ${s.weekAvg}/5` : ''}`
    : '💬 *Avis des joueurs* — aucun avis pour le moment';
  const blocks = [section(head, s.total ? button('🔎 Tous les avis', 'avis_list_open') : undefined)];
  for (const it of feedback.list(3)) {
    const text = [it.likes && `👍 ${esc(short(it.likes, 140))}`, it.improve && `🔧 ${esc(short(it.improve, 140))}`].filter(Boolean).join(' · ');
    blocks.push(context(`${stars(it.rating)} ${feedback.authorLabel(it)} · ${day(it.at)} — ${text.replace(/\s+/g, ' ')}`));
  }
  return blocks;
}

/** Fenêtre « Donner mon avis ». */
function buildModal() {
  return {
    type: 'modal',
    callback_id: 'avis_submit',
    title: plain('Ton avis sur Jeanpip'),
    submit: plain('💬 Envoyer'),
    close: plain('Annuler'),
    blocks: [
      section(`Merci ! Chaque avis est lu. *+${feedback.REWARD} JP$* de remerciement, une fois par semaine.`),
      {
        type: 'input', block_id: 'rating', label: plain('Ta note globale'),
        element: { type: 'radio_buttons', action_id: 'value', options: [5, 4, 3, 2, 1].map((n) => ({ text: plain(`${stars(n)} ${RATINGS[n]}`), value: String(n) })) },
      },
      {
        type: 'input', block_id: 'likes', optional: true, label: plain('Ce que tu aimes'),
        element: { type: 'plain_text_input', action_id: 'value', multiline: true, max_length: feedback.TEXT_MAX, placeholder: plain('Une fonction, un moment, une carte…') },
      },
      {
        type: 'input', block_id: 'improve', optional: true, label: plain('Ce qui te donne moins envie de jouer, ou ce qui manque'),
        element: { type: 'plain_text_input', action_id: 'value', multiline: true, max_length: feedback.TEXT_MAX, placeholder: plain('Ce qui te gêne, t\'ennuie, ou une idée qui te ferait jouer plus…') },
      },
      {
        type: 'input', block_id: 'anon', optional: true, label: plain('Confidentialité'),
        element: { type: 'checkboxes', action_id: 'value', options: [{ text: plain('🕶️ Rester anonyme (mon nom ne sera pas affiché)'), value: 'anon' }] },
      },
    ],
  };
}

/** Fenêtre admin : les 20 derniers avis. */
function buildListModal() {
  const items = feedback.list(20);
  const blocks = [];
  for (const it of items) {
    const parts = [`*n° ${it.id}* · ${stars(it.rating)} · ${feedback.authorLabel(it)} · ${day(it.at)}`];
    if (it.likes) parts.push(`👍 *J'aime*\n${quote(short(it.likes))}`);
    if (it.improve) parts.push(`🔧 *À améliorer*\n${quote(short(it.improve))}`);
    blocks.push(section(parts.join('\n')), { type: 'divider' });
  }
  if (!blocks.length) blocks.push(section('_Aucun avis pour le moment._'));
  else blocks.pop();
  return { type: 'modal', callback_id: 'avis_list', title: plain('Avis des joueurs'), close: plain('Fermer'), blocks };
}

function register(app, ctx) {
  app.action('avis_open', async ({ ack, body, client, logger }) => {
    await ack();
    await ctx.openModal(client, body, buildModal(), logger);
  });

  app.view('avis_submit', async ({ ack, body, view, client, logger }) => {
    const v = view.state.values;
    const res = feedback.add(body.user.id, {
      rating: v.rating && v.rating.value.selected_option ? v.rating.value.selected_option.value : null,
      likes: v.likes && v.likes.value.value,
      improve: v.improve && v.improve.value.value,
      anonymous: Boolean(v.anon && v.anon.value.selected_options && v.anon.value.selected_options.length),
    });
    if (!res.ok) {
      const field = res.error === 'rating' ? 'rating' : 'improve';
      return ack({ response_action: 'errors', errors: { [field]: ERRORS[res.error] } });
    }
    await ack();
    logger.info(`💬 Avis n° ${res.item.id} (${res.item.rating}/5${res.item.anonymous ? ', anonyme' : ''})`);
    const text = `💬 *Merci pour ton avis !* Il est lu par l'équipe.${res.rewarded ? ` *+${feedback.REWARD} JP$* viennent d'être ajoutés à ton solde.` : ''}`;
    try { await ctx.sendDM(client, body.user.id, { text: text.replace(/\*/g, ''), blocks: [section(text)] }); } catch { /* DM facultatif */ }
    await ctx.refreshHome(client, body.user.id, logger);
  });

  app.action('avis_list_open', async ({ ack, body, client, logger }) => {
    await ack();
    if (!ctx.isAdmin(body.user.id)) return;
    await ctx.openModal(client, body, buildListModal(), logger);
  });
}

module.exports = { register, buildHomeBlocks, buildAdminBlocks, buildModal, buildListModal, ERRORS };
