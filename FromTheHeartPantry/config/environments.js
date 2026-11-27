require('dotenv').config();

const env = process.env.NODE_ENV || 'development';

const environments = {
  development: {
    name: 'development',
    label: 'DEVELOPMENT',
    port: 3001,
    subdomain: 'dev.fromtheheartpantry.local',
    dbUser: process.env.DEV_DB_USER || 'FOODPANTYDEV',
    dbPassword: process.env.DEV_DB_PASS,
    badgeColor: '#0284c7'
  },
  test: {
    name: 'test',
    label: 'TEST (BETA)',
    port: 3002,
    subdomain: 'test.fromtheheartpantry.local',
    dbUser: process.env.TEST_DB_USER || 'FOODPANTYTEST',
    dbPassword: process.env.TEST_DB_PASS,
    badgeColor: '#d97706'
  },
  production: {
    name: 'production',
    label: 'PRODUCTION',
    port: 3003,
    subdomain: 'pantry.fromtheheartpantry.local',
    dbUser: process.env.PROD_DB_USER || 'FOODPANTRYPROD',
    dbPassword: process.env.PROD_DB_PASS,
    badgeColor: '#16a34a'
  }
};

module.exports = {
  current: environments[env] || environments.development,
  all: environments,
  dbConnectString: process.env.DB_CONNECT_STRING,
  walletDir: process.env.WALLET_DIR || './wallet',
  walletPassword: process.env.WALLET_PASSWORD,
  idcs: {
    domainUrl: process.env.IDCS_DOMAIN_URL,
    regionalUrl: process.env.IDCS_REGIONAL_URL,
    clientId: process.env.IDCS_CLIENT_ID,
    clientSecret: process.env.IDCS_CLIENT_SECRET
  }
};
