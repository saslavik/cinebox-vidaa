'use strict';

const { AppError, endpoint, remote, text, integer } = require('./http');

const picks = [
  { key: 'acclaimed', name: 'Высокие оценки', caption: 'Фильмы с рейтингом от 7,5', genre: 0, rating: 7.5, sort: 'vote_average.desc', tone: 'plum' },
  { key: 'scifi', name: 'Миры фантастики', caption: 'Научная фантастика', genre: 878, tone: 'blue' },
  { key: 'family', name: 'Семейный вечер', caption: 'Фильмы для всей семьи', genre: 10751, tone: 'amber' },
  { key: 'documentary', name: 'Реальные истории', caption: 'Документальное кино', genre: 99, tone: 'green' },
  { key: 'comedy', name: 'Комедии', caption: 'Лёгкое кино на вечер', genre: 35, tone: 'rose' },
  { key: 'thriller', name: 'Триллеры', caption: 'Детективы и напряжение', genre: 53, tone: 'slate' }
];

function entry(value, fallback) {
  const kind = value.media_type || fallback;
  if (!['movie', 'tv', 'collection'].includes(kind) || !Number.isInteger(value.id) || value.adult) return null;
  const date = text(value.release_date || value.first_air_date, 10);
  const score = Number(value.vote_average) || 0;
  return {
    id: value.id, kind, title: text(value.title || value.name) || 'Без названия',
    original: text(value.original_title || value.original_name), year: date.slice(0, 4), date,
    overview: text(value.overview, 3000), rating: Math.round(score * 10) / 10,
    poster: image('w342', value.poster_path), backdrop: image('w1280', value.backdrop_path)
  };
}

function image(size, file) {
  return typeof file === 'string' && /^\/[\w-]+\.(?:jpg|png|webp)$/i.test(file) ? '/art/' + size + file : '';
}

function list(rows, kind, limit = 20) {
  return (Array.isArray(rows) ? rows : []).map((row) => entry(row, kind)).filter(Boolean).slice(0, limit);
}

