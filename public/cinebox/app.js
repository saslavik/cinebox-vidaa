/* SPDX-License-Identifier: GPL-3.0-only */
(function () {
  'use strict';

  var ui = window.CineUI;
  var routes = window.CineRoutes;
  var browserHistory = window.history;
  var el = ui.el;
  var add = ui.add;
  var btn = ui.btn;
  var request = ui.request;
  var view = document.getElementById('view');
  var navigation = document.getElementById('nav');
  var tools = document.getElementById('tools');
  var state = { settings: {}, route: null, depth: 0, stamp: 0, nav: {} };
  var favorites = ui.storage('favorites') || [];
  var history = ui.storage('history') || [];
  var preferences = ui.storage('preferences') || { autoplay: true, quality: 'original' };
  var sections = {
    home: 'Главная', movie: 'Фильмы', tv: 'Сериалы', animation: 'Мультфильмы',
    collections: 'Подборки', my: 'Моё кино', search: 'Поиск', settings: 'Настройки', trending: 'В тренде'
  };
  var typeNames = { movie: 'Фильм', tv: 'Сериал', collection: 'Коллекция', local: 'Локальное видео' };

  function current() { return state.route; }
  function action(label, job, key, primary) {
    return btn(label, job, { key: key, className: primary ? 'btn primary' : 'btn' });
  }

  function position() {
    return { focus: document.activeElement && document.activeElement.getAttribute('data-key'), scroll: window.pageYOffset };
  }

  function historyEntry(saved) {
    return { cinebox: 1, depth: state.depth, focus: saved.focus, scroll: saved.scroll };
  }

  function showRoute(route, saved) {
    route.focus = saved.focus;
    route.scroll = saved.scroll;
    state.route = route;
    render();
  }

  function writeAddress(route, saved, replace) {
    var href = routes.href(route);
    if (replace || !current()) {
      browserHistory.replaceState(historyEntry(saved), '', href);
    } else if (href !== window.location.pathname + window.location.search) {
      browserHistory.replaceState(historyEntry(position()), '');
      state.depth++;
      browserHistory.pushState(historyEntry(saved), '', href);
    }
  }

  function go(route, saved, replace) {
    writeAddress(route, saved, replace);
    showRoute(route, saved);
  }

  function rerender() { showRoute(current(), position()); }
  function updateRoute(saved) { go(current(), saved || position()); }
  function navigate(name, data) { go({ name: name, data: data || {} }, {}); }

  function restoreRoute() {
    var entry = browserHistory.state;
    if (!entry || entry.cinebox !== 1) entry = { depth: 0 };
    state.depth = entry.depth;
    state.route = null;
    ui.closeDialogs();
    go(routes.read(window.location.search), entry, true);
  }

  function back() {
    if (state.depth > 0) {
      browserHistory.replaceState(historyEntry(position()), '');
      browserHistory.back();
      return true;
    }
    var route = current();
    if (route && route.name !== 'home') {
      var item = route.data.item;
      go(item && route.name !== 'title' ? { name: 'title', data: { item: item } } : { name: 'home', data: {} }, {}, true);
      return true;
    }
    return false;
  }

  window.CineboxBack = back;

  function render() {
    var route = current();
    var stamp = ++state.stamp;
    view.textContent = '';
    Object.keys(state.nav).forEach(function (name) {
      var selected = (route.data.section || route.name) === name;
      state.nav[name].className = selected ? 'active' : '';
      state.nav[name].setAttribute('aria-current', selected ? 'page' : 'false');
    });
    window.scrollTo(0, 0);
    var context = {
      route: route, data: route.data,
      active: function () { return stamp === state.stamp; },
      focus: function () {
        if (stamp !== state.stamp) return;
        ui.focusKey(view, route.focus);
        if (route.scroll) window.scrollTo(0, route.scroll);
        ui.lazyImages();
      },
      load: function (path, params, callback, body) {
        return request(path, params, function (error, reply) {
          if (stamp === state.stamp) callback(error, reply);
        }, body);
      }
    };
    var item = route.data.item;
    if (item && !item.title && route.name !== 'title') {
      var pending = top('Загрузка…', null, true);
      context.load(titlePath(item), null, function (error, details) {
        pending.parentNode.removeChild(pending);
        if (error && route.name === 'season') {
          var notice = el('div', '');
          top('Сезон ' + route.data.season.number, null, true).appendChild(notice);
          loadProblem(notice, error);
        } else {
          route.data.item = details || { id: item.id, kind: item.kind, title: route.data.query || 'Без названия' };
          screens[route.name](context);
        }
        context.focus();
      });
    } else {
      screens[route.name](context);
      context.focus();
    }
  }

  function keyOf(item) { return item.kind + ':' + item.id; }
  function titlePath(item) { return '/api/title/' + item.kind + '/' + item.id; }
  function titleScreen(item) { navigate('title', { item: item }); }
  function settingsScreen() { navigate('settings'); }

  function top(title, note, showBack) {
    var page = el('section', 'section');
    if (showBack) {
      add(page, btn('← Назад', back, { key: 'back', className: 'btn quiet small back' }));
    }
    add(page, el('h1', '', title), note ? el('p', 'section-note', note) : null);
    view.appendChild(page);
    return page;
  }

  function message(container, value, label, job) {
    container.textContent = '';
    var box = add(el('div', 'empty'), el('p', '', value));
    if (job) add(box, action(label, job, 'message', true));
    container.appendChild(box);
  }

  function loadProblem(container, error) {
    message(container, error, state.settings.tmdb ? 'Повторить' : 'Настройки',
      state.settings.tmdb ? rerender : settingsScreen);
  }

  function strip(value, length) {
    return value && value.length > length ? value.slice(0, length).replace(/\s+\S*$/, '') + '…' : value;
  }

  function label(item) {
    return [item.year, typeNames[item.kind]].filter(Boolean).join(' · ');
  }

  function meta(item) {
    var result = el('p', 'meta');
    if (item.rating) result.appendChild(el('span', 'score', '★ ' + Number(item.rating).toFixed(1)));
    if (label(item)) result.appendChild(document.createTextNode(label(item)));
    return result;
  }

  function poster(item, job, record) {
    var control = btn('', job || function () { titleScreen(item); }, {
      className: 'card', key: record ? 'resume-' + record.key : keyOf(item),
      label: item.title + (record ? ', продолжить просмотр' : '')
    });
    var image = el('span', 'poster');
    if (item.poster) image.appendChild(el('img', '', null, { alt: '', 'data-src': item.poster }));
    else image.appendChild(el('span', 'poster-type', typeNames[item.kind] || 'Видео'));
    if (record && record.duration && !record.complete) {
      var progress = el('span', 'complete-bar');
      progress.style.width = Math.min(100, record.position * 100 / record.duration) + '%';
      image.appendChild(progress);
    }
    add(control, image, el('strong', '', item.title),
      record ? el('span', 'meta', record.complete ? 'Просмотрено' : 'Продолжить · ' + window.CinePlayer.clock(record.position)) : meta(item));
    return control;
  }

  function rail(parent, name, items, more, records) {
    if (!items.length) return;
    var shelf = el('section', 'shelf');
    var track = el('div', 'rail');
    add(shelf, add(el('div', 'section-title'), el('h2', '', name),
      more ? btn('Смотреть все →', more, { className: 'btn small quiet', key: 'more-' + name }) : null), track);
    items.forEach(function (item, i) {
      var record = records && records[i];
      track.appendChild(poster(item, record ? function () { resume(record); } : null, record));
    });
    add(parent, shelf);
    ui.lazyImages();
  }

  function shortcuts(parent, picks) {
    var grid = el('div', 'shortcuts');
    picks.forEach(function (pick) {
      var control = btn('', function () { browse(pick.key); }, {
        className: 'shortcut ' + pick.tone, key: pick.key, label: pick.name
      });
      add(control, el('strong', '', pick.name), el('span', '', pick.caption));
      grid.appendChild(control);
    });
    parent.appendChild(grid);
  }

  function home(context) {
    var hero = el('section', 'hero home-fallback');
    var inner = add(el('div', 'hero-inner'), el('h1', '', 'Кино и сериалы'),
      el('p', '', state.settings.tmdb ? 'Загрузка каталога TMDB…' : 'Подключите TMDB, чтобы открыть каталог. Видео с компьютера доступно в разделе «Моё кино».'));
    var buttons = el('div', 'actions');
    if (!state.settings.tmdb) add(buttons, action('Подключить TMDB', settingsScreen, 'hero-primary', true));
    add(buttons, action('Мои видео', function () { navigate('my', { tab: 'library' }); }, 'home-files', !!state.settings.tmdb));
    add(view, add(hero, add(inner, buttons)));

    var recent = history.filter(function (entry) { return !entry.complete && entry.position >= 6; }).slice(0, 8);
    rail(view, 'Продолжить просмотр', recent.map(function (entry) { return entry.item; }),
      function () { navigate('my', { tab: 'history' }); }, recent);

    var shelves = el('div', '');
    var picks = el('section', 'section');
    add(view, shelves, picks);
    context.load('/api/collections', null, function (error, items) {
      if (error) return;
      add(picks, add(el('div', 'section-title'), el('h2', '', 'Подборки')),
        el('div', '', null));
      shortcuts(picks.lastChild, items);
    });

    if (!state.settings.tmdb) return;
    context.load('/api/home', null, function (error, response) {
      if (error) {
        inner.querySelector('p').textContent = error;
        buttons.insertBefore(action('Повторить', rerender, 'hero-primary', true), buttons.firstChild);
        context.focus();
        return;
      }
      if (response.hero) {
        var item = response.hero;
        inner.querySelector('h1').textContent = item.title;
        inner.querySelector('p').textContent = strip(item.overview, 250);
        inner.insertBefore(meta(item), inner.querySelector('h1'));
        buttons.insertBefore(action('Подробнее', function () { titleScreen(item); }, 'hero-primary', true), buttons.firstChild);
        var background = new Image();
        background.onload = function () {
          if (context.active()) hero.style.backgroundImage = 'url("' + item.backdrop + '")';
        };
        background.src = item.backdrop;
      } else {
        inner.querySelector('p').textContent = 'Фильмы, сериалы и мультфильмы из каталога TMDB.';
      }
      if (response.partial) add(shelves, el('p', 'section status', 'Часть разделов временно недоступна.'));
      response.rows.forEach(function (row) {
        rail(shelves, row.name, row.items, function () { browse(row.section); });
      });
      ui.lazyImages();
    });
  }

  function browse(section) {
    navigate('browse', { section: section, page: 1 });
  }

  function filters(context, page) {
    var data = context.data;
    var row = el('div', 'chips');
    function select(options, prop) {
      var selected = options.filter(function (option) { return option.value === data[prop]; })[0] || options[0];
      var labelText = selected.label;
      row.appendChild(btn(labelText, function () {
        ui.choices(labelText, options, function (value) {
          data[prop] = value;
          data.page = 1;
          updateRoute();
        });
      }, { className: 'btn small', key: 'filter-' + prop }));
    }
    function option(name, value) { return { label: name, value: value }; }
    if (data.section === 'animation') {
      select([option('Все форматы', ''), option('Фильмы', 'movie'), option('Сериалы', 'tv')], 'kind');
    }
    var genreOptions = [option('Все жанры', '')];
    var genreButton = action(data.genre ? 'Жанр ' + data.genre : 'Все жанры', function () {
      ui.choices('Жанр', genreOptions, function (choice) {
        data.genre = choice;
        data.page = 1;
        updateRoute();
      });
    }, 'filter-genre');
    genreButton.className += ' small';
    row.appendChild(genreButton);
    context.load('/api/genres', { kind: data.section === 'tv' || data.kind === 'tv' ? 'tv' : 'movie' }, function (error, rows) {
      if (error) { genreButton.setAttribute('aria-disabled', 'true'); return; }
      genreOptions = genreOptions.concat(rows.map(function (genre) { return option(genre.name, genre.id); }));
      var selected = genreOptions.filter(function (option) { return option.value === data.genre; })[0];
      if (selected) genreButton.textContent = selected.label;
    });
    row.appendChild(btn(data.year ? 'Год: ' + data.year : 'Любой год', function () {
      ui.keyboard('Год выпуска', String(data.year || ''), function (answer) {
        if (answer && !/^(18[7-9]\d|19\d\d|20\d\d|2100)$/.test(answer)) { ui.toast('Введите год от 1870 до 2100.'); return; }
        data.year = answer;
        data.page = 1;
        updateRoute();
      }, { latin: true, max: 4 });
    }, { className: 'btn small', key: 'filter-year' }));
    select([option('Любая оценка', ''), option('От 6', 6), option('От 7', 7), option('От 8', 8), option('От 9', 9)], 'rating');
    select([option('По популярности', 'popularity.desc'), option('По оценке', 'vote_average.desc'), option('Сначала новые', 'date.desc')], 'sort');
    page.appendChild(row);
  }

  function cards(container, result, data) {
    container.textContent = '';
    if (!result.items.length) {
      message(container, 'Ничего не найдено. Попробуйте изменить запрос или фильтры.');
    } else {
      var group = el('div', 'cards');
      result.items.forEach(function (item) { group.appendChild(poster(item)); });
      container.appendChild(group);
    }
    if (result.pages > 1) {
      var pager = el('div', 'actions pager');
      function pageTo(number) {
        data.page = number;
        updateRoute({ focus: 'page-start', scroll: 0 });
      }
      if (result.page > 1) add(pager, action('← Предыдущая', function () { pageTo(result.page - 1); }, 'prev-page'));
      if (result.page < result.pages) add(pager, action('Следующая →', function () { pageTo(result.page + 1); }, 'next-page'));
      add(pager, el('span', 'muted', 'Страница ' + result.page + ' из ' + result.pages));
      add(container, pager);
    }
    ui.lazyImages();
  }

  function showBrowse(context) {
    var data = context.data;
    var page = top(routes.browseTitles[data.section], null, state.depth > 0);
    if (!state.settings.tmdb) { message(page, 'Добавьте ключ TMDB для каталога.', 'Настройки', settingsScreen); return; }
    if (['movie', 'tv', 'animation'].indexOf(data.section) !== -1) filters(context, page);
    var area = add(el('div', ''), el('p', 'status', 'Загрузка каталога…'));
    page.appendChild(area);
    context.load('/api/browse', data, function (error, result) {
      if (error) loadProblem(area, error);
      else cards(area, result, data);
      if (context.route.focus || document.activeElement === document.body) context.focus();
    });
  }

  function search(context) {
    var data = context.data;
    var collections = context.route.name === 'collections';
    var page = top(collections ? 'Подборки' : 'Поиск', null, state.depth > 0);
    var actions = el('div', 'actions');
    function typeQuery() {
      ui.keyboard(collections ? 'Название коллекции TMDB' : 'Название фильма или сериала', data.q, function (value) {
        data.q = value.trim();
        data.page = 1;
        updateRoute();
      });
    }
    add(page, add(actions, action(data.q ? '⌕  ' + data.q : collections ? '⌕  Найти коллекцию' : '⌕  Ввести название', typeQuery, 'query', true)));
    if (!collections) {
      var kinds = { '': 'Фильмы и сериалы', movie: 'Только фильмы', tv: 'Только сериалы' };
      add(actions, action(kinds[data.kind || ''], function () {
        ui.choices('Тип результата', Object.keys(kinds).map(function (kind) { return { label: kinds[kind], value: kind }; }), function (kind) {
          data.kind = kind;
          data.page = 1;
          updateRoute();
        });
      }, 'search-kind'));
    }
    if (collections && !data.q) {
      context.load('/api/collections', null, function (error, items) { if (!error) shortcuts(page, items); });
    }
    if (!data.q) return;
    var resultArea = add(el('div', ''), el('p', 'status', 'Ищем в TMDB…'));
    add(page, resultArea);
    context.load('/api/browse', { section: collections ? 'collections' : 'search', q: data.q, kind: data.kind, page: data.page || 1 }, function (error, result) {
      if (error) loadProblem(resultArea, error);
      else cards(resultArea, result, data);
      if (context.route.focus) context.focus();
    });
  }

  function favoritePosition(item) {
    var key = keyOf(item);
    for (var i = 0; i < favorites.length; i++) if (keyOf(favorites[i]) === key) return i;
    return -1;
  }

  function favorite(item, control) {
    var index = favoritePosition(item);
    if (index < 0) favorites.unshift(item);
    else favorites.splice(index, 1);
    favorites = favorites.slice(0, 120);
    ui.storage('favorites', favorites);
    if (control) {
      control.textContent = index < 0 ? '♥ В избранном' : '♡ В избранное';
      control.setAttribute('aria-pressed', index < 0 ? 'true' : 'false');
    }
    ui.toast(index < 0 ? 'Добавлено в избранное.' : 'Убрано из избранного.');
  }

  function showTitle(context) {
    var item = context.data.item;
    if (item.title) { drawTitle(context); return; }
    var pending = top('Карточка', null, true);
    var notice = add(el('div', ''), el('p', 'status', 'Загрузка карточки…'));
    pending.appendChild(notice);
    context.load(titlePath(item), null, function (error, details) {
      if (error) { loadProblem(notice, error); context.focus(); return; }
      pending.parentNode.removeChild(pending);
      context.data.item = details;
      drawTitle(context, details);
      context.focus();
    });
  }

  function drawTitle(context, loaded) {
    var item = context.data.item;
    var hero = el('section', 'hero detail' + (item.backdrop ? '' : ' home-fallback'));
    if (item.backdrop) hero.style.backgroundImage = 'url("' + item.backdrop + '")';
    var inner = el('div', 'hero-inner');
    var details = el('div', '');
    var actions = el('div', 'actions');
    var recent = history.filter(function (record) { return !record.complete && keyOf(record.item) === keyOf(item); })[0];
    add(view, add(hero, inner), details);
    add(inner, btn('← Назад', back, { className: 'btn quiet small back', key: 'detail-back' }),
      meta(item), el('h1', '', item.title), el('p', '', item.overview || ''), actions);
    if (item.kind !== 'collection') {
      if (recent) add(actions, action('▶ Продолжить', function () { resume(recent); }, 'title-resume', true));
      var favoriteButton = btn(favoritePosition(item) < 0 ? '♡ В избранное' : '♥ В избранном',
        function (event, control) { favorite(item, control); }, { key: 'favorite' });
      favoriteButton.setAttribute('aria-pressed', favoritePosition(item) >= 0 ? 'true' : 'false');
      add(actions, action('Найти источники', function () { findReleases(item); }, 'title-sources', !recent),
        favoriteButton,
        btn('Из файла', function () { navigate('my', { tab: 'library', item: item }); }, { className: 'btn quiet', key: 'title-local' }),
        btn('Magnet-ссылка', function () { manual(item); }, { className: 'btn quiet', key: 'title-magnet' }));
    }

    function showDetails(error, data) {
      if (error) {
        var notice = add(el('section', 'section'), el('p', 'section-note', error));
        details.appendChild(notice);
        return;
      }
      item = data;
      inner.querySelector('p:not(.meta)').textContent = data.overview || '';
      if (data.parts) {
        if (data.parts.length) {
          var collection = add(el('section', 'section'), add(el('div', 'section-title'), el('h2', '', 'Фильмы коллекции')));
          var grid = el('div', 'cards');
          data.parts.forEach(function (part) { grid.appendChild(poster(part)); });
          add(details, add(collection, grid));
        } else add(details, add(el('section', 'section'), el('p', 'muted', 'Фильмы коллекции не найдены.')));
      } else {
        var extra = el('section', 'section');
        var facts = (data.genres || []).slice();
        if (data.runtime) facts.push(data.runtime + ' мин');
        if (facts.length) add(extra, el('p', 'section-note', facts.join(' · ')));
        if (data.cast.length) add(extra, el('p', 'section-note', 'В ролях: ' + data.cast.join(', ')));
        if (data.collection) add(extra, action(data.collection.title + ' →', function () { titleScreen(data.collection); }, 'franchise'));
        if (data.seasons.length) {
          var group = el('div', 'chips');
          data.seasons.forEach(function (season) {
            add(group, btn(season.title || 'Сезон ' + season.number, function () {
              navigate('season', { item: data, season: season });
            }, { className: 'btn small', key: 'season-' + season.number }));
          });
          add(extra, el('h2', 'section-note', 'Сезоны'), group);
        }
        if (extra.childNodes.length) add(details, extra);
        rail(details, 'Похожие', data.related);
      }
      ui.lazyImages();
    }
    if (loaded) showDetails(null, loaded);
    else context.load(titlePath(item), null, showDetails);
  }

  function seasonScreen(context) {
    var item = context.data.item;
    var season = context.data.season;
    var page = top(season.title || 'Сезон ' + season.number, item.title, true);
    var area = add(el('div', 'list'), el('p', 'status', 'Загрузка серий…'));
    page.appendChild(area);
    context.load('/api/title/tv/' + item.id + '/season/' + season.number, null, function (error, rows) {
      area.textContent = '';
      if (error) { loadProblem(area, error); return; }
      if (!rows.length) { message(area, 'Серии ещё не добавлены в TMDB.'); return; }
      rows.forEach(function (episode) {
        var row = btn('', function () { findReleases(item, season.number, episode.number); }, { className: 'btn list-row', key: 'episode-' + episode.number });
        add(row, el('strong', '', episode.number + '. ' + episode.name),
          episode.overview ? el('span', 'muted', strip(episode.overview, 160)) : null);
        area.appendChild(row);
      });
    });
  }

  function findReleases(item, season, number) {
    navigate('releases', { item: item, query: item.title, season: season, episode: number });
  }

  function manual(item) {
    ui.keyboard('Magnet-ссылка', '', function (value) {
      if (!/^magnet:\?/i.test(value.trim())) { ui.toast('Нужна magnet-ссылка BitTorrent.'); return; }
      openSource({ magnet: value.trim(), title: item ? item.title : '', kind: item ? item.kind : '' }, { item: item });
    }, { latin: true, max: 7500 });
  }

  function openSource(body, selection) {
    waitFor('Загрузка списка файлов', '/api/torrent', body, function (reply) {
      var files = reply.files;
      if (files.length === 1 && (!selection.episode ||
        files[0].season === selection.season && files[0].episode === selection.episode)) {
        play(torrentQueue(reply, selection.item), 0);
        return;
      }
      navigate('files', { session: reply, hash: reply.hash, item: selection.item, season: selection.season, episode: selection.episode });
    });
  }

  function waitFor(title, path, body, done) {
    var box = ui.dialog(title);
    var operation;
    var close;
    var waiting = el('p', '', 'Ожидаем TorrServer. Получение списка файлов может занять больше минуты.');
    add(box.panel, waiting, action('Отмена', function () { close(); }, 'cancel'));
    close = ui.show(box.root, { label: title, onClose: function () { if (operation) operation.abort(); },
      onKey: function (code, isBack) { return isBack && close(); } });
    operation = request(path, null, function (error, reply) {
      operation = null;
      if (error) waiting.textContent = error;
      else { close(); done(reply); }
    }, body);
  }

  function releases(context) {
    var data = context.data;
    var page = top('Источники', data.item ? data.item.title + (data.episode ? ' · сезон ' + data.season + ', серия ' + data.episode : '') : null, true);
    var actionRow = el('div', 'actions');
    var container = el('div', 'list');
    var rows = [];
    var visible = 20;
    var query = data.query || '';
    function edit() {
      ui.keyboard('Поиск в индексаторе', query, function (answer) {
        data.query = answer.trim();
        data.quality = 0;
        updateRoute();
      });
    }
    add(page, add(actionRow, action(query || 'Найти по названию', edit, 'release-query', true)));
    if (data.item && data.item.original && data.item.original.toLowerCase() !== query.toLowerCase()) {
      add(actionRow, btn('Искать: ' + data.item.original, function () {
        data.query = data.item.original;
        data.quality = 0;
        updateRoute();
      }, { className: 'btn quiet', key: 'original-query' }));
    }
    add(actionRow, action('Magnet-ссылка', function () { manual(data.item); }, 'release-magnet'));
    add(page, container);
    if (!query) { message(container, 'Введите название или откройте собственную magnet-ссылку.'); return; }
    if (state.settings.indexer === 'none') { message(container, 'Индексатор пока не настроен.', 'Настройки', settingsScreen); return; }
    function display() {
      container.textContent = '';
      var available = rows.filter(function (row) { return !data.quality || row.quality === data.quality; });
      if (!available.length) {
        message(container, 'Источники не найдены. Попробуйте другое название или качество.', 'Изменить запрос', edit);
        return;
      }
      available.slice(0, visible).forEach(function (entry) {
        var row = btn('', function () {
          if (!state.settings.torr) { ui.toast('Сначала настройте TorrServer.'); return; }
          openSource({ release: entry.id, kind: data.item ? data.item.kind : '' }, data);
        }, { className: 'btn list-row', key: 'release-' + entry.id });
        var description = [entry.quality ? entry.quality + 'p' : 'Разрешение неизвестно', entry.indexer,
          entry.size ? fileSize(entry.size) : '', 'Сиды: ' + entry.seeders];
        add(container, add(row, el('strong', '', entry.title), el('span', 'muted', description.filter(Boolean).join(' · '))));
      });
      if (visible < available.length) add(container, action('Показать ещё', function () {
        var id = available[visible].id;
        visible += 20;
        display();
        ui.focusKey(container, 'release-' + id);
      }, 'more-releases'));
    }
    container.appendChild(el('p', 'status', 'Ищем у подключённых индексаторов…'));
    context.load('/api/releases', { q: query, kind: data.item && data.item.kind }, function (error, result) {
      if (error) {
        message(container, error, 'Повторить', rerender);
        return;
      }
      rows = result;
      if (rows.length) add(actionRow, btn(data.quality ? data.quality + 'p' : 'Все качества', function (event, control) {
        var values = [0];
        rows.forEach(function (entry) { if (values.indexOf(entry.quality) < 0) values.push(entry.quality); });
        ui.choices('Качество источника', values.map(function (value) { return { value: value, label: value ? value + 'p' : 'Все качества' }; }), function (value) {
          data.quality = value;
          visible = 20;
          writeAddress(current(), position());
          control.textContent = value ? value + 'p' : 'Все качества';
          display();
        });
      }, { key: 'release-quality' }));
      display();
      if (context.route.focus) context.focus();
    });
  }

  function fileSize(size) {
    var gb = size / 1073741824;
    return gb >= 1 ? gb.toFixed(1) + ' ГБ' : Math.round(size / 1048576) + ' МБ';
  }

  function niceName(path) {
    return path.replace(/\.[a-z0-9]+$/i, '').replace(/[_.]+/g, ' ');
  }

  function simpleItem(id, name) {
    return { kind: 'local', id: id, title: niceName(name), poster: '', rating: 0, year: '' };
  }

  function historyPosition(key) {
    for (var i = 0; i < history.length; i++) if (history[i].key === key) return i;
    return -1;
  }

  function compact(item) {
    return { id: item.id, kind: item.kind, title: item.title, original: item.original,
      poster: item.poster, backdrop: item.backdrop, rating: item.rating, year: item.year,
      overview: strip(item.overview, 300) };
  }

  function recordProgress(track, position, duration, complete) {
    var index = historyPosition(track.key);
    if (index >= 0) history.splice(index, 1);
    history.unshift({ key: track.key, item: compact(track.item), source: track.source,
      title: track.title, position: Math.floor(position), duration: Math.floor(duration), complete: complete, at: Date.now() });
    history = history.slice(0, 70);
    ui.storage('history', history);
  }

  function play(items, index) {
    window.CinePlayer.open({ items: items, index: index, preferences: preferences, capabilities: state.settings,
      position: function (track) {
        var entry = history[historyPosition(track.key)];
        return entry && !entry.complete && entry.position > 6 ? entry.position : 0;
      },
      save: recordProgress,
      closed: function () {
        var route = current();
        if (route && (route.name === 'my' && route.data.tab === 'history' || route.name === 'home')) rerender();
      }
    });
  }

  function torrentQueue(session, item) {
    return session.files.map(function (file) {
      var catalogue = item || simpleItem(session.hash, session.title);
      return {
        base: '/media/t/' + session.hash + '/' + file.id, name: file.name, key: 't:' + session.hash + ':' + file.id,
        item: catalogue, title: file.episode ? catalogue.title + ' · С' + file.season + ' · Э' + file.episode : catalogue.title + ' · ' + niceName(file.name),
        source: { type: 'torrent', hash: session.hash, file: file.id }, season: file.season, episode: file.episode
      };
    });
  }

  function localQueue(items, chosen, item) {
    var directory = items.filter(function (entry) {
      if (!chosen.episode) return entry.id === chosen.id;
      return entry.folder === chosen.folder && (entry.episode || entry.id === chosen.id) &&
        niceName(entry.name).split(/(?:s\d+ ?e\d+|\d+x\d+)/i)[0] === niceName(chosen.name).split(/(?:s\d+ ?e\d+|\d+x\d+)/i)[0];
    });
    return directory.map(function (entry) {
      return {
        base: '/media/l/' + entry.id, name: entry.name, key: 'l:' + entry.id,
        item: item || simpleItem(entry.id, entry.name), title: niceName(entry.name),
        source: { type: 'local', file: entry.id }, season: entry.season, episode: entry.episode
      };
    });
  }

  function playFile(queue, id) {
    var index = -1;
    queue.some(function (file, i) {
      if (file.source.file !== id) return false;
      index = i;
      return true;
    });
    if (index < 0) { ui.toast('Этот файл больше недоступен.'); return; }
    play(queue, index);
  }

  function resume(entry) {
    if (entry.source.type === 'torrent') {
      waitFor('Открываем источник', '/api/torrent/' + entry.source.hash, null, function (reply) {
        playFile(torrentQueue(reply, entry.item), entry.source.file);
      });
    } else {
      request('/api/library', null, function (error, files) {
        if (error) { ui.toast(error); return; }
        var chosen = files.filter(function (file) { return file.id === entry.source.file; })[0];
        if (chosen) playFile(localQueue(files, chosen, entry.item), chosen.id);
        else ui.toast('Локальный файл перемещён или удалён.');
      });
    }
  }

  function fileList(parent, files, onSelect, focusFile) {
    var area = el('div', 'list');
    var end = 0;
    function append() {
      var more = area.querySelector('[data-key="more-files"]');
      if (more) more.parentNode.removeChild(more);
      var first = files[end] && files[end].id;
      var length = Math.min(end + 24, files.length);
      for (var i = end; i < length; i++) {
        (function (file) {
          var row = btn('', function () { onSelect(file); }, { className: 'btn list-row', key: 'file-' + file.id });
          var extension = /\.([a-z\d]+)$/i.exec(file.name);
          add(row, el('strong', '', niceName(file.name)), el('span', 'muted',
            [extension ? extension[1].toUpperCase() : '', file.episode ? 'Сезон ' + file.season + ' · серия ' + file.episode : '',
              file.folder, file.size ? fileSize(file.size) : '']
              .filter(Boolean).join(' · ')));
          area.appendChild(row);
        }(files[i]));
      }
      end = length;
      if (end < files.length) add(area, action('Показать ещё', function () {
        var next = append();
        ui.focusKey(area, 'file-' + next);
      }, 'more-files'));
      return first;
    }
    parent.appendChild(area);
    append();
    if (focusFile) ui.focusKey(area, 'file-' + focusFile);
  }

  function filesScreen(context) {
    var data = context.data;
    var session = data.session;
    if (!session) {
      var pending = top('Файлы', null, true);
      var notice = add(el('div', ''), el('p', 'status', 'Загрузка списка файлов…'));
      pending.appendChild(notice);
      context.load('/api/torrent/' + data.hash, null, function (error, reply) {
        if (error) { message(notice, error, 'Повторить', rerender); context.focus(); return; }
        pending.parentNode.removeChild(pending);
        data.session = reply;
        filesScreen(context);
        context.focus();
      });
      return;
    }
    var page = top('Выберите видеофайл', session.title, true);
    var queue = torrentQueue(session, data.item);
    var files = session.files.slice();
    var match = files.filter(function (file) { return data.episode && file.season === data.season && file.episode === data.episode; })[0];
    if (match) {
      files.splice(files.indexOf(match), 1);
      files.unshift(match);
    }
    fileList(page, files, function (file) { playFile(queue, file.id); });
    if (!context.route.focus && files.length) context.route.focus = 'file-' + files[0].id;
  }

  function my(context) {
    var data = context.data;
    var currentTab = data.tab || 'favorites';
    var page = top(data.item ? 'Выберите локальный файл' : 'Моё кино', null, !!data.item);
    if (!data.item) {
      var tabs = el('div', 'actions');
      var names = { favorites: 'Избранное', history: 'История', library: 'Мои видео' };
      Object.keys(names).forEach(function (key) {
        add(tabs, action(names[key], function () { data.tab = key; updateRoute(); }, 'my-' + key, currentTab === key));
      });
      page.appendChild(tabs);
    }
    var content = el('div', '');
    page.appendChild(content);
    if (currentTab === 'favorites') {
      if (!favorites.length) { message(content, 'Избранное пока пусто. Добавляйте фильмы и сериалы из их карточек.', 'Открыть каталог', function () { browse('movie'); }); return; }
      var grid = el('div', 'cards');
      favorites.forEach(function (entry) { add(grid, poster(entry)); });
      add(content, grid);
      return;
    }
    if (currentTab === 'history') {
      if (!history.length) { message(content, 'История пока пуста. Здесь появится прогресс просмотра.'); return; }
      var entries = el('div', 'list');
      history.forEach(function (entry) {
        var row = btn('', function () { resume(entry); }, { className: 'btn list-row', key: 'history-' + entry.key });
        add(row, el('strong', '', entry.title), el('span', 'muted', entry.complete ? 'Просмотрено · воспроизвести с начала' : 'Продолжить с ' + window.CinePlayer.clock(entry.position)));
        add(entries, add(el('div', 'item-row'), row, btn('Убрать', function () {
          var index = historyPosition(entry.key);
          if (index >= 0) history.splice(index, 1);
          ui.storage('history', history);
          rerender();
        }, { key: 'remove-' + entry.key, className: 'btn small quiet' })));
      });
      add(content, entries);
      return;
    }

    var load = add(el('div', ''), el('p', 'status', 'Читаем папку видео…'));
    add(content, add(el('div', 'actions'),
      btn('Обновить список', function () { data.refresh = true; rerender(); }, { className: 'btn small', key: 'library-refresh' }),
      !data.item ? btn('Открыть magnet', function () { manual(); }, { className: 'btn small quiet', key: 'library-magnet' }) : null), load);
    context.load('/api/library', { refresh: data.refresh ? '1' : '' }, function (error, files) {
      data.refresh = false;
      if (error) { message(load, error, 'Повторить', rerender); return; }
      if (!files.length) {
        message(load, 'Скопируйте свои видео в папку media на компьютере и обновите список.');
        return;
      }
      load.textContent = '';
      fileList(load, files, function (selected) { playFile(localQueue(files, selected, data.item), selected.id); });
    });
  }

  function settingsScreenRender(context) {
    var settings = state.settings;
    var page = top('Настройки', null, state.depth > 0);
    var prefPanel = add(el('div', 'panel'), el('h2', '', 'Воспроизведение'));
    var prefActions = el('div', 'actions');
    var quality = flavors();
    add(prefPanel, add(prefActions,
      action('Следующая серия: ' + (preferences.autoplay === false ? 'выкл.' : 'вкл.'), function () {
        preferences.autoplay = preferences.autoplay === false;
        ui.storage('preferences', preferences);
        rerender();
      }, 'autoplay'),
      action('Качество: ' + (preferences.quality === 'original' ? 'оригинал' : preferences.quality + 'p'), function () {
        ui.choices('Качество по умолчанию', quality, function (value) {
          preferences.quality = value;
          ui.storage('preferences', preferences);
          rerender();
        });
      }, 'pref-quality')));
    add(prefPanel, el('p', 'muted', settings.conversion ? 'FFmpeg доступен · FFprobe ' + (settings.probe ? 'доступен' : 'недоступен') :
      'FFmpeg не найден. Воспроизводятся форматы, поддерживаемые браузером.'));
    add(page, prefPanel);

    var connections = add(el('div', 'panel'), el('h2', '', 'Подключения'),
      el('p', 'muted', [
        'TMDB: ' + (settings.tmdb ? 'ключ сохранён' : 'нет ключа'),
        'Источники: ' + (settings.indexer === 'jackett' ? 'Jackett' : settings.indexer === 'prowlarr' ? 'Prowlarr' : 'нет индексатора'),
        'TorrServer: ' + (settings.torr ? 'адрес сохранён' : 'нет адреса')
      ].join(' · ')));
    page.appendChild(connections);
    if (settings.admin) {
      connectionForm(context, connections);
    } else {
      var setupUrl = 'http://127.0.0.1:' + (window.location.port || '80') + '/?view=settings';
      add(connections, el('p', '', 'Чтобы ввести ключ TMDB, откройте этот адрес в браузере компьютера, на котором запущен Cinebox.'),
        add(el('p', ''), el('code', '', setupUrl)),
        action('Проверить состояние', function (event, control) {
          control.textContent = 'Проверяем…';
          control.disabled = true;
          context.load('/api/settings', null, function (error, received) {
            if (error) {
              control.disabled = false;
              control.textContent = 'Проверить состояние';
              ui.toast(error);
              return;
            }
            control.disabled = false;
            state.settings = received;
            rerender();
            ui.toast(received.tmdb ? 'Ключ TMDB сохранён.' : 'Ключ TMDB ещё не введён.');
          });
        }, 'refresh-config'));
    }

    add(page, add(el('footer', 'tmdb'),
      el('img', '', null, { src: '/cinebox/tmdb.svg', alt: 'The Movie Database' }),
      el('p', '', 'This product uses the TMDB API but is not endorsed or certified by TMDB.'),
      el('p', '', 'Cinebox Web · адаптация Cinebox от dexsper · GPL-3.0')));
  }

  function flavors() {
    var values = [{ label: 'Оригинал', value: 'original' }];
    if (state.settings.conversion) {
      ['1080', '720', '480'].forEach(function (value) { values.push({ value: value, label: 'До ' + value + 'p' }); });
    }
    return values;
  }

  function connectionForm(context, panel) {
    var settings = state.settings;
    var fields = el('div', 'form-grid');
    var selectors = el('div', 'actions');
    var results = el('p', 'status', '', { role: 'status' });
    var inputs = {};
    var clears = {};
    var provider = settings.indexer || 'none';
    var providerNames = { none: 'Отключён', jackett: 'Jackett', prowlarr: 'Prowlarr' };
    var busy = false;

    function field(key, label, placeholder, secret) {
      var input = el('input', '', null, { type: secret ? 'password' : 'text', 'data-key': 'setting-' + key, autocomplete: 'off' });
      var wrap = el('label', 'field', label);
      input.value = secret ? '' : settings[key] || '';
      input.placeholder = secret && settings[key + 'Set'] ? 'Уже сохранён' : placeholder;
      inputs[key] = input;
      add(fields, add(wrap, input));
      if (secret && settings[key + 'Set']) {
        var clear = el('input', '', null, { type: 'checkbox', 'data-key': 'clear-' + key });
        clears[key] = clear;
        var clearLabel = add(el('label', 'check'), clear, document.createTextNode('Очистить: ' + label));
        add(panel, clearLabel);
      }
    }

    function saved(test) {
      if (busy) return;
      busy = true;
      var body = { indexer: provider, clear: [] };
      Object.keys(inputs).forEach(function (key) { body[key] = inputs[key].value; });
      Object.keys(clears).forEach(function (key) { if (clears[key].checked) body.clear.push(key); });
      results.textContent = test ? 'Сохраняем и проверяем подключение…' : 'Сохраняем…';
      context.load('/api/settings', null, function (error, reply) {
        busy = false;
        if (error) { results.textContent = error; return; }
        state.settings = reply;
        if (test) {
          busy = true;
          context.load('/api/test', null, function (problem, response) {
            busy = false;
            results.textContent = problem || response.message;
          }, { service: test });
        } else {
          rerender();
          ui.toast('Подключения сохранены.');
        }
      }, body);
    }

    var providerButton = btn('Индексатор: ' + providerNames[provider], function () {
      ui.choices('Индексатор', Object.keys(providerNames).map(function (value) { return { label: providerNames[value], value: value }; }), function (value) {
        provider = value;
        providerButton.textContent = 'Индексатор: ' + providerNames[value];
      });
    }, { key: 'provider' });
    add(panel, add(selectors, providerButton), fields);
    field('tmdbKey', 'Ключ или токен TMDB', 'API Key или Read Access Token', true);
    field('indexerUrl', 'Базовый адрес индексатора', 'http://127.0.0.1:9117 или :9696');
    field('indexerKey', 'Ключ Jackett / Prowlarr', 'API Key', true);
    field('indexerIds', 'ID индексаторов Prowlarr', 'Необязательно, например 1, 3');
    field('torrUrl', 'Базовый адрес TorrServer', 'http://127.0.0.1:8090');
    field('torrUser', 'Логин TorrServer', 'Необязательно');
    field('torrPassword', 'Пароль TorrServer', 'Необязательно', true);
    add(panel, add(el('div', 'actions'),
      action('Сохранить', function () { saved(); }, 'save-settings', true),
      action('Проверить TMDB', function () { saved('tmdb'); }, 'test-tmdb'),
      action('Проверить индексатор', function () { saved('indexer'); }, 'test-indexer'),
      action('Проверить TorrServer', function () { saved('torr'); }, 'test-torr')), results);
  }

  var screens = {
    home: home, browse: showBrowse, search: search, collections: search, title: showTitle, season: seasonScreen,
    releases: releases, files: filesScreen, my: my, settings: settingsScreenRender
  };

  function topNav(name, run) {
    var control = ui.btn(sections[name], run, { key: 'nav-' + name, className: 'nav-item' });
    state.nav[name] = control;
    navigation.appendChild(control);
  }

  document.getElementById('brand').addEventListener('click', function () { navigate('home'); });
  topNav('home', function () { navigate('home'); });
  ['movie', 'tv', 'animation'].forEach(function (name) { topNav(name, function () { browse(name); }); });
  topNav('collections', function () { navigate('collections'); });
  topNav('my', function () { navigate('my'); });
  add(tools,
    btn('⌕ Поиск', function () { navigate('search'); }, { key: 'nav-search', className: 'tool' }),
    btn('⚙', settingsScreen, { key: 'settings', label: 'Настройки', className: 'settings-icon' }));
  if ('scrollRestoration' in browserHistory) browserHistory.scrollRestoration = 'manual';
  window.addEventListener('popstate', restoreRoute);
  request('/api/settings', null, function (error, settings) {
    if (!error) state.settings = settings;
    if (current()) rerender();
    else restoreRoute();
    if (error) ui.toast(error);
  });
}());
