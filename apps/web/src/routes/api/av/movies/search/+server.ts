import fs from 'node:fs/promises';
import { AbyError, api, ownerFor } from '$lib/server/errors';
import type { RequestHandler } from './$types';

export interface CinemaTorrentHit {
  id: string;
  source: 'yts' | 'prowlarr' | 'bitmagnet' | 'knaben';
  indexer: string;
  title: string;
  year: number | null;
  quality: string;
  languages: string[];
  sizeBytes: number;
  seeders: number;
  magnetUrl: string;
  infoHash: string;
  posterUrl: string | null;
  imdbId: string | null;
}

const PUBLIC_TRACKERS = [
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.openbittorrent.com:80',
  'udp://tracker.coppersurfer.tk:6969',
  'udp://glotorrents.pw:6969/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://torrent.gresille.org:80/announce',
];

function buildMagnet(hash: string, title: string): string {
  const cleanHash = hash.trim().toLowerCase();
  const tr = PUBLIC_TRACKERS.map((t) => `&tr=${encodeURIComponent(t)}`).join('');
  return `magnet:?xt=urn:btih:${cleanHash}&dn=${encodeURIComponent(title)}${tr}`;
}

function extractInfoHash(magnetOrHash: string): string {
  const m = magnetOrHash.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  if (m) return m[1].toLowerCase();
  if (/^[a-fA-F0-9]{40}$/.test(magnetOrHash.trim())) return magnetOrHash.trim().toLowerCase();
  return '';
}

function detectQuality(text: string): string {
  const m = text.match(/\b(2160p|4K|1080p|720p|480p|BDRip|BluRay|WEBRip|WEB-DL|DVDRip|REMUX)\b/i);
  return m ? m[1] : '';
}

function detectYear(text: string): number | null {
  const m = text.match(/\b(19[1-9]\d|20[0-2]\d)\b/);
  return m ? Number(m[1]) : null;
}

const LANG_CODE_MAP: Record<string, string> = {
  en: 'ENG', eng: 'ENG', english: 'ENG',
  es: 'SPA', spa: 'SPA', spanish: 'SPA', espanol: 'SPA', latino: 'SPA', castellano: 'SPA',
  fr: 'FRA', fra: 'FRA', fre: 'FRA', french: 'FRA', truefrench: 'FRA', vff: 'FRA', vf: 'FRA',
  ru: 'RUS', rus: 'RUS', russian: 'RUS',
  it: 'ITA', ita: 'ITA', italian: 'ITA',
  de: 'GER', ger: 'GER', deu: 'GER', german: 'GER',
  pt: 'POR', por: 'POR', portuguese: 'POR',
  ja: 'JPN', jpn: 'JPN', japanese: 'JPN',
  ko: 'KOR', kor: 'KOR', korean: 'KOR',
  zh: 'ZHO', chi: 'ZHO', chinese: 'ZHO',
  pl: 'POL', pol: 'POL',
  multi: 'MULTI', dual: 'DUAL',
};

function detectLanguages(text: string, fallbackLang?: string): string[] {
  const found = new Set<string>();
  const low = text.toLowerCase();
  if (fallbackLang) {
    const mapped = LANG_CODE_MAP[fallbackLang.toLowerCase()] || fallbackLang.toUpperCase();
    if (mapped) found.add(mapped);
  }
  const patterns: Array<[RegExp, string]> = [
    [/\b(multi)\b/i, 'MULTI'],
    [/\b(dual[\s.-]?audio|dual)\b/i, 'DUAL'],
    [/\b(eng|english)\b/i, 'ENG'],
    [/\b(rus|russian|dvo|mvo|avo|dub)\b/i, 'RUS'],
    [/\b(spa|spanish|latino|castellano|espa[ñn]ol)\b/i, 'SPA'],
    [/\b(fra|fre|french|truefrench|vff|vfq|vostfr)\b/i, 'FRA'],
    [/\b(ita|italian)\b/i, 'ITA'],
    [/\b(ger|german|deutsch)\b/i, 'GER'],
    [/\b(por|portuguese|dublado)\b/i, 'POR'],
    [/\b(jpn|japanese)\b/i, 'JPN'],
    [/\b(kor|korean)\b/i, 'KOR'],
    [/\b(vose)\b/i, 'VOSE'],
  ];
  for (const [re, code] of patterns) {
    if (re.test(low)) found.add(code);
  }
  return [...found];
}

