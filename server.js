'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { AppError, json, objectBody, pipeRemote, endpoint, integer, text } = require('./lib/http');
const { createSettings } = require('./lib/settings');
const { createLocalConnections } = require('./lib/local-connections');
const { createCatalog, picks } = require('./lib/catalog');
const { createSources } = require('./lib/sources');
const { createMedia } = require('./lib/media');
const { getBonjourHostname } = require('./lib/lan');

const bonjourHostname = getBonjourHostname();
const staticDir = path.join(__dirname, 'public');
const routes = new Map([
  ['/', 'cinebox/index.html'], ['/installer', 'index.html'], ['/installer/', 'index.html'],
  ['/index.html', 'index.html'], ['/app', 'app/index.html'], ['/app/', 'app/index.html'],
  ['/app/index.html', 'app/index.html'], ['/app/icon.png', 'app/icon.png'],
  ['/app/demo.js', 'app/demo.js'], ['/installer.js', 'installer.js'], ['/remote.js', 'remote.js'],
  ['/tv.css', 'tv.css'], ['/cinebox/app.css', 'cinebox/app.css'], ['/cinebox/ui.js', 'cinebox/ui.js'],
  ['/cinebox/routes.js', 'cinebox/routes.js'],
  ['/cinebox/app.js', 'cinebox/app.js'], ['/cinebox/player.js', 'cinebox/player.js'],
  ['/cinebox/hero.jpg', 'cinebox/hero.jpg'], ['/cinebox/tmdb.svg', 'cinebox/tmdb.svg']
]);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml'
};

function addresses() {
  return Object.values(os.networkInterfaces()).flat().map((item) => item.address.split('%')[0]);
}

function isLoopback(address) {
  return address === '::1' || address === '127.0.0.1' || address === '::ffff:127.0.0.1';
}

function permittedHost(hostname, additional) {
  return hostname === bonjourHostname ||
    ['localhost', '127.0.0.1', '::1', ...additional, ...addresses()].includes(hostname.replace(/^\[|\]$/g, ''));
}

async function staticFile(request, response, file) {
  const full = path.join(staticDir, file);
  const size = (await fsp.stat(full)).size;
  const extension = path.extname(file);
  response.writeHead(200, {
    'Content-Type': types[extension], 'Content-Length': size,
    'Cache-Control': ['.jpg', '.png', '.svg'].includes(extension) ? 'public, max-age=3600' : 'no-cache'
  });
  if (request.method === 'HEAD') response.end();
  else await pipeline(fs.createReadStream(full), response);
}

