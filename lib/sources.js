'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { AppError, endpoint, remote, text, integer } = require('./http');

const videoPattern = /\.(mp4|m4v|webm|mkv|mov|avi|ts|m2ts|mpg|mpeg|wmv)$/i;
const hashPattern = /^[a-f\d]{40}(?:[a-f\d]{24})?$/i;

function episode(path) {
  const direct = path.match(/(?:^|[^a-z\d])s(\d{1,3})[ ._-]*e(\d{1,4})(?!\d)/i) ||
    path.match(/(?:^|[^\d])(\d{1,3})x(\d{1,4})(?!\d)/i) ||
    path.match(/(?:season|сезон)[ ._-]*(\d+).*?(?:episode|серия)[ ._-]*(\d+)/i);
  if (direct) return { season: Number(direct[1]), episode: Number(direct[2]) };
  const folder = path.match(/(?:^|[/\\])(?:season|сезон|s)[ ._-]*(\d+)(?:[/\\])/i);
  const file = path.split(/[/\\]/).pop().match(/^(?:ep(?:isode)?[ ._-]*)?(\d{1,3})(?=[ ._-]|$)/i);
  return { season: folder && file ? Number(folder[1]) : 0, episode: folder && file ? Number(file[1]) : 0 };
}

function quality(title) {
  const match = title.match(/(?:^|[^\d])(2160|1080|720|576|480)[pi]?(?!\d)/i);
  if (match) return Number(match[1]);
  return /(?:^|[ ._\-])4k(?:$|[ ._\-])/i.test(title) ? 2160 : 0;
}

function magnet(value) {
  return typeof value === 'string' && value.length < 7500 && /^magnet:\?/i.test(value) &&
    new URL(value).searchParams.getAll('xt').some((entry) => /^urn:btih:(?:[a-f\d]{40}|[a-z2-7]{32})$/i.test(entry));
}

async function jackettIndexerCount(config, timeout) {
  const url = endpoint(config.indexerUrl, 'api/v2.0/indexers/all/results/torznab/api', {
    apikey: config.indexerKey, t: 'indexers', configured: true
  });
  const xml = await remote(url, { service: 'Jackett', type: 'text', timeout });
  if (!/<indexers(?=[\s/>])/i.test(xml)) {
    throw new AppError(502, 'Jackett не вернул список настроенных индексаторов. Проверьте адрес и ключ Jackett.');
  }
  return (xml.match(/<indexer(?=[\s/>])/gi) || []).length;
}

