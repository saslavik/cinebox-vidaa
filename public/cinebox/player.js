/* SPDX-License-Identifier: GPL-3.0-only */
(function () {
  'use strict';

  var ui = window.CineUI;
  var idleDelay = 4000;
  var originalFiles = ui.storage('original-playback');
  if (!Array.isArray(originalFiles)) originalFiles = [];

  function rememberOriginal(key, wanted) {
    var index = originalFiles.indexOf(key);
    if (wanted === (index >= 0)) return;
    if (wanted) {
      originalFiles.unshift(key);
      if (originalFiles.length > 100) originalFiles.pop();
    } else {
      originalFiles.splice(index, 1);
    }
    ui.storage('original-playback', originalFiles);
  }

  function clock(seconds) {
    seconds = Math.max(0, Math.floor(seconds || 0));
    var hours = Math.floor(seconds / 3600);
    var minutes = Math.floor(seconds / 60) % 60;
    var tail = ('0' + seconds % 60).slice(-2);
    return (hours ? hours + ':' + ('0' + minutes).slice(-2) : minutes) + ':' + tail;
  }

  function timecode(value) {
    var parts = value.split(':');
    return parts.reduce(function (time, part) { return time * 60 + Number(part.replace(',', '.')); }, 0);
  }

  function vtt(raw) {
    var cues = [];
    raw.replace(/\r/g, '').split(/\n\n+/).forEach(function (block) {
      var lines = block.split('\n');
      var line = -1;
      var times;
      for (var i = 0; i < Math.min(lines.length, 2); i++) {
        times = /^([\d:.]+)\s+-->\s+([\d:.]+)/.exec(lines[i]);
        if (times) { line = i; break; }
      }
      if (line < 0 || cues.length >= 25000) return;
      var reading = lines.slice(line + 1).join('\n').replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, function (entity, type) {
        return { amp: '&', lt: '<', gt: '>', nbsp: ' ', lrm: '\u200e', rlm: '\u200f' }[type];
      });
      cues.push({ from: timecode(times[1]), to: timecode(times[2]), text: reading });
    });
    return cues.sort(function (a, b) { return a.from - b.from; });
  }

  function open(options) {
    var root = ui.el('div', 'overlay playback');
    var video = ui.el('video', '', null, { preload: 'auto', playsinline: '', tabindex: '-1' });
    var top = ui.el('div', 'player-top');
    var bottom = ui.el('div', 'player-bottom');
    var name = ui.el('h2', '');
    var subtitle = ui.el('div', 'subtitle-text');
    var status = ui.el('div', 'player-status', '', { role: 'status' });
    var time = ui.el('output', '', '0:00');
    var bar = ui.btn('', function (event) {
      if (event.detail && duration()) {
        var rect = bar.getBoundingClientRect();
        seek((event.clientX - rect.left) / rect.width * duration());
      } else if (duration()) {
        ui.toast('← и → перематывают на 10 секунд');
      }
    }, { className: 'player-track', label: 'Перемотка. Влево и вправо — 10 секунд', key: 'progress' });
    var mark = ui.el('b', '');
    var actions = ui.el('div', 'actions');
    var close;
    var item;
    var itemIndex;
    var loaded = false;
    var ending = false;
    var destroyed = false;
    var switching = false;
    var buffering = false;
    var information;
    var infoRequest;
    var subsRequest;
    var captions = [];
    var captionIndex = 0;
    var currentText = '';
    var nativeSub = -1;
    var extSub = '';
    var audioId;
    var quality;
    var originalRequested = false;
    var offset = 0;
    var waitSeek = 0;
    var lastSave = 0;
    var startAt = 0;
    var hideTimer;
    var cursorTimer;
    var pointerX;
    var pointerY;
    var loadTimer;
    var serial = 0;

    var exit = ui.btn('← К источникам', function () { close(); }, { className: 'btn quiet small', key: 'exit' });
    var toggle = ui.btn('▶ Воспроизвести', function () {
      if (video.error) { start(current()); return; }
      if (video.paused) play();
      else video.pause();
    }, { className: 'btn primary', key: 'toggle' });
    var back10 = ui.btn('−10 с', function () { seek(current() - 10); }, { key: 'rewind' });
    var next10 = ui.btn('+10 с', function () { seek(current() + 10); }, { key: 'forward' });
    var qualityButton = ui.btn('Качество', selectQuality, { key: 'quality' });
    var audioButton = ui.btn('Звук', selectAudio, { key: 'audio' });
    var subButton = ui.btn('Субтитры', selectSubs, { key: 'subtitles' });
    var nextButton = ui.btn('Следующая серия', function () { next(false); }, { key: 'next' });
    ui.add(bar, mark);
    ui.add(top, exit, name);
    ui.add(actions, toggle, back10, next10, qualityButton, audioButton, subButton, nextButton);
    ui.add(bottom, status, ui.add(ui.el('div', 'player-progress'), bar, time), actions);
    ui.add(root, video, subtitle, top, bottom);

    function duration() {
      var native = video.duration;
      if (quality === 'original' && isFinite(native) && native > 0) return native;
      return information && information.duration || 0;
    }

    function current() {
      if (switching || !loaded) return startAt;
      return offset + (Number(video.currentTime) || 0);
    }

    function progress() {
      var position = current();
      var total = duration();
      var percentage = total ? Math.min(100, 100 * position / total) : 0;
      mark.style.width = percentage + '%';
      time.textContent = clock(position) + (total ? ' / ' + clock(total) : '');
      while (captionIndex > 0 && captions[captionIndex - 1].from > position) captionIndex--;
      while (captionIndex < captions.length && captions[captionIndex].to < position) captionIndex++;
      var text = '';
      for (var i = captionIndex; i < captions.length && captions[i].from <= position; i++) {
        if (captions[i].to >= position) text += (text ? '\n' : '') + captions[i].text;
      }
      if (text !== currentText) {
        currentText = text;
        subtitle.textContent = text;
      }
    }

    function save(complete, force) {
      if (!item || !loaded || switching || destroyed) return;
      var position = current();
      if (!complete && position < 1) return;
      if (!force && Math.abs(lastSave - position) < 8) return;
      lastSave = position;
      options.save(item, position, duration(), complete);
    }

    function play() {
      try {
        var promise = video.play();
        if (promise && typeof promise.catch === 'function') {
          promise.catch(function (error) {
            if (!destroyed && error.name === 'NotAllowedError') status.textContent = 'Нажмите «Воспроизвести».';
          });
        }
      } catch (error) {
        status.textContent = 'Для запуска нажмите «Воспроизвести».';
      }
    }

    function expose() {
      if (destroyed) return;
      root.classList.remove('controls-hidden');
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(function () {
        if (!video.paused && !video.ended && !video.error && !switching && !buffering) {
          root.classList.add('controls-hidden');
        }
      }, idleDelay);
    }

    function hideCursorSoon() {
      window.clearTimeout(cursorTimer);
      cursorTimer = window.setTimeout(function () {
        root.classList.add('cursor-hidden');
      }, idleDelay);
    }

    function wakePointer(event) {
      if (event.type === 'mousemove' && event.clientX === pointerX && event.clientY === pointerY) return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      root.classList.remove('cursor-hidden');
      hideCursorSoon();
      expose();
    }

    function chooseNext() {
      if (!item || !item.season || !item.episode) return -1;
      var firstNextSeason = -1;
      for (var i = 0; i < options.items.length; i++) {
        var candidate = options.items[i];
        if (candidate.season === item.season && candidate.episode === item.episode + 1) return i;
        if (candidate.season === item.season + 1 && candidate.episode === 1) firstNextSeason = i;
      }
      return firstNextSeason;
    }

    function next(automatic) {
      var index = chooseNext();
      if (index >= 0 && (!automatic || options.preferences.autoplay !== false)) {
        save(automatic, true);
        openItem(index);
      }
    }

    function start(position) {
      var ticket = ++serial;
      window.clearTimeout(loadTimer);
      loaded = false;
      switching = true;
      ending = false;
      startAt = Math.max(0, position || 0);
      offset = quality === 'original' ? 0 : startAt;
      waitSeek = quality === 'original' ? startAt : 0;
      captionIndex = 0;
      status.textContent = 'Подключение к источнику…';
      video.src = item.base + (quality === 'original' ? '/raw' : '/encode?' + ui.encode({ height: quality, start: offset, audio: audioId }));
      video.load();
      play();
      progress();
      loadTimer = window.setTimeout(function () {
        if (ticket === serial && switching) status.textContent = 'Источник долго не отвечает. Можно выбрать другое качество или файл.';
      }, 12000);
    }

    function openItem(index) {
      itemIndex = index;
      item = options.items[itemIndex];
      name.textContent = item.title;
      information = null;
      audioId = undefined;
      originalRequested = originalFiles.indexOf(item.key) >= 0;
      extSub = '';
      nativeSub = -1;
      captions = [];
      currentText = subtitle.textContent = '';
      if (infoRequest) infoRequest.abort();
      if (subsRequest) subsRequest.abort();
      nextButton.hidden = chooseNext() < 0;
      quality = !originalRequested && options.capabilities.conversion ? options.preferences.quality || 'original' : 'original';
      if (quality === 'original' && !originalRequested && options.capabilities.conversion &&
        !/\.(mp4|m4v|webm|mov|ts|m2ts)$/i.test(item.name)) quality = '1080';
      qualityButton.textContent = quality === 'original' ? 'Качество · оригинал' : 'Качество · ' + quality + 'p';
      audioButton.textContent = 'Звук';
      subButton.textContent = 'Субтитры';
      lastSave = 0;
      start(options.position(item));
      var currentItem = item;
      infoRequest = ui.request(item.base + '/info', null, function (error, value) {
        if (destroyed || currentItem !== item || error) return;
        information = value;
        progress();
      });
      expose();
    }

    function seek(position) {
      var total = duration();
      position = Math.max(0, total ? Math.min(Math.max(0, total - .2), position) : position);
      if (!loaded && switching) return;
      if (quality !== 'original') {
        if (!total) { ui.toast('Длительность потока ещё неизвестна.'); return; }
        save(false, true);
        start(position);
      } else if (total) {
        try { video.currentTime = position; } catch (error) { ui.toast('Этот поток не поддерживает перемотку.'); }
      }
      expose();
    }

    function selectQuality() {
      var entries = [{ label: 'Оригинал · без преобразования', value: 'original' }];
      if (options.capabilities.conversion) {
        ['1080', '720', '480'].forEach(function (height) {
          if (!information || !information.height || information.height >= Number(height) || height === '480') {
            entries.push({ label: 'До ' + height + 'p · H.264 / AAC', value: height });
          }
        });
      } else {
        ui.toast('Для смены разрешения установите FFmpeg на компьютере.');
      }
      ui.choices('Качество видео', entries, function (value) {
        originalRequested = value === 'original';
        rememberOriginal(item.key, originalRequested);
        if (quality === value) return;
        var position = current();
        save(false, true);
        quality = value;
        if (value === 'original') audioId = undefined;
        qualityButton.textContent = quality === 'original' ? 'Качество · оригинал' : 'Качество · ' + quality + 'p';
        start(position);
        expose();
      });
    }

    function selectAudio() {
      var native = quality === 'original' && video.audioTracks;
      var entries = [];
      if (native && native.length > 1) {
        for (var i = 0; i < native.length; i++) {
          entries.push({ value: i, label: native[i].label || native[i].language || 'Дорожка ' + (i + 1) });
        }
      } else if (!originalRequested && information && options.capabilities.conversion) {
        entries = (information.audio || []).map(function (track) { return { value: track.id, label: track.label }; });
      }
      if (!entries.length) { ui.toast('Переключаемых аудиодорожек нет.'); return; }
      ui.choices('Аудиодорожка', entries, function (value) {
        audioButton.textContent = 'Звук · выбран';
        if (native && native.length > 1) {
          for (var i = 0; i < native.length; i++) native[i].enabled = i === value;
        } else {
          var position = current();
          save(false, true);
          audioId = value;
          if (quality === 'original') {
            quality = '1080';
            qualityButton.textContent = 'Качество · 1080p';
          }
          start(position);
        }
        expose();
      });
    }

    function applyNativeSubs(value) {
      var tracks = video.textTracks;
      for (var i = 0; tracks && i < tracks.length; i++) tracks[i].mode = i === value ? 'showing' : 'disabled';
    }

    function selectSubs() {
      var entries = [{ value: '', label: 'Выключить' }];
      var tracks = video.textTracks;
      for (var i = 0; tracks && i < tracks.length; i++) {
        if (tracks[i].kind === 'subtitles' || tracks[i].kind === 'captions') {
          entries.push({ value: 'n' + i, label: tracks[i].label || tracks[i].language || 'Дорожка ' + (i + 1) });
        }
      }
      (information && information.subtitles || []).forEach(function (track) { entries.push({ value: track.id, label: track.label }); });
      if (entries.length === 1 && !extSub && nativeSub === -1) { ui.toast('Текстовые субтитры для этого файла не найдены.'); return; }
      ui.choices('Субтитры', entries, function (value) {
        if (subsRequest) subsRequest.abort();
        nativeSub = value.charAt(0) === 'n' ? Number(value.slice(1)) : -1;
        extSub = nativeSub === -1 ? value : '';
        applyNativeSubs(nativeSub);
        captions = [];
        captionIndex = 0;
        subtitle.textContent = currentText = '';
        subButton.textContent = value ? 'Субтитры · вкл.' : 'Субтитры';
        if (extSub) {
          var xhr = subsRequest = new XMLHttpRequest();
          xhr.open('GET', item.base + '/sub/' + extSub);
          xhr.timeout = 38000;
          xhr.onload = function () {
            if (xhr.status === 200) { captions = vtt(xhr.responseText); progress(); }
            else ui.toast('Не удалось прочитать субтитры.');
          };
          xhr.onerror = xhr.ontimeout = function () { ui.toast('Не удалось загрузить субтитры.'); };
          xhr.send();
        }
        expose();
      });
    }

    video.addEventListener('loadedmetadata', function () {
      if (waitSeek > 0) {
        var total = duration();
        try { video.currentTime = total ? Math.min(waitSeek, Math.max(0, total - .2)) : waitSeek; } catch (error) {}
        waitSeek = 0;
      }
      applyNativeSubs(nativeSub);
      progress();
    });
    video.addEventListener('playing', function () {
      window.clearTimeout(loadTimer);
      loaded = true;
      switching = false;
      buffering = false;
      status.textContent = '';
      toggle.textContent = 'Ⅱ Пауза';
      expose();
    });
    video.addEventListener('pause', function () {
      toggle.textContent = '▶ Воспроизвести';
      save(ending, true);
      expose();
    });
    video.addEventListener('waiting', function () {
      buffering = true;
      status.textContent = 'Буферизация…';
      expose();
    });
    video.addEventListener('timeupdate', function () { progress(); save(false, false); });
    video.addEventListener('ended', function () {
      ending = true;
      save(true, true);
      status.textContent = 'Просмотр завершён.';
      expose();
      next(true);
    });
    video.addEventListener('error', function () {
      if (destroyed || !video.error || video.error.code === 1) return;
      window.clearTimeout(loadTimer);
      var position = current();
      if (quality === 'original' && !originalRequested && options.capabilities.conversion && video.error.code >= 3) {
        quality = '1080';
        qualityButton.textContent = 'Качество · 1080p';
        start(position);
      } else {
        switching = false;
        if (video.error.code === 2) {
          status.textContent = 'Источник не отвечает. Проверьте соединение или выберите другой файл.';
        } else if (quality === 'original' && originalRequested) {
          status.textContent = 'Видео не воспроизводится в оригинале. Выберите другое качество или файл.';
        } else {
          status.textContent = 'Видео не воспроизводится. Выберите другой файл или качество.';
        }
        expose();
      }
    });
    root.addEventListener('mousemove', wakePointer);
    root.addEventListener('click', function (event) {
      if (event.detail > 0) wakePointer(event);
    });
    close = ui.show(root, { label: 'Видеоплеер', focus: 'toggle', onClose: function () {
      save(ending, true);
      destroyed = true;
      window.clearTimeout(hideTimer);
      window.clearTimeout(cursorTimer);
      window.clearTimeout(loadTimer);
      if (infoRequest) infoRequest.abort();
      if (subsRequest) subsRequest.abort();
      video.pause();
      video.removeAttribute('src');
      video.load();
      if (options.closed) options.closed();
    }, onKey: function (code, back, currentControl, event) {
      if (back) return close();
      var wasHidden = root.classList.contains('controls-hidden');
      expose();
      if (wasHidden && !root.contains(currentControl)) toggle.focus();
      if (code === 415 || code === 19 || code === 463 || code === 32) {
        if (!event.repeat) {
          if (code === 415) play();
          else if (code === 19) video.pause();
          else toggle.click();
        }
        return true;
      }
      if (code === 417 || code === 412 || (currentControl === bar || wasHidden) && (code === 37 || code === 39)) {
        seek(current() + (code === 417 || code === 39 ? 10 : -10));
        return true;
      }
      if (wasHidden) {
        toggle.focus();
        return true;
      }
      return false;
    } });
    hideCursorSoon();
    openItem(options.index);
  }

  window.CinePlayer = { open: open, clock: clock };
}());
