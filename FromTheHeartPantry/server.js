const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const path = require('path');
const config = require('./config/environments');
const db = require('./services/db');
const queueService = require('./services/queue');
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

app.use(session({
  secret: process.env.SESSION_SECRET || 'from-the-heart-pantry-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    maxAge: 8 * 60 * 60 * 1000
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

async function startServer() {
  try {
    await db.initialize();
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
