'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');
const { createServer } = require('../server');
const { episode } = require('../lib/sources');

const hash = '0123456789abcdef0123456789abcdef01234567';
const magnet = 'magnet:?xt=urn:btih:' + hash;
const fixture = { id: 32, title: 'Тестовый фильм', overview: 'Тестовый каталог', poster_path: '/example.jpg', vote_average: 7.45, release_date: '2020-01-01' };

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

function send(response, body) {
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinebox-test-'));
  const mediaRoot = path.join(directory, 'media');
  const settingsFile = path.join(directory, 'settings.json');
  await fs.mkdir(mediaRoot);
  await fs.writeFile(path.join(mediaRoot, 'Сериал.S01E01.mp4'), Buffer.from('0123456789'));
  await fs.writeFile(path.join(mediaRoot, 'Сериал.S01E01.ru.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nПривет!\n');
  const calls = [];
  let jackettConfigured = true;
  let requiredJackettKey;
  const upstream = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://fixture');
    const route = url.pathname;
    calls.push({ method: request.method, url, headers: request.headers });
    const own = 'http://127.0.0.1:' + upstream.address().port;
    if (route.startsWith('/3/')) {
      if (route === '/3/configuration') return send(response, {});
      if (route.includes('/genre/')) return send(response, { genres: [{ id: 16, name: 'Мультфильм' }] });
      if (route.includes('/season/')) return send(response, { episodes: [{ episode_number: 1, name: 'Пилот' }] });
      if (route === '/3/movie/32') return send(response, { ...fixture, belongs_to_collection: { id: 91, name: 'Франшиза' } });
      if (route === '/3/collection/91') return send(response, { id: 91, name: 'Франшиза', parts: [fixture] });
      const kind = route.endsWith('/tv') ? 'tv' : 'movie';
      return send(response, {
        total_pages: 2,
        results: [kind === 'tv' ? { id: 33, name: 'Тестовый сериал', first_air_date: '2024-01-01' } :
          { ...fixture, media_type: 'movie' }]
      });
    }
    if (route === '/api/v2.0/indexers/all/results/torznab/api') {
      if (requiredJackettKey && url.searchParams.get('apikey') !== requiredJackettKey) return response.writeHead(401).end();
      if (url.searchParams.get('t') !== 'indexers' || url.searchParams.get('configured') !== 'true') {
        return response.writeHead(400).end();
      }
      const xml = jackettConfigured ? '<indexers><indexer id="fixture" configured="true" /></indexers>' : '<indexers />';
      return response.writeHead(200, { 'Content-Type': 'application/xml' }).end(xml);
    }
    if (route === '/api/v2.0/indexers/all/results') {
      if (!jackettConfigured) return send(response, { Results: [], Indexers: [] });
      if (url.searchParams.get('Query') === 'missing title') return send(response, { Results: [], Indexers: [{ Name: 'fixture' }] });
      if (url.searchParams.get('Query') === 'failed search') return send(response, { Results: [], Indexers: [{ Name: 'fixture', Error: 'timeout' }] });
      return send(response, { Results: [
        { Title: 'Тестовый фильм 1080p', MagnetUri: magnet, Seeders: 3, Tracker: 'Мой трекер' },
        { Title: 'Тестовый фильм 720p', Link: own + '/dl/fixture?jackett_apikey=secret', Seeders: 1 },
        { Title: 'Недоверенная ссылка', Link: 'http://127.0.0.1:9/dl/fixture' }
      ] });
    }
    if (route === '/api/v1/search') {
      return send(response, [{ title: 'Тестовый H.264 720p', magnetUrl: magnet, seeders: 4, indexer: 'Мой Prowlarr' }]);
    }
    if (route === '/dl/fixture') {
      return response.writeHead(200, { 'Content-Type': 'application/x-bittorrent' }).end('d4:infod4:name7:fixtureee');
    }
    if (route === '/echo') return response.end('TorrServer MatriX');
    if (route === '/torrents' || route === '/torrent/upload') {
      const chunks = [];
      for await (const part of request) chunks.push(part);
      calls[calls.length - 1].body = Buffer.concat(chunks).toString();
      return send(response, {
        hash, title: 'Тестовый торрент', file_stats: [
          { id: 2, path: 'Сериал/S01E02.mp4', length: 1 }, { id: 1, path: 'Сериал/S01E01.mp4', length: 3 },
          { id: 3, path: 'Сериал/credits.txt', length: 12 }
        ]
      });
    }
    if (route.startsWith('/stream/')) {
      return response.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Content-Range': 'bytes 0-2/3', 'Accept-Ranges': 'bytes' }).end('abc');
    }
    response.writeHead(404).end();
  });
  const service = await listen(upstream);
  const server = await createServer({ mediaRoot, settingsFile, tmdbBase: service + '/3',
    localServices: { jackettUrl: service, torrUrl: service } });
  const base = await listen(server);
  t.after(async () => {
    await Promise.all([server, upstream].map((entry) => new Promise((resolve) => {
      entry.close(resolve);
      entry.closeAllConnections();
    })));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const get = (route, options) => fetch(base + route, options);
  const post = (route, body, headers = {}) => get(route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
  });
  return { base, get, post, service, calls, mediaRoot, settingsFile,
    disableJackettIndexers() { jackettConfigured = false; },
    async provisionJackett(key, expected = key) {
      const folder = path.join(directory, 'jackett');
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(path.join(folder, 'ServerConfig.json'), JSON.stringify({ APIKey: key }));
      requiredJackettKey = expected;
    }
  };
}

