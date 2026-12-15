#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  🧪 Test v4.8 : avis des joueurs (src/feedback.js, src/feedbackSlack.js)
//
//  Dans une COPIE temporaire, horloge simulée (heure de Paris) :
//    • note 1-5 obligatoire, au moins un texte de 5 caractères
//    • 3 avis par 24 h au maximum
//    • +5 JP$ une seule fois par 7 jours ; rien pendant le week-end
//    • avis anonyme : jamais de nom dans l'Accueil admin, la liste ni le script
//    • Slack (faux client) : bouton dans l'Accueil de tous, panneau réservé aux admins,
//      fenêtre → avis enregistré + DM de remerciement, liste réservée aux admins
//
//  Usage : npx -y -p node@20 node scripts/test-feedback.js
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jeanpip-avis-'));
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'scripts'));
fs.cpSync(path.join(ROOT, 'scripts', 'show-feedback.js'), path.join(TMP, 'scripts', 'show-feedback.js'), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP, 'node_modules'), 'junction');
fs.mkdirSync(path.join(TMP, 'data'));

const RealDate = Date;
let NOW = RealDate.parse('2026-12-16T09:30:00Z');   // mercredi 16/12, 10h30
global.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(NOW); }
  static now() { return NOW; }
};
const at = (day, hhmm) => { NOW = RealDate.parse(`${day}T${hhmm}:00+01:00`); return NOW; };

let failures = 0;
const check = (label, ok) => { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures += 1; };
const flat = (x) => JSON.stringify(x);

