// secret-env.js: refuse to start when a key in the environment holds a space or a line break.
// Why (2026-12-20, Railway restructure): a key pasted on two lines breaks every request, and Node's fetch then
// throws an error whose message holds the key itself, which our scripts print to the log. Checked at start, the run
// stops with the variable's NAME and never its value. Exit 78 (EX_CONFIG): Railway mails "Deploy Crashed".
// Check: scripts/sync/run_logged.test.js and node scripts/watchdog/db_watchdog.js --selftest.
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PAT)$/;

function badSecrets(env = process.env) {
  return Object.keys(env)
    .filter((k) => SECRET_NAME.test(k) && !k.startsWith('RAILWAY_') && /[\s\x00-\x1f\x7f]/.test(env[k] || ''))
    .sort();
}

function exitOnBadSecrets(env = process.env) {
  const bad = badSecrets(env);
  if (!bad.length) return;
  console.error(`${bad.join(', ')} holds a space or a line break: paste it again on one line. Nothing ran.`);
  process.exit(78);
}

module.exports = { badSecrets, exitOnBadSecrets };