function createSources(settings) {
  const releases = new Map();
  const loaded = new Map();
  let openCount = 0;

  function indexerConfig() {
    const config = settings.get();
    if (!config.indexerUrl || !config.indexerKey || config.indexer === 'none') throw new AppError(503, 'Настройте Jackett или Prowlarr на компьютере.');
    return config;
  }

  function torrConfig() {
    const config = settings.get();
    if (!config.torrUrl) throw new AppError(503, 'Укажите адрес TorrServer в настройках на компьютере.');
    return config;
  }

  function torrHeaders(config) {
    if (!config.torrUser) return {};
    return { Authorization: 'Basic ' + Buffer.from(config.torrUser + ':' + config.torrPassword).toString('base64') };
  }

  async function configuredJackett(config) {
    const count = await jackettIndexerCount(config);
    if (!count) {
      throw new AppError(422, 'В Jackett нет настроенных индексаторов. Откройте Jackett, добавьте доступный вам индексатор через Add indexer и запустите Test.');
    }
    return count;
  }

  async function indexerCheck() {
    const config = indexerConfig();
    if (config.indexer === 'jackett') {
      const count = await configuredJackett(config);
      return 'Jackett подключён. Число настроенных индексаторов: ' + count + '.';
    }
    await remote(endpoint(config.indexerUrl, 'api/v1/system/status'), {
      service: 'Prowlarr', timeout: 20000, options: { headers: { 'X-Api-Key': config.indexerKey } }
    });
    return 'Prowlarr подключён.';
  }

  async function search(query, kind) {
    if (query.length < 2) throw new AppError(400, 'Введите не менее двух символов.');
    const config = indexerConfig();
    const jackett = config.indexer === 'jackett';
    const path = jackett ? 'api/v2.0/indexers/all/results' : 'api/v1/search';
    const url = endpoint(config.indexerUrl, path, jackett
      ? { apikey: config.indexerKey, Query: query }
      : { query, type: 'search' });
    if (!jackett) {
      const category = kind === 'tv' ? '5000' : kind === 'movie' ? '2000' : '';
      if (category) url.searchParams.append('categories', category);
      if (config.indexerIds) config.indexerIds.split(',').forEach((id) => url.searchParams.append('indexerIds', id.trim()));
    }
    const result = await remote(url, {
      service: jackett ? 'Jackett' : 'Prowlarr', timeout: 30000, maxBytes: 4_000_000,
      options: { headers: jackett ? {} : { 'X-Api-Key': config.indexerKey } }
    });
    const raw = jackett ? result.Results || result.results : result;
    if (!Array.isArray(raw)) throw new AppError(502, 'Индексатор вернул неожиданный формат результатов.');
    if (jackett && !raw.length) {
      const indexers = result.Indexers || result.indexers || [];
      if (!indexers.length) await configuredJackett(config);
      if (Array.isArray(indexers) && indexers.some((row) => row?.Error || row?.error)) {
        throw new AppError(502, 'Jackett сообщил об ошибке поиска. Нажмите Test у настроенных индексаторов в панели Jackett.');
      }
    }
    const base = new URL(config.indexerUrl);
    const results = [];
    const seen = new Set();
    for (const row of raw) {
      if (results.length >= 200) break;
      const title = text(row.title || row.Title);
      let link = '';
      for (const candidate of [row.MagnetUri, row.magnetUri, row.magnetUrl, row.Link, row.link, row.downloadUrl, row.guid, row.Guid]) {
        if (magnet(candidate)) {
          link = candidate;
          break;
        }
        if (!link && typeof candidate === 'string') {
          try {
            const url = new URL(candidate, base);
            const allowedPath = jackett ? /\/dl\//i : /\/(?:\d+\/download|download)(?:\/|$)/i;
            if (url.origin === base.origin && !url.username && !url.password && allowedPath.test(url.pathname)) link = url.href;
          } catch {
            continue;
          }
        }
      }
      if (!title || !link || seen.has(link)) continue;
      seen.add(link);
      results.push({
        link, title, indexer: text(row.tracker || row.Tracker || row.indexer, 80), quality: quality(title),
        size: Math.max(0, Number(row.size || row.Size) || 0), seeders: Math.max(0, Number(row.seeders || row.Seeders) || 0)
      });
    }
    results.sort((a, b) => b.seeders - a.seeders || b.quality - a.quality);
    return results.slice(0, 90).map(({ link, ...row }) => {
      const id = randomUUID();
      releases.set(id, { link, title: row.title, when: Date.now(), indexerUrl: config.indexerUrl, indexer: config.indexer });
      if (releases.size > 600) releases.delete(releases.keys().next().value);
      return { id, ...row };
    });
  }

  function torrCall(config, payload) {
    return remote(endpoint(config.torrUrl, 'torrents'), {
      service: 'TorrServer', timeout: 10000,
      options: { method: 'POST', headers: { ...torrHeaders(config), 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
    });
  }

  async function loadFiles(config, initial, hash, signal) {
    let status = initial;
    const until = Date.now() + 49000;
    while (!Array.isArray(status?.file_stats) || !status.file_stats.length) {
      if (Date.now() >= until) throw new AppError(504, 'TorrServer не получил список файлов. Проверьте доступность раздачи и попробуйте снова.');
      if (status) await pause(1600, undefined, { signal });
      signal?.throwIfAborted();
      status = await torrCall(config, { action: 'get', hash });
    }
    const files = status.file_stats.filter((file) => videoPattern.test(file.path) && integer(file.id, 1, 200000))
      .slice(0, 500).map((file) => {
        const path = text(file.path, 1000);
        return { id: Number(file.id), name: path.split(/[/\\]/).pop(), size: Number(file.length) || 0, ...episode(path) };
      });
    if (!files.length) throw new AppError(422, 'В раздаче нет видеофайлов.');
    files.sort((a, b) => (a.season || 9999) - (b.season || 9999) || (a.episode || 9999) - (b.episode || 9999) ||
      a.name.localeCompare(b.name, 'ru', { numeric: true }));
    const result = { hash, title: text(status.title || initial?.title) || 'Видео TorrServer', files };
    loaded.set(config.torrUrl + '/' + hash, result);
    if (loaded.size > 60) loaded.delete(loaded.keys().next().value);
    return result;
  }

  async function open(input, signal) {
    if (openCount >= 4) throw new AppError(429, 'Уже загружаются источники. Подождите.');
    openCount++;
    try {
      const config = torrConfig();
      let link = text(input.magnet, 7500);
      let title = text(input.title);
      let result;
      const category = input.kind === 'tv' ? 'tv' : 'movie';
      if (input.release) {
        const release = releases.get(input.release);
        if (!release || Date.now() - release.when > 30 * 60_000 || release.indexerUrl !== config.indexerUrl || release.indexer !== config.indexer) {
          throw new AppError(410, 'Ссылка поиска устарела. Запустите поиск источников ещё раз.');
        }
        link = release.link;
        title = release.title;
        if (!magnet(link)) {
          const file = await remote(link, { service: 'Индексатор', type: 'binary', allowRedirect: true, maxBytes: 2_000_000 });
          if (file.location && magnet(file.location)) link = file.location;
          else if (Buffer.isBuffer(file) && file.length > 10 && file[0] === 0x64 && file.includes(Buffer.from('4:info'))) {
            const form = new FormData();
            form.set('file', new Blob([file], { type: 'application/x-bittorrent' }), 'release.torrent');
            form.set('save', 'true');
            form.set('title', title);
            form.set('category', category);
            result = await remote(endpoint(config.torrUrl, 'torrent/upload'), {
              service: 'TorrServer', options: { method: 'POST', body: form, headers: torrHeaders(config) }
            });
          } else throw new AppError(502, 'Индексатор не вернул magnet или файл .torrent.');
        }
      }
      if (!result) {
        if (!magnet(link)) throw new AppError(400, 'Введите корректную magnet-ссылку BitTorrent.');
        result = await torrCall(config, { action: 'add', link, title, category, save_to_db: true });
      }
      const hash = text(result.hash).toLowerCase();
      if (!hashPattern.test(hash)) throw new AppError(502, 'TorrServer не вернул идентификатор раздачи.');
      return await loadFiles(config, result, hash, signal);
    } finally {
      openCount--;
    }
  }

  async function session(hash, signal) {
    const config = torrConfig();
    if (!hashPattern.test(hash)) throw new AppError(400, 'Некорректный идентификатор раздачи.');
    return loaded.get(config.torrUrl + '/' + hash) || loadFiles(config, null, hash, signal);
  }

  async function torrentMedia(hash, index) {
    const config = torrConfig();
    const session = loaded.get(config.torrUrl + '/' + hash);
    const file = session?.files.find((item) => item.id === index);
    if (!file) throw new AppError(404, 'Сначала откройте раздачу и выберите файл.');
    const url = endpoint(config.torrUrl, 'stream/' + encodeURIComponent(file.name), { link: hash, index, play: '1' });
    return { url, file, headers: torrHeaders(config) };
  }

  return { search, open, session, torrentMedia, indexerCheck,
    torrCheck() {
      const config = torrConfig();
      return remote(endpoint(config.torrUrl, 'echo'), { service: 'TorrServer', type: 'text', options: { headers: torrHeaders(config) } });
    }
  };
}

module.exports = { createSources, jackettIndexerCount, videoPattern, episode, quality };
