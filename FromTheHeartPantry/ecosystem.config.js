module.exports = {
  apps: [
    { name: 'pantry-dev', script: 'server.js', env: { NODE_ENV: 'development' } },
    { name: 'pantry-test', script: 'server.js', env: { NODE_ENV: 'test' } },
    { name: 'pantry-prod', script: 'server.js', env: { NODE_ENV: 'production' } }
  ]
};
