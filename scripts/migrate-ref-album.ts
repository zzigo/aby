#!/usr/bin/env bun
/**
 * Canonical single-album migration runner for Aby (run from /opt/apps/aby on Hetzner):
 *   cd /opt/apps/aby && /home/zz/.bun/bin/bun --env-file=.env scripts/migrate-ref-album.ts \
 *     --source "ref/12/Mastri Leoninus e Perotinus/Notre Dame Organa 01 - Leonin - Viderunt Omnes.mp3" \
 *     --collection "12" \
 *     --creator "Léonin & Pérotin" \
 *     --work "Notre Dame Organa"
 *
 * Automatically:
 *  1. Runs Aby's inspectWasabiSource (ffprobe, SHA-256, AcoustID, MusicBrainz, Cover Art Archive, Wikidata)
 *  2. Enriches with Discogs (cover art, performers/credits, recording companies, formats, mics/technique notes, genres/styles)
 *  3. Promotes all album tracks to canonical aby/aud/... with byte & SHA-256 verification
 *  4. Commits Work -> Album -> Recordings -> Assets into Aby PostgreSQL
 */
import { inspectWasabiSource } from '../apps/web/src/lib/server/ingest';
import { searchDiscogsRelease, getDiscogsRelease } from '../apps/web/src/lib/server/discogs';
import { applyDiscogsToIngestPreview } from '../apps/web/src/lib/server/ingest-discogs';
import { promoteIngestCandidate } from '../apps/web/src/lib/server/promotion';
import { getRepository } from '../apps/web/src/lib/server/repository';

function arg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const sourceObjectKey = arg('--source');
const collectionCode = arg('--collection');
const creatorDisplay = arg('--creator');
const workTitle = arg('--work');
const ownerId = arg('--owner') ?? '30iyovrlwm2q';
const discogsIdOverride = arg('--discogs-id');
const dryRun = process.argv.includes('--dry-run');

if (!sourceObjectKey || !collectionCode || !creatorDisplay || !workTitle) {
  console.error('Usage: migrate-ref-album.ts --source <ref/...> --collection <code> --creator <name> --work <title> [--discogs-id <id>] [--dry-run]');
  process.exit(1);
}

const repo = getRepository();

// 1. Inspect source in Wasabi
let preview = await inspectWasabiSource(ownerId, {
  mediaKind: 'aud',
  sourceObjectKey,
  collectionCode,
  creatorDisplay,
  workTitle,
  analyze: false
}, repo);

// 2. Automatically enrich with Discogs (cover + credits/performers + recording/mics/technique notes)
let discogsCandidate = null;
try {
  if (discogsIdOverride) {
    discogsCandidate = await getDiscogsRelease(discogsIdOverride);
  } else {
    discogsCandidate = await searchDiscogsRelease({
      creator: preview.candidateMetadata.albumArtist || preview.candidateMetadata.creator || creatorDisplay,
      albumTitle: preview.candidateMetadata.albumTitle || workTitle,
      year: preview.candidateMetadata.releaseDate
    });
  }
  if (discogsCandidate) {
    preview = applyDiscogsToIngestPreview(preview, discogsCandidate);
    await repo.updatePreviewMetadata(ownerId, preview.id, preview.candidateMetadata);
  }
} catch (error) {
  console.warn('[Discogs] Enrichment skipped:', error instanceof Error ? error.message : String(error));
}

if (dryRun) {
  console.log(JSON.stringify({
    dryRun: true,
    previewId: preview.id,
    albumTitle: preview.candidateMetadata.albumTitle,
    creator: preview.candidateMetadata.creator,
    coverUrl: preview.candidateMetadata.imageCandidates?.[0]?.url,
    discogsUrl: discogsCandidate?.canonicalUrl,
    creditsCount: preview.candidateMetadata.roles?.length ?? 0,
    hasNotes: Boolean(preview.candidateMetadata.albumNotes),
    tracks: preview.candidateMetadata.tracks?.length ?? 1
  }, null, 2));
  process.exit(0);
}

// 3. Promote to canonical Wasabi path & verify SHA-256
const promoted = await promoteIngestCandidate(ownerId, preview.id, repo);

// 4. Commit to Aby PostgreSQL
const meta = promoted.preview.candidateMetadata;
const asset = await repo.commitPreview(
  ownerId,
  preview.id,
  workTitle,
  meta.recordingTitle,
  meta.albumTitle,
  meta.creator,
  meta.date,
  meta.releaseDate,
  meta.label,
  meta.catalogNumber,
  meta.tracks
);

console.log(JSON.stringify({
  committed: true,
  assetId: asset.id,
  workId: asset.workId,
  albumId: asset.albumId,
  objectKey: asset.objectKey,
  tracksPromoted: meta.tracks?.length ?? 1,
  coverUrl: meta.imageCandidates?.[0]?.url ?? null,
  discogsUrl: discogsCandidate?.canonicalUrl ?? null,
  creditsCount: meta.roles?.length ?? 0,
  sourceRetirement: promoted.sourceRetirement
}, null, 2));
process.exit(0);
