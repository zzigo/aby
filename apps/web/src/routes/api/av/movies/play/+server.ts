import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AbyError, api, ownerFor } from '$lib/server/errors';
import { artifactUrl, assertAbyObjectKey } from '$lib/server/storage';
import { _signMovieStreamUrl } from '../stream/+server';
import type { RequestHandler } from './$types';

const execFileAsync = promisify(execFile);

export interface MovieAudioTrack {
  index: number;
  audioIndex: number;
  lang: string;
  label: string;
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
  ita: 'Italiano',
  und: 'Audio',
};

const probeCache = new Map<string, { audioTracks: MovieAudioTrack[]; durationSec: number }>();

async function probeAudioTracks(mp4Key: string, signedUrl: string): Promise<{ audioTracks: MovieAudioTrack[]; durationSec: number }> {
  const cached = probeCache.get(mp4Key);
  if (cached) return cached;

  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-show_entries', 'format=duration:stream=index,codec_type:stream_tags=language,title',
        '-of', 'json',
        signedUrl,
      ],
      { timeout: 10000 },
    );
    const parsed = JSON.parse(stdout);
    const durationSec = Number(parsed?.format?.duration || 0);
    const streams: any[] = parsed?.streams || [];
    const audioTracks: MovieAudioTrack[] = [];
    let audioIndex = 0;
    for (const s of streams) {
      if (s.codec_type !== 'audio') continue;
      const lang = String(s.tags?.language || 'und').toLowerCase();
      const baseLabel = LANG_LABELS[lang] ?? lang.toUpperCase();
      const sameCount = audioTracks.filter((t) => t.lang === lang).length;
      audioTracks.push({
        index: Number(s.index),
        audioIndex,
        lang,
        label: sameCount > 0 ? `${baseLabel} ${sameCount + 1}` : baseLabel,
      });
      audioIndex += 1;
    }
    const result = { audioTracks, durationSec };
    probeCache.set(mp4Key, result);
    return result;
  } catch {
    return { audioTracks: [], durationSec: 0 };
  }
}

export const GET: RequestHandler = (event) =>
  api('av.movies.play', async () => {
    ownerFor(event);
    const rawKey = event.url.searchParams.get('key') ?? '';
    const mp4Key = assertAbyObjectKey(rawKey, 'aby/mov/');
    if (!mp4Key.toLowerCase().endsWith('.mp4')) {
      throw new AbyError('invalid_movie_key', 'Only canonical MP4 files are supported', 400);
    }
    const { url, expiresAt } = await artifactUrl(mp4Key, 'video/mp4', 6 * 3600);
    const { audioTracks, durationSec } = await probeAudioTracks(mp4Key, url);
    const streamUrl = _signMovieStreamUrl(mp4Key, 6 * 3600);
    return {
      videoUrl: streamUrl,
      directUrl: url,
      expiresAt,
      durationSec,
      audioTracks: audioTracks.map((t) => ({
        ...t,
        fallbackUrl: `/api/av/movies/audio?key=${encodeURIComponent(mp4Key)}&track=${t.audioIndex}`,
      })),
    };
  });
