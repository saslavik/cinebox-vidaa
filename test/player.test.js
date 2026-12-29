'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../public/cinebox/player.js'), 'utf8');

function playerFixture(preferences = {}, conversion = true) {
  const actions = {};
  const streams = [];
  const notices = [];
  const listeners = {};
  const video = {
    paused: true, style: {}, load() { streams.push(this.src); }, play() {},
    addEventListener(event, listener) { listeners[event] = listener; }
  };
  let status;
  let choose;
  const ui = {
    storage() {}, add(parent) { return parent; }, toast(value) { notices.push(value); },
    el(tag, className) {
      if (tag === 'video') return video;
      const node = { style: {}, addEventListener() {}, classList: { add() {}, remove() {} } };
      if (className === 'player-status') status = node;
      return node;
    },
    btn(label, action, options) { actions[options.key] = action; return { textContent: label }; },
    choices(title, items, callback) {
      choose = (value) => {
        assert.ok(items.some((item) => item.value === value), title);
        callback(value);
      };
    },
    show() { return () => {}; },
    encode(options) { return new URLSearchParams(Object.entries(options).filter(([, value]) => value !== undefined)).toString(); },
    request(url, query, callback) {
      callback(null, { duration: 60, height: 1080, audio: [{ id: 1 }, { id: 2 }] });
      return { abort() {} };
    }
  };
  const window = { CineUI: ui, setTimeout() {}, clearTimeout() {} };
  runInNewContext(source, { window });
  window.CinePlayer.open({ items: [{ key: 'fixture', name: 'fixture.avi', base: '/fixture' }], index: 0,
    capabilities: { conversion }, preferences, position: () => 0, save() {} });
  return { actions, streams, notices, status, choose: (value) => choose(value), unsupported() {
    video.error = { code: 4 };
    listeners.error();
  } };
}

test('original plays AVI directly and waits for an explicit choice after a format error', () => {
  const { actions, streams, notices, status, unsupported, choose } = playerFixture();
  assert.deepEqual(streams, ['/fixture/raw']);
  unsupported();
  actions.audio();
  assert.match(notices.at(-1), /качество с преобразованием/);
  assert.match(status.textContent, /в оригинале/);
  assert.deepEqual(streams, ['/fixture/raw']);
  actions.quality();
  choose('720');
  assert.match(streams.at(-1), /^\/fixture\/encode\?height=720/);
  actions.quality();
  choose('original');
  assert.equal(streams.at(-1), '/fixture/raw');
});

test('uses a saved explicit quality when conversion is available', () => {
  assert.match(playerFixture({ quality: '480' }).streams[0], /^\/fixture\/encode\?height=480/);
  assert.equal(playerFixture({ quality: '480' }, false).streams[0], '/fixture/raw');
});