(async () => {
  const req = (m) => require(path.join(TMP, 'src', m));
  const feedback = req('feedback.js');
  const fs2 = req('feedbackSlack.js');
  const credits = req('credits.js');

  // ═══ Règles ═══
  check('sans note : refusé', feedback.add('U1', { rating: null, likes: 'très bien le jeu' }).error === 'rating');
  check('note 6 : refusée', feedback.add('U1', { rating: 6, likes: 'très bien le jeu' }).error === 'rating');
  check('note sans texte : refusée', feedback.add('U1', { rating: 4, likes: 'ok', improve: '' }).error === 'empty');
  const b0 = credits.getBalance('U1');
  const a1 = feedback.add('U1', { rating: 4, likes: 'La ville est sympa', improve: 'Trop de notifications' }, NOW);
  check('avis valide : enregistré, +5 JP$', a1.ok && a1.rewarded && credits.getBalance('U1') === b0 + 5);
  const a2 = feedback.add('U1', { rating: 5, likes: 'Les boosters' }, NOW);
  check('2e avis le même jour : accepté mais pas de 2e remerciement', a2.ok && !a2.rewarded && credits.getBalance('U1') === b0 + 5);
  feedback.add('U1', { rating: 3, likes: 'encore un avis' }, NOW);
  check('4e avis en 24 h : refusé', feedback.add('U1', { rating: 3, likes: 'et un de plus' }, NOW).error === 'limit');
  at('2026-12-24', '10:30');   // 8 jours plus tard (jeudi)
  const a3 = feedback.add('U1', { rating: 5, improve: 'Plus de défis svp' }, NOW);
  check('8 jours plus tard : remerciement de nouveau possible', a3.ok && a3.rewarded);
  at('2026-12-26', '10:30');   // samedi
  const bw = credits.getBalance('U2');
  const a4 = feedback.add('U2', { rating: 2, improve: 'Je n\'ai plus envie de jouer' }, NOW);
  check('week-end : avis accepté, aucun JP$', a4.ok && !a4.rewarded && credits.getBalance('U2') === bw);
  const a5 = feedback.add('U3', { rating: 1, improve: 'Trop de spam de messages', anonymous: true }, NOW);
  check('avis anonyme : enregistré', a5.ok && a5.item.anonymous);
  const st = feedback.stats(NOW);
  check('statistiques : 6 avis, moyenne 3,3', st.total === 6 && st.avg === 3.3);

  // ═══ Slack ═══
  const home = flat(fs2.buildHomeBlocks());
  check('Accueil joueur : bouton « Donner mon avis »', /avis_open/.test(home) && /\+5 JP\$/.test(home));
  const admin = flat(fs2.buildAdminBlocks(NOW));
  check('Accueil admin : moyenne et bouton « Tous les avis »', /moyenne \*3\.3\/5\*/.test(admin) && /avis_list_open/.test(admin));
  check('avis anonyme : aucun nom (U3) dans l\'Accueil admin ni la liste', !/U3/.test(admin) && !/U3/.test(flat(fs2.buildListModal())) && /Anonyme/.test(admin));
  check('liste : avis non anonymes avec le nom', /<@U1>/.test(flat(fs2.buildListModal())));
  // Sécurité : le texte d'un joueur ne doit jamais devenir une vraie mention ou un vrai lien
  feedback.add('U6', { rating: 3, likes: 'Salut <@UADMIN> <!channel> <https://exemple.test|clique> & co', improve: '> citation <!here>' }, NOW);
  const adminSpoof = flat(fs2.buildAdminBlocks(NOW)) + flat(fs2.buildListModal());
  check('texte d\'un joueur échappé : pas de fausse mention ni de faux lien', !/<@UADMIN>/.test(adminSpoof) && !/<!channel>|<!here>/.test(adminSpoof) && !/<https:/.test(adminSpoof) && /&lt;@UADMIN&gt;/.test(adminSpoof) && /&amp; co/.test(adminSpoof));
  const modal = fs2.buildModal();
  check('fenêtre : note 5 choix, 2 textes, anonymat', modal.blocks.filter((b) => b.type === 'input').length === 4 && flat(modal).includes('radio_buttons'));

  // Handlers avec un faux app
  const handlers = { action: {}, view: {} };
  const fakeApp = { action: (id, fn) => { handlers.action[id] = fn; }, view: (id, fn) => { handlers.view[id] = fn; } };
  const dms = [];
  const opened = [];
  fs2.register(fakeApp, {
    isAdmin: (u) => u === 'UADMIN',
    sendDM: async (c, u, m) => { dms.push({ u, m }); },
    openModal: async (c, b, v) => { opened.push(v); },
    refreshHome: async () => {},
  });
  const log = { info() {} };
  at('2026-12-30', '10:30');
  let ack;
  const submit = async (user, values) => {
    ack = undefined;
    await handlers.view.avis_submit({ ack: async (a) => { ack = a; }, body: { user: { id: user } }, view: { state: { values } }, client: {}, logger: log });
    return ack;
  };
  const vals = (rating, likes, improve, anon) => ({
    rating: { value: { selected_option: rating ? { value: String(rating) } : null } },
    likes: { value: { value: likes } },
    improve: { value: { value: improve } },
    anon: { value: { selected_options: anon ? [{ value: 'anon' }] : [] } },
  });
  check('fenêtre : sans texte → erreur sous le champ', (await submit('U5', vals(4, '', ''))).response_action === 'errors');
  check('fenêtre : avis complet → enregistré + DM de remerciement', !(await submit('U5', vals(4, 'Super jeu', 'Rien', false))) && dms.some((d) => d.u === 'U5' && /Merci pour ton avis/.test(flat(d.m))));
  await handlers.action.avis_list_open({ ack: async () => {}, body: { user: { id: 'U5' } }, client: {}, logger: log });
  check('liste des avis : refusée à un non-admin', opened.length === 0);
  await handlers.action.avis_list_open({ ack: async () => {}, body: { user: { id: 'UADMIN' } }, client: {}, logger: log });
  check('liste des avis : ouverte pour un admin', opened.length === 1);

  // Script de lecture
  const out = execFileSync(process.execPath, [path.join(TMP, 'scripts', 'show-feedback.js'), '10'], { cwd: TMP }).toString();
  check('script de lecture : statistiques et avis, anonyme sans identifiant', /8 avis/.test(out) && /Anonyme/.test(out) && !/U3/.test(out));

  console.log(failures ? `\n❌ ${failures} échec(s)` : '\n✅ Tout est bon');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.log(e); process.exit(1); });
