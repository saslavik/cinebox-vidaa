/* SPDX-License-Identifier: GPL-3.0-only */
(function () {
  'use strict';

  var overlays = document.getElementById('overlays');
  var dialogs = [];
  var toastEl = document.getElementById('toast');
  var toastTimer;
  var imageTimer;
  var memory = {};

  function el(tag, className, content, attrs) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (typeof content === 'string') node.textContent = content;
    if (attrs) Object.keys(attrs).forEach(function (name) { node.setAttribute(name, attrs[name]); });
    return node;
  }

  function add(parent) {
    for (var i = 1; i < arguments.length; i++) {
      if (arguments[i]) parent.appendChild(arguments[i]);
    }
    return parent;
  }

  function btn(label, action, options) {
    options = options || {};
    var node = el('button', options.className || 'btn', label, { type: 'button' });
    if (options.key) node.setAttribute('data-key', options.key);
    if (options.label) node.setAttribute('aria-label', options.label);
    if (options.disabled) node.setAttribute('aria-disabled', 'true');
    node.addEventListener('click', function (event) {
      if (node.getAttribute('aria-disabled') === 'true') return;
      action(event, node);
    });
    return node;
  }

  function encode(params) {
    return Object.keys(params || {}).filter(function (key) {
      return params[key] !== '' && params[key] != null;
    }).map(function (key) {
      return encodeURIComponent(key) + '=' + encodeURIComponent(params[key]);
    }).join('&');
  }

  function request(path, params, callback, body) {
    var xhr = new XMLHttpRequest();
    var query = encode(params);
    var finished = false;
    xhr.open(body ? 'POST' : 'GET', path + (query ? '?' + query : ''));
    xhr.timeout = 90000;
    if (body) xhr.setRequestHeader('Content-Type', 'application/json');
    function finish(error, value) {
      if (finished) return;
      finished = true;
      callback(error, value);
    }
    xhr.onload = function () {
      var payload;
      try { payload = JSON.parse(xhr.responseText); } catch (error) { payload = null; }
      if (xhr.status < 200 || xhr.status >= 300) {
        finish(payload && payload.error || 'Сервер вернул HTTP ' + xhr.status + '.');
      } else if (payload == null) {
        finish('Сервер Cinebox вернул неожиданный ответ.');
      } else {
        finish(null, payload);
      }
    };
    xhr.onerror = function () { finish('Связь с компьютером потеряна.'); };
    xhr.ontimeout = function () { finish('Время ожидания истекло.'); };
    xhr.send(body ? JSON.stringify(body) : null);
    return xhr;
  }

  function storage(key, value) {
    var full = 'cinebox-web:' + key;
    if (arguments.length === 2) {
      memory[key] = value;
      try { window.localStorage.setItem(full, JSON.stringify(value)); } catch (error) {}
      return value;
    }
    if (Object.prototype.hasOwnProperty.call(memory, key)) return memory[key];
    try { return JSON.parse(window.localStorage.getItem(full)); } catch (error) { return null; }
  }

  function toast(message) {
    window.clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastTimer = window.setTimeout(function () { toastEl.hidden = true; }, 3400);
  }

  function list(scope, selector) {
    return Array.prototype.slice.call(scope.querySelectorAll(selector));
  }

  function controls(scope) {
    return list(scope, 'button, input, a[href], [tabindex="0"]').filter(function (node) {
      return !node.disabled && node.getAttribute('aria-disabled') !== 'true' && node.tabIndex >= 0 && node.getClientRects().length > 0;
    });
  }

  function focusKey(scope, key, fallback) {
    var all = controls(scope);
    var target = all.filter(function (node) { return node.getAttribute('data-key') === key; })[0] || fallback || all[0];
    if (target) target.focus();
  }

  function spatial(scope, current, code) {
    var all = controls(scope);
    if (all.indexOf(current) < 0) {
      if (all[0]) all[0].focus();
      return;
    }
    var bounds = current.getBoundingClientRect();
    var horizontal = code === 37 || code === 39;
    var direction = code === 37 || code === 38 ? -1 : 1;
    var a = horizontal ? (bounds.left + bounds.right) / 2 : (bounds.top + bounds.bottom) / 2;
    var b = horizontal ? (bounds.top + bounds.bottom) / 2 : (bounds.left + bounds.right) / 2;
    var best = null;
    var bestScore = Infinity;
    all.forEach(function (node) {
      if (node === current) return;
      var box = node.getBoundingClientRect();
      var x = horizontal ? (box.left + box.right) / 2 : (box.top + box.bottom) / 2;
      var y = horizontal ? (box.top + box.bottom) / 2 : (box.left + box.right) / 2;
      var main = (x - a) * direction;
      if (main <= 4) return;
      var overlapping = horizontal ? box.bottom > bounds.top && box.top < bounds.bottom : box.right > bounds.left && box.left < bounds.right;
      var score = main + Math.abs(y - b) * (overlapping ? .32 : 2.6) + (overlapping ? 0 : 36);
      if (score < bestScore) {
        best = node;
        bestScore = score;
      }
    });
    if (best) {
      best.focus();
      var next = best.getBoundingClientRect();
      var header = document.getElementById('header');
      if (!dialogs.length && !header.contains(best) && next.top < header.offsetHeight + 11) {
        window.scrollBy(0, next.top - header.offsetHeight - 15);
      }
    }
  }

  function show(node, options) {
    options = options || {};
    var record = { node: node, previous: document.activeElement, onKey: options.onKey, onClose: options.onClose };
    var below = dialogs[dialogs.length - 1];
    if (below) below.node.setAttribute('aria-hidden', 'true');
    dialogs.push(record);
    overlays.appendChild(node);
    document.body.className = 'locked';
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-modal', 'true');
    if (options.label) node.setAttribute('aria-label', options.label);
    focusKey(node, options.focus);
    record.close = function () {
      if (dialogs[dialogs.length - 1] !== record) return false;
      dialogs.pop();
      overlays.removeChild(node);
      below = dialogs[dialogs.length - 1];
      if (below) below.node.removeAttribute('aria-hidden');
      if (!dialogs.length) document.body.className = '';
      if (record.previous && document.documentElement.contains(record.previous)) record.previous.focus();
      if (record.onClose) record.onClose();
      return true;
    };
    return record.close;
  }

  function closeDialogs() {
    while (dialogs.length) dialogs[dialogs.length - 1].close();
  }

  function dialog(title, extraClass) {
    var root = el('div', 'overlay');
    var panel = add(el('section', 'dialog' + (extraClass ? ' ' + extraClass : '')), el('h2', '', title));
    root.appendChild(panel);
    return { root: root, panel: panel };
  }

  function choices(title, entries, callback) {
    var box = dialog(title);
    var close;
    entries.forEach(function (entry, index) {
      box.panel.appendChild(btn(entry.label, function () { close(); callback(entry.value); }, {
        className: 'btn list-row', key: 'choice-' + index
      }));
    });
    box.panel.appendChild(btn('Назад', function () { close(); }, { className: 'btn quiet' }));
    close = show(box.root, { label: title, onKey: function (code, back) { return back && close(); } });
  }

  function keyboard(title, initial, done, options) {
    options = options || {};
    var box = dialog(title, 'keyboard');
    var input = el('input', 'keyboard-input', null, {
      type: options.secret ? 'password' : 'text', maxlength: options.max || 180, 'aria-label': title,
      autocomplete: 'off', spellcheck: 'false', 'data-key': 'keyboard-input'
    });
    input.value = initial || '';
    var keys = el('div', 'keys');
    var controlsRow = el('div', 'actions key-actions');
    var lang = options.latin ? 'en' : 'ru';
    var caps = false;
    var caret = input.value.length;
    var selection = caret;
    var close;
    function readCaret() {
      if (typeof input.selectionStart === 'number') {
        caret = input.selectionStart;
        selection = input.selectionEnd;
      }
    }
    function put(value, deleting) {
      var first = deleting && caret === selection ? Math.max(0, caret - 1) : caret;
      var next = input.value.slice(0, first) + value + input.value.slice(selection);
      if (next.length <= Number(input.maxLength)) {
        input.value = next;
        caret = selection = first + value.length;
        input.setSelectionRange(caret, selection);
      }
    }
    function populate(restore) {
      keys.textContent = '';
      var alphabet = lang === 'ru' ? 'йцукенгшщзхъфывапролджэячсмитьбюё' : lang === 'en' ? 'qwertyuiopasdfghjklzxcvbnm' : '1234567890:/.-_?&=%+#@,()[]~!*$';
      if (caps) alphabet = alphabet.toUpperCase();
      alphabet.split('').forEach(function (character, index) {
        keys.appendChild(btn(character, function () { put(character); }, { key: 'key-' + index }));
      });
      if (restore) focusKey(box.panel, restore);
    }
    function submit() {
      var value = input.value;
      close();
      done(value);
    }
    ['click', 'input', 'keyup', 'blur'].forEach(function (event) { input.addEventListener(event, readCaret); });
    add(controlsRow,
      btn('РУС / ENG / 123', function () { lang = lang === 'ru' ? 'en' : lang === 'en' ? 'num' : 'ru'; populate(); }),
      btn('↑ Регистр', function () { caps = !caps; populate(); }),
      btn('Пробел', function () { put(' '); }),
      btn('⌫ Стереть', function () { put('', true); }),
      btn('Готово', submit, { className: 'btn primary' }),
      btn('Отмена', function () { close(); }, { className: 'btn quiet' }));
    add(box.panel, input, keys, controlsRow);
    populate();
    close = show(box.root, { label: title, focus: 'key-0', onKey: function (code, back, current) {
      if (back) return close();
      if (code === 13 && current === input) { submit(); return true; }
      return false;
    } });
  }

  function lazyImages() {
    window.clearTimeout(imageTimer);
    imageTimer = window.setTimeout(function () {
      list(document, 'img[data-src]').forEach(function (img) {
        var rect = img.getBoundingClientRect();
        if (rect.bottom < -100 || rect.top > window.innerHeight + 250 || rect.left > window.innerWidth + 150 || rect.right < -150) return;
        img.addEventListener('error', function () { img.hidden = true; });
        img.src = img.getAttribute('data-src');
        img.removeAttribute('data-src');
      });
    }, 75);
  }

  window.addEventListener('scroll', lazyImages, true);
  window.addEventListener('resize', lazyImages);
  document.addEventListener('focusin', lazyImages);

  document.addEventListener('keydown', function (event) {
    var code = event.keyCode || event.which;
    var current = document.activeElement;
    var editing = current && (current.tagName === 'INPUT' && !/checkbox|radio/.test(current.type) || current.tagName === 'TEXTAREA');
    var back = code === 27 || code === 461 || (!editing && code === 8) ||
      (code > 0 && code !== 8 && (code === window.VK_BACK || code === window.VK_BACK_SPACE));
    var active = dialogs[dialogs.length - 1];
    if (active && active.onKey && active.onKey(code, back, current, event)) {
      event.preventDefault();
      return;
    }
    if (back) {
      if (!active && window.CineboxBack && window.CineboxBack()) event.preventDefault();
      return;
    }
    if (code >= 37 && code <= 40 && !(editing && (code === 37 || code === 39))) {
      event.preventDefault();
      spatial(active ? active.node : document, current, code);
    }
    if (code === 13 && current && current.tagName === 'BUTTON') {
      event.preventDefault();
      if (!event.repeat && current.getAttribute('aria-disabled') !== 'true') current.click();
    }
  });

  window.CineUI = {
    el: el, add: add, btn: btn, request: request, encode: encode, storage: storage,
    toast: toast, focusKey: focusKey, show: show, closeDialogs: closeDialogs, dialog: dialog, choices: choices,
    keyboard: keyboard, lazyImages: lazyImages
  };
}());
