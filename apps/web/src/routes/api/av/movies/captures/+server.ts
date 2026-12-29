import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AbyError, api, jsonBody, ownerFor } from '$lib/server/errors';
import { assertAbyObjectKey, readWasabiArtifactText, uploadWasabiArtifact } from '$lib/server/storage';
import type { RequestHandler } from './$types';

export interface MovieCaptureInterval {
  id: string;
  startSec: number;
  endSec: number;
  label: string;
  createdAt: string;
}

function capturesKeyFor(mp4Key: string): string {
  const dir = mp4Key.slice(0, mp4Key.lastIndexOf('/'));
  return `${dir}/captures.json`;
}

async function readCaptures(mp4Key: string): Promise<MovieCaptureInterval[]> {
  try {
    const raw = await readWasabiArtifactText(capturesKeyFor(mp4Key));
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeCaptures(mp4Key: string, list: MovieCaptureInterval[]): Promise<void> {
  const tmpPath = path.join('/tmp', `aby-cap-${randomUUID()}.json`);
  try {
    await fs.writeFile(tmpPath, JSON.stringify(list, null, 2), 'utf8');
    await uploadWasabiArtifact(capturesKeyFor(mp4Key), tmpPath, 'application/json');
  } finally {
    await fs.unlink(tmpPath).catch(() => {});
  }
}

export const GET: RequestHandler = (event) =>
  api('av.movies.captures.list', async () => {
    ownerFor(event);
    const mp4Key = assertAbyObjectKey(event.url.searchParams.get('key') ?? '', 'aby/mov/');
    return { captures: await readCaptures(mp4Key) };
  });

export const POST: RequestHandler = (event) =>
  api('av.movies.captures.create', async () => {
    ownerFor(event);
    const body = (await jsonBody(event)) as {
      mp4Key?: string;
      startSec?: number;
      endSec?: number;
      label?: string;
    };
    const mp4Key = assertAbyObjectKey(String(body.mp4Key || ''), 'aby/mov/');
    const startSec = Number(body.startSec);
    const endSec = Number(body.endSec);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) {
      throw new AbyError('invalid_interval', 'Capture end must be after start', 400);
    }

    const list = await readCaptures(mp4Key);
    const item: MovieCaptureInterval = {
      id: randomUUID(),
      startSec: Math.round(startSec * 10) / 10,
      endSec: Math.round(endSec * 10) / 10,
      label: String(body.label || '').trim() || `Clip ${list.length + 1}`,
      createdAt: new Date().toISOString(),
    };
    list.push(item);
    list.sort((a, b) => a.startSec - b.startSec);
    await writeCaptures(mp4Key, list);
    return { capture: item, captures: list };
  });

export const DELETE: RequestHandler = (event) =>
  api('av.movies.captures.delete', async () => {
    ownerFor(event);
    const mp4Key = assertAbyObjectKey(event.url.searchParams.get('key') ?? '', 'aby/mov/');
    const id = (event.url.searchParams.get('id') ?? '').trim();
    const list = (await readCaptures(mp4Key)).filter((c) => c.id !== id);
    await writeCaptures(mp4Key, list);
    return { captures: list };
  });
