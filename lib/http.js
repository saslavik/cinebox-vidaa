'use strict';

const http = require('node:http');
const https = require('node:https');
const { pipeline } = require('node:stream/promises');

class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function objectBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
    throw new AppError(415, 'Ожидается application/json.');
  }
  let length = 0;
  const chunks = [];
  if (Number(request.headers['content-length']) > 32_768) {
    request.resume();
    throw new AppError(413, 'Слишком большой запрос.');
  }
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 32_768) {
      request.resume();
      throw new AppError(413, 'Слишком большой запрос.');
    }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new AppError(400, 'Некорректные настройки или параметры запроса.');
  }
}

function endpoint(base, path, params = {}) {
  const url = new URL(base + '/' + path);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }
  return url;
}

async function boundedBody(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.length;
      if (length > maxBytes) throw new AppError(502, 'Внешний сервис вернул слишком большой ответ.');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function remote(url, { service, timeout = 12000, maxBytes = 2_000_000, type = 'json', options = {}, allowRedirect = false }) {
  try {
    const response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    if (allowRedirect && response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      return { location };
    }
    if (!response.ok) {
      await response.body?.cancel();
      const status = response.status;
      throw new AppError(502, service + ': HTTP ' + status + (status === 401 || status === 403 ? ' — проверьте доступ и ключ.' : '.'));
    }
    const buffer = await boundedBody(response, maxBytes);
    if (type === 'binary') return buffer;
    const value = buffer.toString('utf8');
    return type === 'text' ? value : JSON.parse(value);
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new AppError(504, service + ': время ожидания истекло.');
    throw new AppError(502, service + ': соединение недоступно или ответ не распознан.');
  }
}

async function pipeRemote(url, request, response, headers = {}, options = {}) {
  const network = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const upstream = network.request(url, { method: request.method, headers }, async (upstreamResponse) => {
      clearTimeout(timer);
      if (options.image && (upstreamResponse.statusCode !== 200 || !/^image\/(jpeg|png|webp)(?:;|$)/i.test(upstreamResponse.headers['content-type'] || ''))) {
        upstreamResponse.destroy();
        reject(new AppError(404, 'Изображение недоступно.'));
        return;
      }
      if (!options.image && ![200, 206, 416].includes(upstreamResponse.statusCode)) {
        upstreamResponse.destroy();
        reject(new AppError(502, 'Поток недоступен.'));
        return;
      }
      for (const name of ['content-length', 'content-range', 'accept-ranges', 'content-type']) {
        if (upstreamResponse.headers[name]) response.setHeader(name, upstreamResponse.headers[name]);
      }
      if (options.contentType) response.setHeader('Content-Type', options.contentType);
      response.setHeader('Cache-Control', options.image ? 'public, max-age=86400' : 'no-store');
      response.writeHead(upstreamResponse.statusCode);
      try {
        await pipeline(upstreamResponse, response);
      } catch (error) {
        if (!response.destroyed) reject(error);
      }
      resolve();
    });
    const timer = setTimeout(() => upstream.destroy(new AppError(504, 'Не дождались ответа медиасервера.')), options.timeout || 45000);
    upstream.on('error', (error) => {
      clearTimeout(timer);
      if (response.destroyed) resolve();
      else reject(error instanceof AppError ? error : new AppError(502, 'Нет соединения с медиасервером.'));
    });
    response.once('close', () => upstream.destroy());
    upstream.end();
  });
}

function text(value, max = 300) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function integer(value, min, max, fallback) {
  if (value === null || value === '' || value === undefined) return fallback;
  const result = Number(value);
  return Number.isInteger(result) && result >= min && result <= max ? result : fallback;
}

module.exports = { AppError, json, objectBody, endpoint, remote, pipeRemote, text, integer };