function createCatalog(settings, base = 'https://api.themoviedb.org/3') {
  const cache = new Map();
  let lastKey;
  function tmdb(path, params = {}) {
    const key = settings.get().tmdbKey;
    if (!key) throw new AppError(503, 'Для каталога добавьте ключ TMDB в настройках на компьютере.');
    if (key !== lastKey) {
      cache.clear();
      lastKey = key;
    }
    const apiKey = /^[a-f0-9]{32}$/i.test(key);
    const url = endpoint(base, path, { language: 'ru-RU', ...params, ...(apiKey && { api_key: key }) });
    const cacheKey = path + JSON.stringify(params);
    const cached = cache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return cached.promise;
    const promise = remote(url, { service: 'TMDB', options: { headers: apiKey ? {} : { Authorization: 'Bearer ' + key } } })
      .catch((error) => {
        if (cache.get(cacheKey)?.promise === promise) cache.delete(cacheKey);
        throw error;
      });
    cache.delete(cacheKey);
    cache.set(cacheKey, { promise, expires: Date.now() + 5 * 60 * 1000 });
    if (cache.size > 120) cache.delete(cache.keys().next().value);
    return promise;
  }

  async function home() {
    const definitions = [
      ['В тренде', 'trending/all/week', '', 'trending'],
      ['Популярные фильмы', 'movie/popular', 'movie', 'movie'],
      ['Популярные сериалы', 'tv/popular', 'tv', 'tv'],
      ['Мультфильмы', 'discover/movie', 'movie', 'animation', { with_genres: 16 }]
    ];
    const result = await Promise.allSettled(definitions.map(async ([name, path, kind, section, params]) => {
      const data = await tmdb(path, params);
      return { name, section, items: list(data.results, kind, 8) };
    }));
    const rows = result.filter((row) => row.status === 'fulfilled').map((row) => row.value);
    if (!rows.length) throw result[0].reason;
    const hero = rows.flatMap((row) => row.items).find((item) => item.backdrop && item.overview);
    return { rows, hero, partial: rows.length < definitions.length };
  }

  async function browse(query) {
    const section = query.get('section') || 'movie';
    const page = integer(query.get('page'), 1, 500, 1);
    const q = text(query.get('q'), 140);
    const year = integer(query.get('year'), 1870, 2100);
    const genre = integer(query.get('genre'), 1, 99999);
    const requestedSort = query.get('sort');
    const sort = ['popularity.desc', 'vote_average.desc', 'date.desc'].includes(requestedSort) ? requestedSort : 'popularity.desc';
    const rating = integer(query.get('rating'), 0, 9, 0);
    if (section === 'trending') {
      const data = await tmdb('trending/all/week', { page });
      return { items: list(data.results), page, pages: Math.min(data.total_pages || 1, 500) };
    }
    if (section === 'search' || section === 'collections') {
      if (!q) return { items: [], page: 1, pages: 1 };
      const type = section === 'collections' ? 'collection' : query.get('kind');
      const kind = ['movie', 'tv', 'collection'].includes(type) ? type : 'multi';
      const data = await tmdb('search/' + kind, { query: q, page, include_adult: false });
      return { items: list(data.results, kind), page, pages: Math.min(data.total_pages || 1, 500) };
    }

    const pick = picks.find((item) => item.key === section);
    if (!['movie', 'tv', 'animation'].includes(section) && !pick) throw new AppError(400, 'Неизвестный раздел каталога.');
    const kinds = section === 'animation' && !['movie', 'tv'].includes(query.get('kind'))
      ? ['movie', 'tv'] : [section === 'tv' || (section === 'animation' && query.get('kind') === 'tv') ? 'tv' : 'movie'];
    const result = await Promise.all(kinds.map(async (kind) => {
      const params = { page, include_adult: false, 'vote_average.gte': rating || pick?.rating, 'vote_count.gte': rating || pick?.rating || sort === 'vote_average.desc' ? 50 : undefined };
      params.sort_by = sort === 'date.desc' ? (kind === 'tv' ? 'first_air_date.desc' : 'primary_release_date.desc') : pick?.sort || sort;
      params[kind === 'tv' ? 'first_air_date_year' : 'primary_release_year'] = year;
      if (section === 'animation') params.with_genres = genre && genre !== 16 ? '16,' + genre : 16;
      else params.with_genres = genre || pick?.genre || undefined;
      if (sort === 'date.desc' && !year) {
        params[kind === 'tv' ? 'first_air_date.lte' : 'primary_release_date.lte'] = new Date().toISOString().slice(0, 10);
      }
      const data = await tmdb('discover/' + kind, params);
      return { items: list(data.results, kind), pages: Math.min(data.total_pages || 1, 500) };
    }));
    const items = result.flatMap((group) => page <= group.pages ? group.items : []);
    if (kinds.length > 1 && sort === 'date.desc') items.sort((a, b) => b.date.localeCompare(a.date));
    if (kinds.length > 1 && sort === 'vote_average.desc') items.sort((a, b) => b.rating - a.rating);
    return { items, page, pages: Math.max(...result.map((group) => group.pages)) };
  }

  async function genres(kind) {
    const result = await tmdb('genre/' + (kind === 'tv' ? 'tv' : 'movie') + '/list');
    return (result.genres || []).map((genre) => ({ id: genre.id, name: text(genre.name) }));
  }

  async function details(kind, id) {
    if (kind === 'collection') {
      const value = await tmdb('collection/' + id);
      return { ...entry(value, kind), parts: list(value.parts, 'movie', 150).sort((a, b) => a.date.localeCompare(b.date)) };
    }
    const value = await tmdb(kind + '/' + id, { append_to_response: 'credits,recommendations' });
    const canonical = entry(value, kind);
    if (!canonical) throw new AppError(404, 'Название недоступно.');
    return {
      ...canonical,
      genres: (value.genres || []).map((genre) => text(genre.name)),
      runtime: value.runtime || value.episode_run_time?.[0] || 0,
      cast: (value.credits?.cast || []).slice(0, 8).map((person) => text(person.name)),
      seasons: (value.seasons || []).map((season) => ({ number: season.season_number, title: text(season.name), count: season.episode_count })),
      related: list(value.recommendations?.results, kind, 8),
      collection: value.belongs_to_collection ? entry(value.belongs_to_collection, 'collection') : null
    };
  }

  async function season(id, number) {
    const value = await tmdb('tv/' + id + '/season/' + number);
    return (value.episodes || []).map((episode) => ({
      number: episode.episode_number, name: text(episode.name), overview: text(episode.overview, 550)
    }));
  }

  return { home, browse, genres, details, season, check: () => tmdb('configuration') };
}

module.exports = { createCatalog, picks };
