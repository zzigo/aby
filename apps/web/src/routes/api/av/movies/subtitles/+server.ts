import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AbyError, api, jsonBody, ownerFor } from '$lib/server/errors';
import { readConfig } from '$lib/server/config';
import { downloadOpenSubtitleVtt } from '$lib/server/open-subtitles';
import { assertAbyObjectKey, uploadWasabiArtifact } from '$lib/server/storage';
import type { RequestHandler } from './$types';

const LANG_MAP_3: Record<string, string> = {
  en: 'eng',
  es: 'spa',
  fr: 'fra',
  ru: 'rus',
  de: 'ger',
  it: 'ita',
  pt: 'por',
};

const LANG_LABELS: Record<string, string> = {
  eng: 'English',
  spa: 'Español',
  fra: 'Français',
  rus: 'Русский',
  ger: 'Deutsch',
  ita: 'Italiano',
  por: 'Português',
};

export const GET: RequestHandler = (event) =>
  api('av.movies.subtitles.search', async () => {
    ownerFor(event);
    const config = readConfig();
    if (!config.OPENSUBTITLES_API_KEY) {
      throw new AbyError('opensubtitles_not_configured', 'OpenSubtitles API key not configured', 503);
    }

    const title = (event.url.searchParams.get('title') ?? '').replace(/\s*\(colorized\)\s*/i, '').trim();
    const year = (event.url.searchParams.get('year') ?? '').trim();
    const imdbId = (event.url.searchParams.get('imdbId') ?? '').replace(/^tt/i, '').trim();
    const langs = (event.url.searchParams.get('langs') ?? 'es,en,fr').trim();

    const url = new URL('https://api.opensubtitles.com/api/v1/subtitles');
    if (imdbId && /^\d+$/.test(imdbId)) url.searchParams.set('imdb_id', imdbId);
    else if (title) url.searchParams.set('query', title);
    else throw new AbyError('missing_query', 'Title or IMDb ID required', 400);

    url.searchParams.set('languages', langs);
    url.searchParams.set('type', 'movie');
    if (year && /^\d{4}$/.test(year)) url.searchParams.set('year', year);

    const res = await fetch(url, {
      headers: { 'Api-Key': config.OPENSUBTITLES_API_KEY, 'User-Agent': 'Aby v0.1' },
      signal: AbortSignal.timeout(10000),
    });
    const body = (await res.json()) as any;
    if (!res.ok) {
      throw new AbyError('opensubtitles_search_failed', body.message ?? `OpenSubtitles returned ${res.status}`, 502);
    }

    const candidates: Array<{
      fileId: number;
      lang: string;
      release: string;
      downloads: number;
      hearingImpaired: boolean;
    }> = [];

    for (const item of body.data ?? []) {
      const attrs = item.attributes ?? {};
      for (const f of attrs.files ?? []) {
        if (!Number.isInteger(f.file_id)) continue;
        candidates.push({
          fileId: f.file_id,
          lang: String(attrs.language || 'en').toLowerCase(),
          release: String(attrs.release || f.file_name || `Subtitle ${f.file_id}`),
          downloads: Number(attrs.download_count ?? attrs.new_download_count ?? 0),
          hearingImpaired: Boolean(attrs.hearing_impaired),
        });
      }
    }

    candidates.sort((a, b) => b.downloads - a.downloads);
    const perLang = new Map<string, number>();
    const filtered = candidates.filter((c) => {
      const n = perLang.get(c.lang) ?? 0;
      perLang.set(c.lang, n + 1);
      return n < 5;
    });

    return { candidates: filtered.slice(0, 15) };
  });

export const POST: RequestHandler = (event) =>
  api('av.movies.subtitles.install', async () => {
    ownerFor(event);
    const body = (await jsonBody(event)) as {
      mp4Key?: string;
      fileId?: number;
      lang?: string;
      title?: string;
    };
    const mp4Key = assertAbyObjectKey(String(body.mp4Key || ''), 'aby/mov/');
    const fileId = Number(body.fileId);
    if (!Number.isInteger(fileId) || fileId <= 0) {
      throw new AbyError('invalid_file_id', 'Invalid OpenSubtitles fileId', 400);
    }

    const vttText = await downloadOpenSubtitleVtt(fileId);
    const rawLang = String(body.lang || 'en').toLowerCase();
    const lang3 = LANG_MAP_3[rawLang] ?? (rawLang.length === 3 ? rawLang : 'und');
    const dir = mp4Key.slice(0, mp4Key.lastIndexOf('/'));
    const baseName = (body.title || mp4Key.slice(mp4Key.lastIndexOf('/') + 1).replace(/\.mp4$/i, '')).trim();
    const vttKey = `${dir}/${baseName}.${lang3}.vtt`;

    const tmpPath = path.join('/tmp', `aby-sub-${randomUUID()}.vtt`);
    try {
      await fs.writeFile(tmpPath, vttText, 'utf8');
      await uploadWasabiArtifact(vttKey, tmpPath, 'text/vtt; charset=utf-8');
    } finally {
      await fs.unlink(tmpPath).catch(() => {});
    }

    return {
      subtitle: {
        key: vttKey,
        lang: lang3,
        label: LANG_LABELS[lang3] ?? lang3.toUpperCase(),
        url: `/api/av/movies/vtt?key=${encodeURIComponent(vttKey)}`,
      },
    };
  });