async function createServer(options = {}) {
  const dataDir = process.env.CINEBOX_DATA_DIR || path.join(__dirname, '.cinebox');
  const settingsFile = options.settingsFile || path.join(dataDir, 'settings.json');
  const settings = await createSettings(settingsFile);
  const connectLocal = createLocalConnections(settings, path.dirname(settingsFile), options.localServices);
  const sources = createSources(settings);
  const media = await createMedia(options.mediaRoot || process.env.CINEBOX_MEDIA_DIR || path.join(__dirname, 'media'), sources);
  const catalog = createCatalog(settings, options.tmdbBase);
  const additional = (process.env.CINEBOX_ALLOWED_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);

  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const cancellation = new AbortController();
    response.once('close', () => cancellation.abort());
    try {
      const rawHost = request.headers.host;
      const host = new URL('http://' + (rawHost || 'invalid'));
      if (rawHost?.toLowerCase() !== host.host && rawHost?.toLowerCase() !== host.hostname + ':80') {
        throw new AppError(403, 'Откройте приложение по локальному адресу компьютера.');
      }
      if (!permittedHost(host.hostname, additional)) throw new AppError(403, 'Откройте приложение по локальному адресу компьютера.');
      const url = new URL(request.url, host);
      if (url.origin !== host.origin) throw new AppError(400, 'Неверный адрес запроса.');
      const { pathname, searchParams: query } = url;
      const method = request.method;
      const admin = isLoopback(request.socket.remoteAddress) && ['localhost', '127.0.0.1', '[::1]'].includes(host.hostname);
      if (!['GET', 'HEAD', 'POST'].includes(method)) throw new AppError(405, 'Метод не поддерживается.');
      if (method === 'POST' && ((request.headers.origin && request.headers.origin !== host.origin) || request.headers['sec-fetch-site'] === 'cross-site')) {
        throw new AppError(403, 'Запрос должен быть отправлен из Cinebox.');
      }

      const file = routes.get(pathname);
      if (file && method !== 'POST') return await staticFile(request, response, file);
      const art = /^\/art\/(w342|w1280)\/([\w-]+\.(?:jpg|png|webp))$/i.exec(pathname);
      if (art && method !== 'POST') {
        return await pipeRemote(endpoint('https://image.tmdb.org/t/p', art[1] + '/' + art[2]), request, response, {}, { image: true, timeout: 12000 });
      }

      const item = /^\/api\/title\/(movie|tv|collection)\/([1-9]\d{0,9})(?:\/season\/(\d{1,3}))?$/.exec(pathname);
      const torrent = /^\/api\/torrent\/([a-f\d]{40}(?:[a-f\d]{24})?)$/.exec(pathname);
      const stream = /^\/media\/(l|t)\/([a-f\d]{32,64})(?:\/(\d{1,6}))?\/(raw|encode|info|sub\/[vs]\d{1,4})$/.exec(pathname);
      if (stream && method !== 'POST') {
        const [, scope, key, rawIndex, mode] = stream;
        const input = await media.locate(scope, key, integer(rawIndex, 1, 200000));
        if (mode === 'raw') return await media.raw(input, request, response);
        if (mode === 'encode') return await media.encode(input, query, request, response);
        if (mode === 'info') return json(response, 200, await media.info(input));
        const vtt = await media.subtitle(input, mode.slice(4));
        response.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Content-Length': vtt.length, 'Cache-Control': 'no-store' });
        return response.end(method === 'HEAD' ? undefined : vtt);
      }

      if (method === 'GET') {
        switch (pathname) {
          case '/api/settings': return json(response, 200, settings.public(admin, media.capabilities));
          case '/api/home': return json(response, 200, await catalog.home());
          case '/api/browse': return json(response, 200, await catalog.browse(query));
          case '/api/genres': return json(response, 200, await catalog.genres(query.get('kind')));
          case '/api/collections': return json(response, 200, picks);
          case '/api/library': return json(response, 200, await media.library(query.get('refresh') === '1'));
          case '/api/releases': return json(response, 200, await sources.search(text(query.get('q'), 180), query.get('kind')));
          default: break;
        }
        if (torrent) return json(response, 200, await sources.session(torrent[1], cancellation.signal));
        if (item && !item[3]) return json(response, 200, await catalog.details(item[1], Number(item[2])));
        if (item && item[1] === 'tv') return json(response, 200, await catalog.season(Number(item[2]), Number(item[3])));
      }

      if (method === 'POST') {
        if (pathname === '/api/torrent') {
          const body = await objectBody(request);
          return json(response, 200, await sources.open(body, cancellation.signal));
        }
        if (pathname === '/api/settings' || pathname === '/api/test' || pathname === '/api/autoconnect') {
          if (!admin) throw new AppError(403, 'Настройка подключений доступна на компьютере по http://localhost.');
          const body = await objectBody(request);
          if (pathname === '/api/autoconnect') return json(response, 200, await connectLocal());
          if (pathname === '/api/settings') {
            await settings.update(body);
            return json(response, 200, settings.public(true, media.capabilities));
          }
          if (body.service === 'tmdb') await catalog.check();
          else if (body.service === 'indexer') return json(response, 200, { message: await sources.indexerCheck() });
          else if (body.service === 'torr') return json(response, 200, { message: await sources.torrCheck() });
          else throw new AppError(400, 'Неизвестное подключение.');
          return json(response, 200, { message: 'Подключение работает.' });
        }
      }
      throw new AppError(404, 'Страница не найдена.');
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      if (!(error instanceof AppError)) console.error('Cinebox:', error.code || error.name);
      json(response, error.status || 500, { error: error.status ? error.message : 'Ошибка сервера Cinebox.' });
    }
  });
  return server;
}

async function main() {
  const port = integer(process.env.PORT || 8080, 1, 65535);
  const host = process.env.HOST || '0.0.0.0';
  if (!port) throw new Error('PORT должен быть целым числом от 1 до 65535.');
  const server = await createServer();
  server.on('error', (error) => {
    console.error('Cinebox:', error.message);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log('Cinebox работает. Настройки: http://localhost:' + port + '/');
    if (bonjourHostname && host === '0.0.0.0') console.log('Для телевизора: http://' + bonjourHostname + ':' + port + '/');
    const ips = host === '0.0.0.0' ? addresses().filter((ip) => ip.includes('.') && !isLoopback(ip)) : [host];
    for (const ip of new Set(ips)) console.log('Для телевизора: http://' + (ip.includes(':') ? '[' + ip + ']' : ip) + ':' + port + '/');
  });
}

if (require.main === module) main().catch((error) => { console.error('Cinebox:', error.message); process.exitCode = 1; });
module.exports = { createServer };
