const express = require('express');
const router = express.Router();
const db = require('../services/db');
const { requireAuth, requireGroup } = require('../middleware/auth');
const { getEasternDateString } = require('../utils/datetime');

router.get('/', (req, res) => res.redirect('/home'));

router.get('/home', requireAuth, (req, res) => {
  res.render('home', { user: req.session.user, error: null });
});

router.get('/database-status', requireAuth, requireGroup('Database_Administrator'), async (req, res) => {
  const tsResult = await db.execute(`
    SELECT
      tablespace_name,
      ROUND(used_space * 8192 / 1024 / 1024, 2) AS used_mb,
      ROUND(tablespace_size * 8192 / 1024 / 1024, 2) AS total_mb,
      ROUND((tablespace_size - used_space) * 8192 / 1024 / 1024, 2) AS free_mb,
      ROUND(used_percent, 2) AS used_percent
    FROM dba_tablespace_usage_metrics
    WHERE tablespace_name = 'DATA'
  `);
  res.render('db-status', {
    user: req.session.user,
    tablespace: tsResult.rows[0] || { TABLESPACE_NAME: 'DATA', USED_MB: 0, TOTAL_MB: 0, FREE_MB: 0, USED_PERCENT: 0 }
  });
});

router.get('/clients', requireAuth, requireGroup('Client_List', 'Client_List_Administrator'), async (req, res) => {
  const isAdmin = req.session.user.groups.includes('Client_List_Administrator');
  const races = await db.execute(`SELECT race_code, race FROM races ORDER BY race_code`);
  res.render('clients', {
    user: req.session.user,
    isAdmin,
    races: races.rows
  });
});

router.get('/assistance', requireAuth, requireGroup('Assistance_Provided'), async (req, res) => {
  const types = await db.execute(`SELECT assistance_code, assistance FROM assistance_types ORDER BY assistance_code`);
  res.render('assistance', {
    user: req.session.user,
    assistanceTypes: types.rows
  });
});

router.get('/distributions', requireAuth, requireGroup('Distributor'), async (req, res) => {
  const today = getEasternDateString();
  res.render('distributions', {
    user: req.session.user,
    today
  });
});

router.get('/items', requireAuth, requireGroup('Items'), async (req, res) => {
  res.render('items', { user: req.session.user });
});

router.get('/item-categories', requireAuth, requireGroup('Items'), async (req, res) => {
  res.render('item-categories', { user: req.session.user });
});

router.get('/reports', requireAuth, requireGroup('Reports'), async (req, res) => {
  const result = await db.execute(`
    SELECT
      TO_CHAR(d.distribution_date, 'YYYY-MM-DD') AS dist_date,
      d.distribution_date,
      d.client_number,
      c.first_name || ' ' || c.last_name AS client_name,
      d.item_code,
      i.item,
      i.shelf
    FROM distributions d
    JOIN clients c ON d.client_number = c.client_number
    JOIN items i ON d.item_code = i.item_code
    WHERE d.distribution_date >= TRUNC(SYSDATE) - 28
    ORDER BY d.distribution_date DESC, c.last_name ASC, i.sequence ASC
  `);
  res.render('reports', {
    user: req.session.user,
    rows: result.rows
  });
});

router.get('/users', requireAuth, requireGroup('Manage_User'), (req, res) => {
  res.render('users', { user: req.session.user });
});

router.get('/checkin', requireAuth, requireGroup('Checkin_Clients'), (req, res) => {
  const today = getEasternDateString();
  res.render('checkin', { user: req.session.user, today });
});

router.get('/status', (req, res) => {
  res.render('status', {
    user: req.session?.user || null,
    isAuthenticated: Boolean(req.session?.user)
  });
});

module.exports = router;
