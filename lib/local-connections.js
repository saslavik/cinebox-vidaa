'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { AppError, endpoint, remote, text } = require('./http');
const { localConnectionSlots } = require('./settings');
const { jackettIndexerCount } = require('./sources');

async function findJackettKey(indexerUrl, files) {
  for (const file of files) {
    try {
      const config = JSON.parse(await fs.readFile(file, 'utf8'));
      const indexerKey = text(config?.APIKey ?? config?.apiKey, 129);
      if (!/^[a-z\d_-]{16,128}$/i.test(indexerKey)) continue;
      await jackettIndexerCount({ indexerUrl, indexerKey }, 900);
      return indexerKey;
    } catch (error) {
      if (error instanceof AppError || error instanceof SyntaxError || ['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) continue;
      throw error;
    }
  }
  return '';
}

async function findTorrServer(base) {
  try {
    const version = await remote(endpoint(base, 'echo'), { service: 'TorrServer', type: 'text', timeout: 900, maxBytes: 256 });
    return /^(?:TorrServer )?MatriX\b/i.test(version.trim()) ? base : '';
  } catch (error) {
    if (error instanceof AppError) return '';
    throw error;
  }
}

function createLocalConnections(settings, directory, options = {}) {
  const jackettUrl = options.jackettUrl || 'http://127.0.0.1:9117';
  const torrUrl = options.torrUrl || 'http://127.0.0.1:8090';
  const jackettFiles = [path.join(directory, 'jackett', 'ServerConfig.json')];
  if (process.platform === 'win32' && process.env.ProgramData && path.isAbsolute(process.env.ProgramData)) {
    jackettFiles.push(path.join(process.env.ProgramData, 'Jackett', 'ServerConfig.json'));
  }

  async function connect() {
    const slots = localConnectionSlots(settings.get(), jackettUrl);
    const [jackettKey, detectedTorr] = await Promise.all([
      slots.jackett ? findJackettKey(jackettUrl, jackettFiles) : '',
      slots.torr ? findTorrServer(torrUrl) : ''
    ]);
    if (jackettKey || detectedTorr) await settings.connectLocal({ jackettUrl, jackettKey, torrUrl: detectedTorr });
    return localConnectionSlots(settings.get(), jackettUrl);
  }

  let active;
  return function connectOnce() {
    if (!active) active = connect().finally(() => { active = null; });
    return active;
  };
}

module.exports = { createLocalConnections };