test('recognizes episode conventions without treating a movie year as an episode', () => {
  assert.deepEqual(episode('Show/S01E03.mp4'), { season: 1, episode: 3 });
  assert.deepEqual(episode('Show/Season 2/08.mp4'), { season: 2, episode: 8 });
  assert.deepEqual(episode('Movie 2024.mp4'), { season: 0, episode: 0 });
});

test('connects a fresh local Jackett and TorrServer without exporting the key', async (t) => {
  const { get, post, service, settingsFile, calls, provisionJackett, disableJackettIndexers } = await setup(t);
  const key = 'a'.repeat(32);
  await provisionJackett('b'.repeat(32), key);
  disableJackettIndexers();
  assert.equal((await post('/api/autoconnect', {}, { Origin: 'http://untrusted.example' })).status, 403);
  assert.equal(calls.length, 0);
  assert.deepEqual(await (await post('/api/autoconnect', {})).json(), { jackett: true, torr: false });
  assert.equal((await (await get('/api/settings')).json()).indexer, 'none');
  await provisionJackett(key);
  assert.deepEqual(await (await post('/api/autoconnect', {})).json(), { jackett: false, torr: false });
  const stored = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
  assert.equal(stored.indexerKey, key);
  assert.equal(stored.indexerUrl, service);
  assert.equal(stored.torrUrl, service);
  assert.doesNotMatch(await (await get('/api/settings')).text(), new RegExp(key));
  assert.equal((await post('/api/test', { service: 'torr' })).status, 200);
  assert.equal((await post('/api/test', { service: 'indexer' })).status, 422);
});

test('keeps manually configured Prowlarr and TorrServer on autoconnect', async (t) => {
  const { post, calls, settingsFile, provisionJackett } = await setup(t);
  const custom = { indexer: 'prowlarr', indexerUrl: 'http://localhost:9696', indexerKey: 'fixture-prowlarr',
    torrUrl: 'http://192.168.1.25:8090', torrUser: 'tester', torrPassword: 'fixture-password' };
  await provisionJackett('a'.repeat(32));
  assert.equal((await post('/api/settings', custom)).status, 200);
  assert.deepEqual(await (await post('/api/autoconnect', {})).json(), { jackett: false, torr: false });
  const stored = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
  for (const [name, value] of Object.entries(custom)) assert.equal(stored[name], value);
  assert.equal(calls.length, 0);
});

