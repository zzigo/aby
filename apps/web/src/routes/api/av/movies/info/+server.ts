import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { api, ownerFor } from '$lib/server/errors';
import { readConfig } from '$lib/server/config';
import type { RequestHandler } from './$types';

const CACHE_DIR = '/tmp/aby-movie-info';

export interface MovieDbInfo {
  title: string;
  originalTitle: string;
  year: number | null;
  runtimeMin: number | null;
  tagline: string;
  overview: string;
  genres: string[];
  countries: string[];
  directors: string[];
  writers: string[];
  composers: string[];
  cinematography: string[];
  cast: Array<{ name: string; character: string }>;
  posterUrl: string | null;
  imdbId: string | null;
  tmdbId: string | null;
  voteAverage: number | null;
}

function tmdbHeaders(url: URL, config: ReturnType<typeof readConfig>): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (config.TMDB_READ_ACCESS_TOKEN) {
    headers.authorization = `Bearer ${config.TMDB_READ_ACCESS_TOKEN}`;
  } else if (config.TMDB_API_KEY) {
    url.searchParams.set('api_key', config.TMDB_API_KEY);
  }
  return headers;
}

async function fetchTmdbDetails(rawTitle: string, year?: number | null): Promise<MovieDbInfo | null> {
  const config = readConfig();
  if (!config.tmdbConfigured) return null;

  // Strip suffixes like "(Colorized)" or "— Film 1" for search
  const cleanTitle = rawTitle.replace(/\s*\(colorized\)\s*/i, '').replace(/\s*—\s*film\s*\d+/i, '').trim();

  const searchUrl = new URL('https://api.themoviedb.org/3/search/movie');
  searchUrl.searchParams.set('query', cleanTitle);
  searchUrl.searchParams.set('include_adult', 'false');
  searchUrl.searchParams.set('language', 'en-US');
  if (year) searchUrl.searchParams.set('primary_release_year', String(year));

  let res = await fetch(searchUrl, { headers: tmdbHeaders(searchUrl, config), signal: AbortSignal.timeout(8000) });
  let body = (res.ok ? await res.json() : {}) as { results?: Array<Record<string, any>> };

  if (!body.results?.length && year) {
    searchUrl.searchParams.delete('primary_release_year');
    res = await fetch(searchUrl, { headers: tmdbHeaders(searchUrl, config), signal: AbortSignal.timeout(8000) });
    body = (res.ok ? await res.json() : {}) as { results?: Array<Record<string, any>> };
  }

  const first = body.results?.[0];
  if (!first?.id) return null;

  const detailUrl = new URL(`https://api.themoviedb.org/3/movie/${first.id}`);
  detailUrl.searchParams.set('append_to_response', 'credits,external_ids');
  detailUrl.searchParams.set('language', 'en-US');
  const dRes = await fetch(detailUrl, { headers: tmdbHeaders(detailUrl, config), signal: AbortSignal.timeout(8000) });
  if (!dRes.ok) return null;
  const d = (await dRes.json()) as Record<string, any>;

  const crew: Array<Record<string, any>> = d.credits?.crew ?? [];
  const byJob = (jobs: string[]) =>
    [...new Set(crew.filter((c) => jobs.includes(String(c.job || '').toLowerCase())).map((c) => String(c.name)))];

  const cast: Array<{ name: string; character: string }> = (d.credits?.cast ?? [])
    .slice(0, 14)
    .map((c: Record<string, any>) => ({
      name: String(c.name || ''),
      character: String(c.character || ''),
    }))
    .filter((c: { name: string }) => Boolean(c.name));

  return {
    title: String(d.title || rawTitle),
    originalTitle: String(d.original_title || ''),
    year: d.release_date ? Number(String(d.release_date).slice(0, 4)) : (year ?? null),
    runtimeMin: Number(d.runtime) > 0 ? Number(d.runtime) : null,
    tagline: String(d.tagline || ''),
    overview: String(d.overview || ''),
    genres: (d.genres ?? []).map((g: any) => String(g.name)).filter(Boolean),
    countries: (d.production_countries ?? []).map((c: any) => String(c.name || c.iso_3166_1)).filter(Boolean),
    directors: byJob(['director']),
    writers: byJob(['screenplay', 'writer', 'story']),
    composers: byJob(['original music composer', 'music', 'composer']),
    cinematography: byJob(['director of photography', 'cinematography']),
    cast,
    posterUrl: d.poster_path ? `https://image.tmdb.org/t/p/w500${String(d.poster_path)}` : null,
    imdbId: d.external_ids?.imdb_id ? String(d.external_ids.imdb_id) : (d.imdb_id ? String(d.imdb_id) : null),
    tmdbId: String(d.id),
    voteAverage: Number(d.vote_average) > 0 ? Math.round(Number(d.vote_average) * 10) / 10 : null,
  };
}

export const GET: RequestHandler = (event) =>
  api('av.movies.info', async () => {
    ownerFor(event);
    const title = (event.url.searchParams.get('title') ?? '').trim();
    const yearParam = event.url.searchParams.get('year');
    const year = yearParam && /^\d{4}$/.test(yearParam) ? Number(yearParam) : null;
    if (!title) return { info: null };

    await fs.mkdir(CACHE_DIR, { recursive: true });
    const cacheKey = createHash('sha1').update(`${title.toLowerCase()}#${year ?? ''}`).digest('hex');
    const cachePath = path.join(CACHE_DIR, `${cacheKey}.json`);

    try {
      const cached = JSON.parse(await fs.readFile(cachePath, 'utf8'));
      return { info: cached };
    } catch { /* cache miss */ }

    const info = await fetchTmdbDetails(title, year);
    if (info) {
      await fs.writeFile(cachePath, JSON.stringify(info), 'utf8').catch(() => {});
    }
    return { info };
  });
