'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { AppError, text } = require('./http');

const defaults = {
  tmdbKey: '', indexer: 'none', indexerUrl: '', indexerKey: '', indexerIds: '',
  torrUrl: '', torrUser: '', torrPassword: ''
};
const secrets = ['tmdbKey', 'indexerKey', 'torrPassword'];

function localConnectionSlots(config, jackettUrl) {
  const localJackett = [jackettUrl, jackettUrl.replace('127.0.0.1', 'localhost')];
  return {
    jackett: !config.indexerKey && !config.indexerIds &&
      (config.indexer === 'none' && !config.indexerUrl ||
        config.indexer === 'jackett' && (!config.indexerUrl || localJackett.includes(config.indexerUrl))),
    torr: !config.torrUrl && !config.torrUser && !config.torrPassword
  };
}

function serviceUrl(value) {
  if (!value) return '';
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AppError(400, 'Адрес сервера должен начинаться с http:// или https://.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new AppError(400, 'Введите базовый HTTP(S)-адрес без ключа, пароля и параметров запроса.');
  }
  return url.href.replace(/\/+$/, '');
}

async function createSettings(file) {
  let current = { ...defaults };
  try {
    current = { ...defaults, ...JSON.parse(await fs.readFile(file, 'utf8')) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  let pending = Promise.resolve();
  function save(build) {
    const result = pending.then(async () => {
      const next = build(current);
      if (!next) return;
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temporary = file + '.tmp';
      await fs.writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
      await fs.rename(temporary, file);
      current = next;
    });
    pending = result.catch(() => {});
    return result;
  }

  return {
    get() {
      return current;
    },
    public(admin, media) {
      const value = { admin, tmdb: Boolean(current.tmdbKey), indexer: current.indexer, torr: Boolean(current.torrUrl), ...media };
      if (admin) {
        for (const key of Object.keys(defaults)) {
          if (secrets.includes(key)) value[key + 'Set'] = Boolean(current[key]);
          else value[key] = current[key];
        }
      }
      return value;
    },
    connectLocal({ jackettUrl, jackettKey, torrUrl }) {
      return save((previous) => {
        const slots = localConnectionSlots(previous, jackettUrl);
        const patch = {};
        if (slots.jackett && jackettKey) {
          patch.indexer = 'jackett';
          patch.indexerUrl = previous.indexerUrl || jackettUrl;
          patch.indexerKey = jackettKey;
        }
        if (slots.torr && torrUrl) patch.torrUrl = torrUrl;
        return Object.keys(patch).length ? { ...previous, ...patch } : null;
      });
    },
    update(body) {
      return save((previous) => {
        const next = { ...previous };
        for (const key of Object.keys(defaults)) {
          if (typeof body[key] !== 'string') continue;
          const value = text(body[key], 2048);
          if (secrets.includes(key) && value === '') continue;
          next[key] = value;
        }
        for (const key of secrets) {
          if (Array.isArray(body.clear) && body.clear.includes(key)) next[key] = '';
        }
        if (!['none', 'jackett', 'prowlarr'].includes(next.indexer)) throw new AppError(400, 'Неизвестный тип индексатора.');
        if (next.indexerIds && !/^\d+(?:\s*,\s*\d+)*$/.test(next.indexerIds)) {
          throw new AppError(400, 'ID индексаторов Prowlarr должны быть числами через запятую.');
        }
        next.indexerUrl = serviceUrl(next.indexerUrl);
        next.torrUrl = serviceUrl(next.torrUrl);
        return next;
      });
    }
  };
}

module.exports = { createSettings, localConnectionSlots };
