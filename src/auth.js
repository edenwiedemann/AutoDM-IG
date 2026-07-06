const bcrypt = require("bcryptjs");

function requireLogin(req, res, next) {
  if (req.session && req.session.loggedIn) return next();
  return res.redirect("/login");
}

// Protecao simples contra tentativas repetidas de login (por processo,
// reseta se o servidor reiniciar — suficiente pra um painel de uso pessoal).
const attempts = new Map(); // ip -> { count, blockedUntil }

function checkRateLimit(ip) {
  const entry = attempts.get(ip);
  if (!entry) return { blocked: false };
  if (entry.blockedUntil && entry.blockedUntil > Date.now()) {
    return { blocked: true, retryAfterMs: entry.blockedUntil - Date.now() };
  }
  return { blocked: false };
}

function registerFailedAttempt(ip) {
  const entry = attempts.get(ip) || { count: 0 };
  entry.count += 1;
  if (entry.count >= 5) {
    entry.blockedUntil = Date.now() + 5 * 60 * 1000; // 5 min de bloqueio
    entry.count = 0;
  }
  attempts.set(ip, entry);
}

function clearAttempts(ip) {
  attempts.delete(ip);
}

async function verifyPassword(plain, hash) {
  if (!hash) return false;
  return bcrypt.compare(plain, hash);
}

module.exports = {
  requireLogin,
  checkRateLimit,
  registerFailedAttempt,
  clearAttempts,
  verifyPassword,
};
