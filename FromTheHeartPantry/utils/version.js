const { execFileSync } = require('child_process');
const path = require('path');

function runGit(args, cwd) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch (_) {
    return '';
  }
}

function getAppVersion(envName) {
  const cwd = path.resolve(__dirname, '..');
  const commitId = runGit(['rev-parse', '--short', 'HEAD'], cwd);
  const exactTag = runGit(['describe', '--tags', '--exact-match', 'HEAD'], cwd);
  const nearestTag = exactTag || runGit(['describe', '--tags', '--abbrev=0', 'HEAD'], cwd);

  const isDev = envName === 'development';
  const label = isDev
    ? (commitId || 'unknown')
    : (nearestTag || commitId || 'unknown');

  const title = isDev
    ? (commitId ? `Commit ${commitId}` : 'Version unknown')
    : (commitId || 'Commit unknown');

  return {
    label,
    title,
    tag: nearestTag || null,
    commitId: commitId || null
  };
}

module.exports = { getAppVersion };