let cachedProwlarrKey: string | null = null;
async function getProwlarrApiKey(): Promise<string> {
  if (process.env.PROWLARR_API_KEY) return process.env.PROWLARR_API_KEY.trim();
  if (cachedProwlarrKey) return cachedProwlarrKey;
  for (const cfgPath of ['/home/zz/aby-cinema-search/prowlarr/config.xml', '/opt/apps/aby-cinema-search/prowlarr/config.xml']) {
    try {
      const xml = await fs.readFile(cfgPath, 'utf8');
      const m = xml.match(/<ApiKey>([^<]+)<\/ApiKey>/);
      if (m?.[1]) {
        cachedProwlarrKey = m[1].trim();
        return cachedProwlarrKey;
      }
    } catch { /* ignore */ }
  }
  return '';
}

async function searchYts(query: string): Promise<CinemaTorrentHit[]> {
  const url = new URL('https://yts.mx/api/v2/list_movies.json');
  url.searchParams.set('query_term', query);
  url.searchParams.set('limit', '20');
  url.searchParams.set('sort_by', 'seeds');
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) return [];
  const body = (await res.json()) as any;
  const movies: any[] = body?.data?.movies ?? [];
  const hits: CinemaTorrentHit[] = [];
  for (const m of movies) {
    for (const t of m.torrents ?? []) {
      const hash = String(t.hash || '').toLowerCase();
      if (!hash) continue;
      const label = `${m.title} (${m.year}) [${t.quality} ${t.type || ''}]`.trim();
      hits.push({
        id: `yts:${hash}`,
        source: 'yts',
        indexer: 'YTS',
        title: String(m.title || ''),
        year: Number(m.year) || null,
        quality: [t.quality, t.type].filter(Boolean).join(' '),
        languages: detectLanguages(label, String(m.language || 'en')),
        sizeBytes: Number(t.size_bytes || 0),
        seeders: Number(t.seeds || 0),
        magnetUrl: buildMagnet(hash, label),
        infoHash: hash,
        posterUrl: m.medium_cover_image || m.small_cover_image || null,
        imdbId: m.imdb_code || null,
      });
    }
  }
  return hits;
}

async function searchKnaben(query: string): Promise<CinemaTorrentHit[]> {
  const res = await fetch('https://api.knaben.org/v1', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      search_field: 'title',
      query,
      category_id: 3000000, // Movies
      size: 25,
      order_by: 'seeders',
      order_direction: 'desc',
    }),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return [];
  const body = (await res.json()) as any;
  const hits: CinemaTorrentHit[] = [];
  for (const h of body?.hits ?? []) {
    const magnet = String(h.magnetUrl || (h.hash ? buildMagnet(String(h.hash), String(h.title || query)) : ''));
    const hash = extractInfoHash(magnet || String(h.hash || ''));
    if (!magnet) continue;
    const title = String(h.title || '');
    hits.push({
      id: `knaben:${hash || h.id || title}`,
      source: 'knaben',
      indexer: String(h.tracker || 'Knaben'),
      title,
      year: detectYear(title),
      quality: detectQuality(title),
      languages: detectLanguages(title),
      sizeBytes: Number(h.bytes || 0),
      seeders: Number(h.seeders || 0),
      magnetUrl: magnet,
      infoHash: hash,
      posterUrl: null,
      imdbId: null,
    });
  }
  return hits;
}

