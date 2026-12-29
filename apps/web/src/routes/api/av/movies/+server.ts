import { api, ownerFor } from '$lib/server/errors';
import { artifactUrl, listWasabiObjectsUnderPrefix } from '$lib/server/storage';
import type { RequestHandler } from './$types';

export interface MinimalMovie {
  id: string;
  title: string;
  year: number | null;
  director: string;
  mp4Key: string;
  sizeBytes: number;
  posterUrl: string | null;
  subtitles: Array<{ key: string; lang: string; label: string; url: string }>;
}

const LANG_LABELS: Record<string, string> = {
  eng: 'English',
  en: 'English',
  spa: 'Español',
  es: 'Español',
  fra: 'Français',
  fr: 'Français',
  fre: 'Français',
  rus: 'Русский',
  ru: 'Русский',
  ger: 'Deutsch',
  deu: 'Deutsch',
  de: 'Deutsch',
  ita: 'Italiano',
  it: 'Italiano',
  dan: 'Dansk',
  ukr: 'Українська',
  und: 'Original',
};

const DIRECTOR_NAMES: Record<string, string> = {
  tourneur: 'Jacques Tourneur',
  skolimowski: 'Jerzy Skolimowski',
  baumbach: 'Noah Baumbach',
  daniels: 'Daniels',
  sanders: 'Rupert Sanders',
  franju: 'Georges Franju',
  cronenberg: 'David Cronenberg',
  korine: 'Harmony Korine',
  campion: 'Jane Campion',
  cassavetes: 'John Cassavetes',
  gilliam: 'Terry Gilliam',
  harvey: 'Herk Harvey',
  corbiau: 'Gérard Corbiau',
  tati: 'Jacques Tati',
};

function formatDirector(slug: string): string {
  const low = slug.trim().toLowerCase();
  if (DIRECTOR_NAMES[low]) return DIRECTOR_NAMES[low];
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function parseSubtitleLang(filename: string): { lang: string; label: string } {
  // e.g. "Cat People.eng.vtt" or "Everything Everywhere All at Once.eng.2.vtt"
  const parts = filename.replace(/\.vtt$/i, '').split('.');
  let lang = 'und';
  let extra = '';
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    const p = parts[i].toLowerCase();
    if (/^\d+$/.test(p)) {
      extra = ` (${p})`;
      continue;
    }
    if (/^[a-z]{2,3}$/.test(p)) {
      lang = p;
      break;
    }
  }
  const base = LANG_LABELS[lang] ?? lang.toUpperCase();
  return { lang, label: `${base}${extra}` };
}

export const GET: RequestHandler = (event) =>
  api('av.movies.list', async () => {
    ownerFor(event);
    const objects = await listWasabiObjectsUnderPrefix('aby/mov');

    const byDir = new Map<string, Array<{ key: string; sizeBytes: number }>>();
    for (const obj of objects) {
      if (obj.key.includes('/.aby-proxies/') || obj.key.endsWith('.DS_Store')) continue;
      const slash = obj.key.lastIndexOf('/');
      const dir = slash >= 0 ? obj.key.slice(0, slash) : 'aby/mov';
      const list = byDir.get(dir) ?? [];
      list.push(obj);
      byDir.set(dir, list);
    }

    const movies: MinimalMovie[] = [];

    for (const [dir, files] of byDir.entries()) {
      const mp4s = files.filter((f) => f.key.toLowerCase().endsWith('.mp4'));
      if (!mp4s.length) continue;

      const posterObj = files.find((f) => /(^|\/)poster\.(jpe?g|png|webp)$/i.test(f.key));
      const posterUrl = posterObj
        ? (await artifactUrl(posterObj.key, 'image/jpeg')).url
        : null;

      const vttObjs = files
        .filter((f) => f.key.toLowerCase().endsWith('.vtt'))
        .sort((a, b) => a.key.localeCompare(b.key));

      const relParts = dir.replace(/^aby\/mov\/?/, '').split('/').filter(Boolean);
      const directorSlug = relParts.length >= 2 ? relParts[0] : '';
      const folderName = relParts[relParts.length - 1] ?? '';

      for (const mp4 of mp4s) {
        const baseName = mp4.key.slice(mp4.key.lastIndexOf('/') + 1).replace(/\.mp4$/i, '');
        const yearMatch = folderName.match(/^(\d{4})\s*-\s*(.+)$/);
        const year = yearMatch ? Number(yearMatch[1]) : null;
        const title = baseName || (yearMatch ? yearMatch[2].trim() : folderName);

        const subtitles = vttObjs.map((v) => {
          const vBase = v.key.slice(v.key.lastIndexOf('/') + 1);
          const { lang, label } = parseSubtitleLang(vBase);
          return {
            key: v.key,
            lang,
            label,
            url: `/api/av/movies/vtt?key=${encodeURIComponent(v.key)}`,
          };
        });

        movies.push({
          id: mp4.key,
          title,
          year,
          director: directorSlug ? formatDirector(directorSlug) : '',
          mp4Key: mp4.key,
          sizeBytes: mp4.sizeBytes,
          posterUrl,
          subtitles,
        });
      }
    }

    movies.sort((a, b) => a.title.localeCompare(b.title));
    return { movies };
  });
