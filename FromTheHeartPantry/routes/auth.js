const express = require('express');
const router = express.Router();
const idcsService = require('../services/idcs');

router.get('/logon', (req, res) => {
  if (req.session.user) return res.redirect('/home');
  res.render('logon', { error: null });
});

router.post('/logon', async (req, res) => {
  const { username, password } = req.body;
  try {
    const user = await idcsService.authenticateUser(username.trim(), password);
    req.session.user = user;
    req.session.save(() => res.redirect('/home'));
  } catch (err) {
    console.error('[IDCS Auth Error]', err.response?.data || err.message);
    res.render('logon', {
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
