'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { AppError, pipeRemote, integer, text } = require('./http');
const { videoPattern, episode } = require('./sources');

const mime = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska',
  mov: 'video/quicktime', ts: 'video/mp2t', m2ts: 'video/mp2t',
  avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', mpeg: 'video/mpeg', mpg: 'video/mpeg'
};

function commandExists(command) {
  return spawnSync(command, ['-version'], { timeout: 3000, windowsHide: true, stdio: 'ignore' }).status === 0;
}

function under(root, file) {
  const relative = path.relative(root, file);
  return relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

async function createMedia(mediaPath, sources) {
  await fsp.mkdir(mediaPath, { recursive: true });
  const root = await fsp.realpath(mediaPath);
  const files = new Map();
  let scannedAt = 0;
  let pendingScan;
  const ffmpeg = process.env.CINEBOX_FFMPEG || 'ffmpeg';
  const ffprobe = process.env.CINEBOX_FFPROBE || 'ffprobe';
  const hasFfmpeg = commandExists(ffmpeg);
  const hasProbe = commandExists(ffprobe);
  const probes = new Map();
  let encoders = 0;
  let metadataJobs = 0;

  async function scan(force) {
    if (pendingScan) return pendingScan;
    if (!force && Date.now() - scannedAt < 12000) return;
    const next = new Map();
    let directories = 0;
    async function walk(directory, depth) {
      if (depth > 8 || ++directories > 250 || next.size >= 500) return;
      const entries = await fsp.readdir(directory, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
      for (const entry of entries) {
        if (next.size >= 500) break;
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) await walk(file, depth + 1);
        else if (entry.isFile() && videoPattern.test(entry.name)) {
          const relative = path.relative(root, file);
          const id = createHash('sha256').update(relative.split(path.sep).join('/')).digest('hex').slice(0, 32);
          next.set(id, { id, file, name: entry.name, folder: path.dirname(relative) === '.' ? '' : path.dirname(relative), ...episode(relative) });
        }
      }
    }
    pendingScan = walk(root, 0).then(() => {
      files.clear();
      next.forEach((value, key) => files.set(key, value));
      scannedAt = Date.now();
    }).finally(() => { pendingScan = null; });
    return pendingScan;
  }

  async function verified(file) {
    try {
      const actual = await fsp.realpath(file);
      if (under(root, actual) && (await fsp.stat(actual)).isFile()) return actual;
    } catch {
      throw new AppError(404, 'Файл не найден.');
    }
    throw new AppError(404, 'Файл не найден.');
  }

  function inputArgs(input) {
    if (input.path) return ['-protocol_whitelist', 'file,pipe', '-i', input.path];
    const headers = Object.entries(input.headers).map(([name, value]) => name + ': ' + value + '\r\n').join('');
    return ['-protocol_whitelist', 'http,https,tcp,tls,crypto', '-rw_timeout', '20000000',
      ...(headers ? ['-headers', headers] : []), '-i', input.url.href];
  }

  function capture(command, args, timeout, limit) {
    return new Promise((resolve, reject) => {
      if (metadataJobs >= 3) throw new AppError(429, 'Медиасервер занят. Повторите запрос.');
      metadataJobs++;
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      const chunks = [];
      let bytes = 0;
      let failed = false;
      const timer = setTimeout(() => { failed = true; child.kill('SIGKILL'); }, timeout);
      child.stdout.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > limit) { failed = true; child.kill('SIGKILL'); }
        else chunks.push(chunk);
      });
      child.on('error', () => { failed = true; });
      child.on('close', (code) => {
        metadataJobs--;
        clearTimeout(timer);
        if (failed || code !== 0) reject(new AppError(422, 'Медиасервер не смог прочитать выбранную дорожку или файл.'));
        else resolve(Buffer.concat(chunks));
      });
    });
  }

  async function locate(scope, key, index) {
    if (scope === 't') return sources.torrentMedia(key, index);
    await scan(false);
    const file = files.get(key);
    if (!file) throw new AppError(404, 'Видео отсутствует в локальной библиотеке.');
    return { path: await verified(file.file), file };
  }

  async function sidecars(input) {
    if (!input.path) return [];
    const { dir, name } = path.parse(input.path);
    const children = (await fsp.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile() &&
      (entry.name === name + '.vtt' || entry.name.startsWith(name + '.') && entry.name.endsWith('.vtt')));
    children.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    return children.slice(0, 16).map((entry, index) => ({
      id: 'v' + index, label: entry.name.slice(name.length + 1, -4) || 'WebVTT', file: path.join(dir, entry.name)
    }));
  }

  async function info(input) {
    const external = await sidecars(input);
    const fallback = { duration: 0, audio: [], subtitles: external.map(({ id, label }) => ({ id, label })), height: 0, codec: '' };
    if (!hasProbe) return fallback;
    const key = input.path ? input.path + '/' + (await fsp.stat(input.path)).mtimeMs : input.url.href;
    let cached = probes.get(key);
    if (!cached) {
      cached = capture(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=index,codec_type,codec_name,height:stream_tags=language,title',
        '-of', 'json', ...inputArgs(input)], 22000, 512_000).then((value) => JSON.parse(value.toString())).catch(() => null);
      probes.set(key, cached);
      if (probes.size > 80) probes.delete(probes.keys().next().value);
    }
    const data = await cached;
    if (!data) {
      if (probes.get(key) === cached) probes.delete(key);
      return fallback;
    }
    const streams = data.streams || [];
    const audio = [];
    const subtitles = fallback.subtitles;
    const video = streams.find((stream) => stream.codec_type === 'video');
    for (const stream of streams) {
      const label = [stream.tags?.title, stream.tags?.language, stream.codec_name].filter(Boolean).join(' · ');
      if (stream.codec_type === 'audio') audio.push({ id: stream.index, label: text(label) || 'Дорожка ' + (audio.length + 1) });
      if (hasFfmpeg && stream.codec_type === 'subtitle' && /^(ass|ssa|subrip|srt|webvtt|mov_text|text)$/.test(stream.codec_name)) {
        subtitles.push({ id: 's' + stream.index, label: text(label) || 'Субтитры ' + (subtitles.length + 1) });
      }
    }
    return { duration: Math.max(0, Number(data.format?.duration) || 0), audio, subtitles, height: video?.height || 0, codec: video?.codec_name || '' };
  }

  async function raw(input, request, response) {
    const type = mime[input.file.name.split('.').pop().toLowerCase()] || 'application/octet-stream';
    const range = request.headers.range;
    if (!input.path) return pipeRemote(input.url, request, response, { ...input.headers, ...(range && { Range: range }) }, { contentType: type });
    const size = (await fsp.stat(input.path)).size;
    let start = 0;
    let end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match && (match[1] || match[2])) {
        if (match[1]) {
          start = Number(match[1]);
          if (match[2]) end = Math.min(end, Number(match[2]));
        } else start = Math.max(size - Number(match[2]), 0);
      } else start = size;
      if (start > end || !size) {
        response.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
        return;
      }
    }
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': size ? end - start + 1 : 0, 'Cache-Control': 'no-store' };
    if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    response.writeHead(range ? 206 : 200, headers);
    if (request.method === 'HEAD' || !size) response.end();
    else await pipeline(fs.createReadStream(input.path, { start, end }), response);
  }

  async function encode(input, query, request, response) {
    if (!hasFfmpeg) throw new AppError(503, 'Установите FFmpeg на компьютере для преобразования видео.');
    if (encoders >= 2) throw new AppError(429, 'Компьютер уже преобразует два потока.');
    const height = integer(query.get('height'), 480, 1080, 1080);
    const start = Math.max(0, Math.min(360000, Number(query.get('start')) || 0));
    const audio = integer(query.get('audio'), 0, 500);
    const args = ['-nostdin', '-loglevel', 'error', '-threads', '2', '-filter_threads', '1', ...(start ? ['-ss', String(start)] : []),
      ...inputArgs(input), '-map', '0:v:0', '-map', audio === undefined ? '0:a:0?' : '0:' + audio,
      '-sn', '-vf', 'scale=-2:trunc(min(' + height + '\\,ih)/2)*2', '-c:v', 'libx264', '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p', '-threads', '2', '-crf', '24', '-force_key_frames', 'expr:gte(t,n_forced*2)',
      '-c:a', 'aac', '-ac', '2', '-b:a', '160k', '-movflags', '+frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4', 'pipe:1'];
    if (request.method === 'HEAD') {
      response.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' }).end();
      return;
    }
    encoders++;
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    await new Promise((resolve, reject) => {
      let started = false;
      let closed = false;
      const timer = setTimeout(() => child.kill('SIGKILL'), 42000);
      const stop = () => { if (!closed) child.kill('SIGKILL'); };
      response.once('close', stop);
      child.stdout.once('data', (chunk) => {
        started = true;
        clearTimeout(timer);
        if (response.destroyed) return stop();
        response.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
        if (!response.write(chunk)) {
          child.stdout.pause();
          response.once('drain', () => child.stdout.resume());
        }
        child.stdout.pipe(response, { end: false });
      });
      child.stdout.on('error', stop);
      child.on('error', stop);
      child.on('close', (code) => {
        closed = true;
        clearTimeout(timer);
        encoders--;
        response.removeListener('close', stop);
        if (response.destroyed) resolve();
        else if (started) {
          if (code === 0) response.end();
          else response.destroy();
          resolve();
        } else reject(new AppError(422, 'FFmpeg не смог преобразовать видео. Попробуйте другой файл или звук.'));
      });
    });
  }

  async function subtitle(input, id) {
    if (id[0] === 'v') {
      const external = (await sidecars(input)).find((track) => track.id === id);
      if (!external) throw new AppError(404, 'Субтитры не найдены.');
      const file = await verified(external.file);
      if ((await fsp.stat(file)).size > 3_000_000) throw new AppError(413, 'Слишком большой файл субтитров.');
      return fsp.readFile(file);
    }
    if (!hasFfmpeg) throw new AppError(503, 'Для встроенных субтитров нужен FFmpeg.');
    const infoResult = await info(input);
    if (!infoResult.subtitles.some((track) => track.id === id)) throw new AppError(404, 'Субтитры не найдены.');
    return capture(ffmpeg, ['-nostdin', '-loglevel', 'error', ...inputArgs(input), '-map', '0:' + id.slice(1), '-vn', '-an', '-f', 'webvtt', 'pipe:1'], 35000, 3_000_000);
  }

  return {
    capabilities: { conversion: hasFfmpeg, probe: hasProbe },
    async library(force) {
      await scan(force);
      return Array.from(files.values(), ({ file, ...entry }) => entry);
    },
    locate, info, raw, encode, subtitle
  };
}

module.exports = { createMedia };
