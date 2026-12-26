const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const path = require('path');
const config = require('./config/environments');
const db = require('./services/db');
const queueService = require('./services/queue');
const OracleSessionStore = require('./services/oracle-session-store');
const { EASTERN_TIMEZONE, getEasternDateString, formatEasternDateTime } = require('./utils/datetime');

const authRoutes = require('./routes/auth');
const pageRoutes = require('./routes/pages');
const apiRoutes = require('./routes/api');

const app = express();
app.set('trust proxy', 1);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

const SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;
const sessionStore = new OracleSessionStore({ ttlMs: SESSION_MAX_AGE_MS });

app.use(session({
  store: sessionStore,
  secret: process.env.SESSION_SECRET || 'from-the-heart-pantry-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: SESSION_MAX_AGE_MS
  }
}));

app.use((req, res, next) => {
  res.locals.env = config.current;
  res.locals.EASTERN_TIMEZONE = EASTERN_TIMEZONE;
  res.locals.getEasternDateString = getEasternDateString;
  res.locals.formatEasternDateTime = formatEasternDateTime;
  next();
});

app.use('/', authRoutes);
app.use('/', pageRoutes);
app.use('/api', apiRoutes);

app.use((err, req, res, _next) => {
  console.error('[EXPRESS ERROR]', err.stack || err.message || err);
  if (res.headersSent) return;
  if ((req.originalUrl || req.path || '').startsWith('/api/')) {
    return res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
  }
  res.status(err.status || 500).send('Internal server error');
});

process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED REJECTION]', reason);
});

async function startServer() {
  try {
    await db.initialize();
    try {
      const removed = await sessionStore.cleanupExpired();
      if (removed > 0) {
        console.log(`[SESSION] Cleaned up ${removed} expired session(s).`);
      }
      sessionStore.startCleanup();
      console.log('[SESSION] Oracle session store initialized.');
    } catch (sessionErr) {
      console.warn('[SESSION] Initial cleanup skipped (ensure USER_SESSIONS table exists):', sessionErr.message);
    }
    try {
      await queueService.reloadQueue();
      console.log('[QUEUE] Initial queue cache loaded from database.');
    } catch (queueErr) {
      console.warn('[QUEUE] Initial queue cache load skipped (will retry on demand):', queueErr.message);
    }
    app.listen(config.current.port, () => {
      console.log(`[SERVER] ${config.current.label} running on http://localhost:${config.current.port} (${config.current.subdomain})`);
    });
  } catch (err) {
    console.error('[FATAL] Failed to start server:', err);
    process.exit(1);
  }
}

startServer();