test('Cinebox HTTP: settings, catalog, indexers, TorrServer and LAN video', async (t) => {
  const { base, get, post, service, calls, disableJackettIndexers } = await setup(t);
  assert.match(await (await get('/')).text(), /Cinebox/);
  assert.equal((await get('/cinebox/hero.jpg')).headers.get('Content-Type'), 'image/jpeg');
  assert.equal((await get('/.cinebox/settings.json')).status, 404);
  assert.equal((await get('/api/home')).status, 503);
  assert.equal((await post('/api/settings', {}, { Origin: 'http://untrusted.example' })).status, 403);
  const badHost = await new Promise((resolve, reject) => {
    const local = new URL('/api/settings', base);
    http.get(local, { headers: { Host: 'untrusted.example' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(badHost, 403);

  const settings = { tmdbKey: 'a'.repeat(32), indexer: 'jackett', indexerUrl: service, indexerKey: 'secret',
    torrUrl: service, torrUser: 'tester', torrPassword: 'private' };
  const configured = await (await post('/api/settings', settings)).json();
  assert.equal(configured.tmdb, true);
  assert.equal(configured.torrPasswordSet, true);
  assert.equal(configured.torrPassword, undefined);
  assert.equal(configured.indexerKey, undefined);
  assert.equal((await post('/api/test', { service: 'tmdb' })).status, 200);
  assert.equal((await post('/api/test', { service: 'torr' })).status, 200);
  assert.match((await (await post('/api/test', { service: 'indexer' })).json()).message, /индексаторов: 1/);
  assert.deepEqual(await (await get('/api/releases?q=missing+title')).json(), []);
  const searchFailure = await get('/api/releases?q=failed+search');
  assert.equal(searchFailure.status, 502);
  assert.match((await searchFailure.json()).error, /ошибке поиска/);

  const home = await (await get('/api/home')).json();
  assert.equal(home.rows.length, 4);
  const discover = await (await get('/api/browse?section=animation&kind=tv&year=2024&rating=8&genre=35&sort=date.desc')).json();
  assert.equal(discover.items[0].kind, 'tv');
  const upstream = calls.find((entry) => entry.url.pathname === '/3/discover/tv');
  assert.equal(upstream.url.searchParams.get('with_genres'), '16,35');
  assert.equal(upstream.url.searchParams.get('first_air_date_year'), '2024');
  assert.equal(upstream.url.searchParams.get('vote_average.gte'), '8');
  const lookup = await (await get('/api/browse?section=search&q=film')).json();
  assert.equal(lookup.items[0].title, fixture.title);
  assert.equal((await (await get('/api/title/movie/32')).json()).collection.id, 91);
  assert.equal((await (await get('/api/title/collection/91')).json()).parts[0].id, 32);
  assert.equal((await (await get('/api/title/tv/33/season/1')).json())[0].name, 'Пилот');

  const releases = await (await get('/api/releases?q=fixture')).json();
  assert.equal(releases.length, 2);
  assert.equal(releases[0].quality, 1080);
  assert.doesNotMatch(JSON.stringify(releases), /jackett_apikey|magnet:\?/);
  const opened = await (await post('/api/torrent', { release: releases[0].id })).json();
  assert.deepEqual(opened.files.map((entry) => [entry.id, entry.season, entry.episode]), [[1, 1, 1], [2, 1, 2]]);
  const body = JSON.parse(calls.find((entry) => entry.url.pathname === '/torrents').body);
  assert.equal(body.link, magnet);
  assert.equal(body.save_to_db, true);
  assert.equal((await post('/api/torrent', { release: releases[1].id })).status, 200);
  const upload = calls.find((entry) => entry.url.pathname === '/torrent/upload');
  assert.match(upload.headers['content-type'], /multipart\/form-data/);
  assert.match(upload.body, /4:infod4:name7:fixture/);
  const stream = await get('/media/t/' + hash + '/1/raw', { headers: { Range: 'bytes=0-2' } });
  assert.equal(stream.status, 206);
  assert.equal(stream.headers.get('Content-Type'), 'video/mp4');
  assert.equal(await stream.text(), 'abc');
  const streamRequest = calls.find((entry) => entry.url.pathname.startsWith('/stream/'));
  assert.equal(streamRequest.headers.range, 'bytes=0-2');
  assert.equal(streamRequest.headers.authorization, 'Basic ' + Buffer.from('tester:private').toString('base64'));

  disableJackettIndexers();
  const unconfigured = await post('/api/test', { service: 'indexer' });
  assert.equal(unconfigured.status, 422);
  assert.match((await unconfigured.json()).error, /нет настроенных индексаторов/);
  const emptySearch = await get('/api/releases?q=fixture');
  assert.equal(emptySearch.status, 422);
  assert.match((await emptySearch.json()).error, /Add indexer/);

  await post('/api/settings', { indexer: 'prowlarr', indexerIds: '4, 7' });
  assert.equal((await (await get('/api/releases?q=fixture&kind=tv')).json())[0].indexer, 'Мой Prowlarr');
  const prowlarr = calls.find((entry) => entry.url.pathname === '/api/v1/search');
  assert.equal(prowlarr.headers['x-api-key'], 'secret');
  assert.deepEqual(prowlarr.url.searchParams.getAll('indexerIds'), ['4', '7']);

  const local = await (await get('/api/library')).json();
  assert.equal(local.length, 1);
  const file = '/media/l/' + local[0].id;
  const bytes = await get(file + '/raw', { headers: { Range: 'bytes=2-5' } });
  assert.equal(bytes.status, 206);
  assert.equal(bytes.headers.get('Content-Range'), 'bytes 2-5/10');
  assert.equal(await bytes.text(), '2345');
  assert.equal((await get(file + '/raw', { headers: { Range: 'bytes=10-' } })).status, 416);
  const info = await (await get(file + '/info')).json();
  assert.equal(info.subtitles.length, 1);
  assert.match(await (await get(file + '/sub/' + info.subtitles[0].id)).text(), /Привет/);
});

test('transcodes original test footage with alternate audio and an offset when FFmpeg is available', async (t) => {
  const { get, mediaRoot } = await setup(t);
  const { conversion, probe } = await (await get('/api/settings')).json();
  if (!conversion || !probe) {
    t.skip('FFmpeg and FFprobe are optional');
    return;
  }
  const command = process.env.CINEBOX_FFMPEG || 'ffmpeg';
  const fixtureFile = path.join(mediaRoot, 'Video.mkv');
  const result = spawnSync(command, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=12', '-f', 'lavfi', '-i', 'anullsrc',
    '-f', 'lavfi', '-i', 'anullsrc', '-t', '5', '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', fixtureFile
  ], { timeout: 15000 });
  assert.equal(result.status, 0, result.stderr.toString());
  const library = await (await get('/api/library?refresh=1')).json();
  const file = '/media/l/' + library.find((entry) => entry.name === 'Video.mkv').id;
  const info = await (await get(file + '/info')).json();
  assert.equal(info.height, 180);
  assert.equal(info.audio.length, 2);
  assert.ok(info.duration >= 5);
  const response = await get(file + '/encode?height=720&start=2&audio=' + info.audio[1].id);
  assert.equal(response.status, 200);
  const output = Buffer.from(await response.arrayBuffer());
  assert.ok(output.includes(Buffer.from('moof')));
  assert.ok(output.length > 1000);
});
