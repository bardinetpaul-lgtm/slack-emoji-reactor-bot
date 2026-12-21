// ═══════════════════════════════════════════════════════════
//  🐕 SURVEILLANCE DE LA LIAISON SLACK (v4.13)
//  Panne du 19/12 23h45 au 21/12 11h : la liaison « Socket Mode » est tombée
//  et la librairie Slack ne l'a jamais rouverte. Le service restait « actif »
//  mais ne recevait plus rien, sans erreur au journal.
//  Ici : contrôle chaque minute ; 5 minutes de suite sans liaison → on arrête
//  le programme, systemd le relance aussitôt (Restart=always sur la VM).
// ═══════════════════════════════════════════════════════════

const CHECK_MS = 60 * 1000;
const MAX_DOWN = 5;          // contrôles consécutifs sans liaison avant redémarrage

/**
 * isUp() → bool · restart() est appelé une seule fois après MAX_DOWN échecs de suite.
 * → { check() }
 */
function createWatchdog({ isUp, restart, logger = console, maxDown = MAX_DOWN }) {
  let down = 0;
  let fired = false;
  function check() {
    if (fired) return;
    let up = false;
    try { up = Boolean(isUp()); } catch { /* état illisible = pas de liaison */ }
    if (up) {
      if (down) logger.info(`🐕 Liaison Slack revenue après ${down} contrôle(s)`);
      down = 0;
      return;
    }
    down += 1;
    logger.warn(`🐕 Pas de liaison Slack (${down}/${maxDown})`);
    if (down >= maxDown) {
      fired = true;
      logger.error('🐕 Liaison Slack perdue : redémarrage du bot');
      restart();
    }
  }
  return { check };
}

/** Branche la surveillance sur une application Bolt en Socket Mode. */
function watch(app, logger = console) {
  const client = app.receiver && app.receiver.client;
  if (!client) return null;
  const dog = createWatchdog({
    isUp: () => Boolean(client.websocket && client.websocket.isActive()),
    restart: () => process.exit(1),
    logger,
  });
  return setInterval(dog.check, CHECK_MS);
}

module.exports = { createWatchdog, watch, CHECK_MS, MAX_DOWN };