async function searchProwlarr(query: string): Promise<CinemaTorrentHit[]> {
  const apiKey = await getProwlarrApiKey();
  if (!apiKey) return [];
  const base = process.env.PROWLARR_URL || 'http://127.0.0.1:9696';
  const url = new URL('/api/v1/search', base);
  url.searchParams.set('query', query);
  url.searchParams.set('categories', '2000');
  url.searchParams.set('type', 'search');
  const res = await fetch(url, {
    headers: { 'X-Api-Key': apiKey },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return [];
  const arr = (await res.json()) as any[];
  const hits: CinemaTorrentHit[] = [];
  for (const r of arr ?? []) {
    const rawMagnet = String(r.magnetUrl || (r.infoHash ? buildMagnet(String(r.infoHash), String(r.title || query)) : ''));
    if (!rawMagnet.startsWith('magnet:')) continue;
    const hash = extractInfoHash(rawMagnet || String(r.infoHash || ''));
    const title = String(r.title || '');
    hits.push({
      id: `prowlarr:${hash || r.guid || title}`,
      source: 'prowlarr',
      indexer: String(r.indexer || 'Prowlarr'),
      title,
      year: detectYear(title),
      quality: detectQuality(title),
      languages: detectLanguages(title),
      sizeBytes: Number(r.size || 0),
      seeders: Number(r.seeders || 0),
      magnetUrl: rawMagnet,
      infoHash: hash,
      posterUrl: null,
      imdbId: r.imdbId ? `tt${String(r.imdbId).replace(/^tt/, '')}` : null,
    });
  }
  return hits;
}

async function searchBitmagnet(query: string): Promise<CinemaTorrentHit[]> {
  const base = process.env.BITMAGNET_URL || 'http://127.0.0.1:3333';
  const gql = `
    query ($q: String!) {
      torrentContent {
        search(input: { queryString: $q, limit: 25, facets: { contentType: { filter: [movie] } } }) {
          items {
            infoHash
            title
            torrent { name size seeders magnetUri }
            content { title releaseYear }
          }
        }
      }
    }
  `;
  const res = await fetch(`${base}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: gql, variables: { q: query } }),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return [];
  const body = (await res.json()) as any;
  const items: any[] = body?.data?.torrentContent?.search?.items ?? [];
  const hits: CinemaTorrentHit[] = [];
  for (const it of items) {
    const hash = String(it.infoHash || '').toLowerCase();
    const tName = String(it.torrent?.name || it.title || '');
    const magnet = String(it.torrent?.magnetUri || (hash ? buildMagnet(hash, tName) : ''));
    if (!magnet) continue;
    hits.push({
      id: `bitmagnet:${hash}`,
      source: 'bitmagnet',
      indexer: 'Bitmagnet DHT',
      title: String(it.content?.title || tName),
      year: Number(it.content?.releaseYear) || detectYear(tName),
      quality: detectQuality(tName),
      languages: detectLanguages(tName),
      sizeBytes: Number(it.torrent?.size || 0),
      seeders: Number(it.torrent?.seeders || 0),
      magnetUrl: magnet,
      infoHash: hash,
      posterUrl: null,
      imdbId: null,
    });
  }
  return hits;
}

export const GET: RequestHandler = (event) =>
  api('av.movies.search', async () => {
    ownerFor(event);
    const email = String(event.locals.user?.email || '').trim().toLowerCase();
    const allowlist = (process.env.ABY_TORRENT_ADMIN_EMAILS || 'lucianoazzigotti@gmail.com')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!email || !allowlist.includes(email)) {
      throw new AbyError('forbidden', 'Cinema torrent search is restricted to admin users', 403);
    }

    const q = (event.url.searchParams.get('q') ?? '').trim();
    if (q.length < 2) return { hits: [], sources: {} };

    const settled = await Promise.allSettled([
      searchYts(q),
      searchProwlarr(q),
      searchBitmagnet(q),
      searchKnaben(q),
    ]);

    const names = ['yts', 'prowlarr', 'bitmagnet', 'knaben'] as const;
    const sources: Record<string, number> = {};
    const byHash = new Map<string, CinemaTorrentHit>();
    const extras: CinemaTorrentHit[] = [];

    settled.forEach((res, idx) => {
      const list = res.status === 'fulfilled' ? res.value : [];
      sources[names[idx]] = list.length;
      for (const hit of list) {
        if (hit.infoHash) {
          const prev = byHash.get(hit.infoHash);
          if (!prev || hit.seeders > prev.seeders || (hit.posterUrl && !prev.posterUrl)) {
            byHash.set(hit.infoHash, {
              ...hit,
              posterUrl: hit.posterUrl || prev?.posterUrl || null,
              imdbId: hit.imdbId || prev?.imdbId || null,
            });
          }
        } else {
          extras.push(hit);
        }
      }
    });

    const hits = [...byHash.values(), ...extras].sort((a, b) => b.seeders - a.seeders);
    return { hits, sources };
  });
