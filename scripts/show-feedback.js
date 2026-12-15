#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════
//  💬 Lecture des avis des joueurs (data/feedback.json), en lecture seule.
//  Les avis anonymes n'affichent jamais de nom.
//
//  Usage (sur la VM, dans /root/slack-emoji-reactor-bot) :
//    node scripts/show-feedback.js          → statistiques + 30 derniers avis
//    node scripts/show-feedback.js 100      → les 100 derniers
// ═══════════════════════════════════════════════════════════
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'data', 'feedback.json');
const n = Number(process.argv[2]) || 30;
let data = { items: [] };
try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* aucun avis */ }
const items = Array.isArray(data.items) ? data.items : [];
if (!items.length) { console.log('Aucun avis pour le moment.'); process.exit(0); }

const avg = (xs) => (xs.length ? (xs.reduce((s, x) => s + x.rating, 0) / xs.length).toFixed(1) : '-');
const week = items.filter((x) => Date.now() - x.at < 7 * 864e5);
const byRating = [5, 4, 3, 2, 1].map((r) => `${r}★ : ${items.filter((x) => x.rating === r).length}`).join(' · ');
console.log(`${items.length} avis · moyenne ${avg(items)}/5 · 7 derniers jours : ${week.length} avis (moyenne ${avg(week)}/5)`);
console.log(byRating, '\n');
for (const it of items.slice().reverse().slice(0, n)) {
  const who = it.anonymous ? 'Anonyme' : it.userId;
  console.log(`#${it.id} · ${it.rating}/5 · ${who} · ${new Date(it.at).toISOString().slice(0, 10)}`);
  if (it.likes) console.log(`  👍 ${it.likes.replace(/\s+/g, ' ')}`);
  if (it.improve) console.log(`  🔧 ${it.improve.replace(/\s+/g, ' ')}`);
}
