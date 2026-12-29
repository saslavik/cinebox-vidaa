/* SPDX-License-Identifier: GPL-3.0-only */
(function () {
  'use strict';

  var browseTitles = {
    movie: 'Фильмы', tv: 'Сериалы', animation: 'Мультфильмы', trending: 'В тренде',
    acclaimed: 'Высокие оценки', scifi: 'Миры фантастики', family: 'Семейный вечер',
    documentary: 'Реальные истории', comedy: 'Комедии', thriller: 'Триллеры'
  };

  function decode(value) {
    try { return decodeURIComponent(value.replace(/\+/g, ' ')); }
    catch (error) { return ''; }
  }

  function integer(value, min, max) {
    var number = Number(value);
    return /^\d+$/.test(value) && number >= min && number <= max ? number : undefined;
  }

  function oneOf(value, options) {
    return options.indexOf(value) !== -1 ? value : undefined;
  }

  function read(search) {
    var params = Object.create(null);
    search.slice(1).split('&').forEach(function (pair) {
      var separator = pair.indexOf('=');
      if (separator >= 0) params[decode(pair.slice(0, separator))] = decode(pair.slice(separator + 1));
    });
    var view = params.view || (params.section ? 'browse' : 'home');
    var page = integer(params.page, 1, 500) || 1;
    var kind = oneOf(params.kind, ['movie', 'tv', 'collection']);
    var id = integer(params.id, 1, 9999999999);
    var item = kind && id ? { kind: kind, id: id } : undefined;
    var season = integer(params.season, 0, 999);
    var episode = season == null ? undefined : integer(params.episode, 1, 9999);
    var q = (params.q || '').trim();

    if (view === 'browse' && Object.prototype.hasOwnProperty.call(browseTitles, params.section)) {
      return { name: view, data: {
        section: params.section, page: page, kind: params.section === 'animation' && kind !== 'collection' ? kind : undefined,
        genre: integer(params.genre, 1, 99999), year: integer(params.year, 1870, 2100), rating: integer(params.rating, 6, 9),
        sort: oneOf(params.sort, ['popularity.desc', 'vote_average.desc', 'date.desc'])
      } };
    }
    if (view === 'search' || view === 'collections') {
      return { name: view, data: { q: q.slice(0, 140), page: page, kind: view === 'search' && kind !== 'collection' ? kind : undefined } };
    }
    if (view === 'title' && item) return { name: view, data: { item: item } };
    if (view === 'season' && item && kind === 'tv' && season != null) {
      return { name: view, data: { item: item, season: { number: season } } };
    }
    if (view === 'releases') {
      return { name: view, data: { item: item, season: season, episode: episode, query: q.slice(0, 180), quality: integer(params.quality, 1, 9999) } };
    }
    if (view === 'files' && /^[a-f\d]{40}(?:[a-f\d]{24})?$/i.test(params.hash)) {
      return { name: view, data: { hash: params.hash.toLowerCase(), item: item, season: season, episode: episode } };
    }
    if (view === 'my') {
      var tab = oneOf(params.tab, ['favorites', 'history', 'library']);
      return { name: view, data: { tab: tab, item: tab === 'library' ? item : undefined } };
    }
    return { name: view === 'settings' ? view : 'home', data: {} };
  }

  function href(route) {
    var name = route.name;
    var data = route.data;
    var params = {};
    if (name === 'home') return '/';
    if (name === 'browse') {
      params.section = data.section;
      params.genre = data.genre;
      params.year = data.year;
      params.rating = data.rating;
      params.sort = data.sort;
    } else params.view = name;
    if (data.kind) params.kind = data.kind;
    if (data.item) {
      params.kind = data.item.kind;
      params.id = data.item.id;
    }
    if (data.page > 1) params.page = data.page;
    if (data.season != null) params.season = name === 'season' ? data.season.number : data.season;
    if (data.episode) params.episode = data.episode;
    if (name === 'search' || name === 'collections') params.q = data.q;
    if (name === 'releases') {
      params.q = data.query;
      if (data.quality) params.quality = data.quality;
    }
    if (name === 'files') params.hash = data.hash;
    if (name === 'my') params.tab = data.tab;
    return '/?' + window.CineUI.encode(params);
  }

  window.CineRoutes = { read: read, href: href, browseTitles: browseTitles };
}());
