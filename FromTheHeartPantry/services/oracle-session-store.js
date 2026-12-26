const session = require('express-session');
const oracledb = require('oracledb');
const db = require('./db');

const DEFAULT_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

class OracleSessionStore extends session.Store {
  constructor(options = {}) {
    super();
    this.ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : DEFAULT_TTL_MS;
    this.cleanupIntervalMs = Number(options.cleanupIntervalMs) > 0
      ? Number(options.cleanupIntervalMs)
      : DEFAULT_CLEANUP_INTERVAL_MS;
    this.cleanupTimer = null;
  }

  getExpirationDate(sess) {
    const cookieExpires = sess?.cookie?.expires;
    if (cookieExpires) {
      const parsed = new Date(cookieExpires);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
    const maxAge = Number(sess?.cookie?.maxAge);
    const ttl = Number.isFinite(maxAge) && maxAge > 0 ? maxAge : this.ttlMs;
    return new Date(Date.now() + ttl);
  }

  startCleanup() {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      this.cleanupExpired().catch(err => {
        console.warn('[SESSION] Cleanup error:', err.message);
      });
    }, this.cleanupIntervalMs);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  stopCleanup() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  async cleanupExpired() {
    const result = await db.execute(
      `DELETE FROM user_sessions WHERE expires_at <= SYSTIMESTAMP`
    );
    return result.rowsAffected || 0;
  }

  get(sid, callback) {
    db.execute(
      `SELECT session_data
       FROM user_sessions
       WHERE sid = :sid
         AND expires_at > SYSTIMESTAMP`,
      { sid },
      { fetchInfo: { SESSION_DATA: { type: oracledb.STRING } } }
    )
      .then(result => {
        const row = result.rows && result.rows[0];
        if (!row || !row.SESSION_DATA) {
          return callback(null, null);
        }
        const parsed = JSON.parse(row.SESSION_DATA);
        return callback(null, parsed);
      })
      .catch(err => callback(err));
  }

  set(sid, sess, callback) {
    const sessionData = JSON.stringify(sess);
    const expiresAt = this.getExpirationDate(sess);

    db.execute(
      `MERGE INTO user_sessions s
       USING DUAL
       ON (s.sid = :sid)
       WHEN MATCHED THEN
         UPDATE SET
           session_data = :session_data,
           expires_at = :expires_at,
           modified_at = SYSTIMESTAMP
       WHEN NOT MATCHED THEN
         INSERT (sid, session_data, expires_at, created_at, modified_at)
         VALUES (:sid, :session_data, :expires_at, SYSTIMESTAMP, SYSTIMESTAMP)`,
      {
        sid,
        session_data: sessionData,
        expires_at: expiresAt
      }
    )
      .then(() => callback(null))
      .catch(err => callback(err));
  }

  destroy(sid, callback) {
    db.execute(
      `DELETE FROM user_sessions WHERE sid = :sid`,
      { sid }
    )
      .then(() => callback(null))
      .catch(err => callback(err));
  }

  touch(sid, sess, callback) {
    const expiresAt = this.getExpirationDate(sess);
    db.execute(
      `UPDATE user_sessions
       SET expires_at = :expires_at,
           modified_at = SYSTIMESTAMP
       WHERE sid = :sid`,
      {
        sid,
        expires_at: expiresAt
      }
    )
      .then(() => callback(null))
      .catch(err => callback(err));
  }
}

module.exports = OracleSessionStore;
