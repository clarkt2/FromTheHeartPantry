const oracledb = require('oracledb');
const path = require('path');
const config = require('../config/environments');

oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
oracledb.autoCommit = true;

let pool;

async function initialize() {
  const walletPath = path.resolve(config.walletDir);
  pool = await oracledb.createPool({
    user: config.current.dbUser,
    password: config.current.dbPassword,
    connectString: config.dbConnectString,
    walletLocation: walletPath,
    walletPassword: config.walletPassword,
    poolMin: 2,
    poolMax: 10,
    poolIncrement: 1
  });
  console.log(`[DB] Connected to Oracle ADB as ${config.current.dbUser} (${config.current.name})`);
}

async function close() {
  if (pool) await pool.close(10);
}

async function execute(sql, binds = [], options = {}) {
  let connection;
  try {
    connection = await pool.getConnection();
    return await connection.execute(sql, binds, options);
  } finally {
    if (connection) {
      await connection.close();
    }
  }
}

async function getConnection() {
  return await pool.getConnection();
}

module.exports = { initialize, close, execute, getConnection };
