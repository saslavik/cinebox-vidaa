'use strict';

const { spawnSync } = require('node:child_process');

function getBonjourHostname() {
  if (process.platform !== 'darwin') return null;
  const result = spawnSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 1500 });
  if (result.status !== 0) return null;
  const name = result.stdout.trim().toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? name + '.local' : null;
}

module.exports = { getBonjourHostname };
