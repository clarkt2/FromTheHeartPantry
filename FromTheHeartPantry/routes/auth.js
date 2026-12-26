const express = require('express');
const router = express.Router();
const idcsService = require('../services/idcs');

// In-memory rate limiter for login attempts (10 attempts per 15 min per IP)
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const loginAttempts = new Map();

function checkLoginRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now >= entry.resetAt) {
    const next = { count: 1, resetAt: now + LOGIN_WINDOW_MS };
    loginAttempts.set(ip, next);
    return { allowed: true };
  }
  entry.count += 1;
  if (entry.count > LOGIN_MAX_ATTEMPTS) {
    return { allowed: false };
  }
  return { allowed: true };
}

function clearLoginRateLimit(ip) {
  loginAttempts.delete(ip);
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of loginAttempts.entries()) {
    if (now >= entry.resetAt) {
      loginAttempts.delete(ip);
    }
  }
}, LOGIN_WINDOW_MS).unref();

router.get('/logon', (req, res) => {
  if (req.session.user) return res.redirect('/home');
  res.render('logon', { error: null });
});

router.post('/logon', async (req, res) => {
  const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
  if (!checkLoginRateLimit(clientIp).allowed) {
    return res.status(429).render('logon', {
      error: 'Too many sign-in attempts. Please wait 15 minutes and try again.'
    });
  }

  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!username || !password) {
    return res.status(400).render('logon', {
      error: 'Please enter both your username and password.'
    });
  }

  try {
    const user = await idcsService.authenticateUser(username, password);
    clearLoginRateLimit(clientIp);
    req.session.regenerate((regenErr) => {
      if (regenErr) {
        console.error('[Session Regenerate Error]', regenErr.message || regenErr);
        return res.status(500).render('logon', {
          error: 'Unable to start your session. Please try again.'
        });
      }
      req.session.user = user;
      req.session.save(() => res.redirect('/home'));
    });
  } catch (err) {
    console.error('[IDCS Auth Error]', err.response?.data || err.message);
    res.status(401).render('logon', {
      error: 'Authentication failed. Please verify your Oracle Identity username and password.'
    });
  }
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/logon');
  });
});

module.exports = router;
