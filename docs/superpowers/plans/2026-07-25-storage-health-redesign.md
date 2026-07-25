# STORAGE Health Scan + Resolvable Jobs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace STORAGE's synchronous, DB-metadata-only "anomaly refresh" with a real background health scan that HEAD-checks canonical (`aby/`) assets against Wasabi, add a manual dismiss for relocation jobs that never auto-clear, and clean up the source/destination column layout — per `docs/superpowers/specs/2026-07-25-storage-health-redesign-design.md`.

**Architecture:** A new `aby.health_scans` table + repository + fire-and-forget executor (mirrors the existing `media_relocation_operations` / `media-relocation-executor.ts` pattern exactly). The executor HEAD-checks each canonical asset with bounded concurrency and records `ok` / `missing` / `error` per asset. The board endpoint joins the latest completed scan onto its cards. Assets still under `ref/`/`mov/` are labeled "pending migration", never flagged as broken. When a card is `missing`, STORAGE links out to the album's *already-built* RELINK ALBUM FOLDER flow in `AlbumEditor.svelte` (discovered during planning — do not rebuild it) instead of a new repair endpoint.

**Tech Stack:** SvelteKit + `pg` (Postgres) + AWS S3 SDK client already configured for Wasabi, Bun test runner, no new dependencies.

## Global Constraints

- No new npm dependencies.
- Follow the exact repository/executor split already used by `media-relocation-repository.ts` / `media-relocation-executor.ts` — a single DB-backed class, no in-memory variant (this subsystem has never had one; don't invent one now).
- Only one health scan may run at a time per owner (mirror the existing 30s stale-beacon reuse guard pattern from `av-operations.ts:59`).
- Do not touch `apps/web/src/routes/api/albums/[id]/relink/` or its `/candidates` sibling — that flow is complete and this plan reuses it as-is.
- Migration file numbering continues from the last one in `migrations/` (currently `0010_media_relocation_operations.sql`) — this plan's migration is `0011_health_scans.sql`.
- Every step that touches `apps/web` must leave `bun run lint` clean for the files it changes (project uses `--max-warnings=0`; unused imports/vars, missing `{#each}` keys, and plain `Map`/`Set` where `SvelteMap`/`SvelteSet` is expected are real failures, not warnings).
- Test scope follows existing precedent: `media-relocation-repository.ts` and `media-relocation-executor.ts` have no unit tests today (no in-memory variant to test against, and no S3/Postgres mocking convention exists in this repo — `storage.test.ts` only tests pure validation functions). This plan follows suit: `health-scan-repository.ts`, `health-scan-executor.ts`, and the new `DELETE /api/storage/operations/[id]` endpoint are not unit tested, only type-checked. Only genuinely pure logic (`mapWithConcurrency`, `assertBrowsablePrefix`) gets a test file. Do not introduce new Postgres/S3 mocking infrastructure to work around this — that would be a larger, separate decision.

---

## File Structure

- Create: `migrations/0011_health_scans.sql` — new table
- Create: `apps/web/src/lib/server/concurrency.ts` — generic `mapWithConcurrency` helper (pure, unit tested)
- Create: `apps/web/test/concurrency.test.ts`
- Create: `apps/web/src/lib/server/health-scan-repository.ts` — `HealthScanRepository` class + `getHealthScanRepository()` factory
- Create: `apps/web/src/lib/server/health-scan-executor.ts` — `startHealthScan(ownerId)` fire-and-forget executor
- Create: `apps/web/src/routes/api/storage/health-scan/+server.ts` — `POST` (start/reuse) 
- Create: `apps/web/src/routes/api/storage/health-scan/latest/+server.ts` — `GET` (poll)
- Modify: `apps/web/src/routes/api/storage/board/+server.ts` — add `migrationState` + `health` per audio card
- Modify: `apps/web/src/routes/api/storage/operations/+server.ts` — add `DELETE` handler on a new `[id]` sub-route (see below)
- Create: `apps/web/src/routes/api/storage/operations/[id]/+server.ts` — `DELETE` (SOLVED, single operation, any state)
- Modify: `apps/web/src/lib/server/storage.ts` — add `listWasabiObjectsUnderPrefix(prefix)` helper
- Create: `apps/web/test/storage-siblings.test.ts` — boundary-validation unit tests
- Create: `apps/web/src/routes/api/storage/siblings/+server.ts` — `GET ?prefix=` (siblings popover)
- Modify: `apps/web/src/routes/storage/+page.svelte` — REFRESH → health scan + polling, PENDING MIGRATION / MISSING badges, RELINK link, SOLVED button, column reorder, siblings popover, button CSS fix
- Modify: `apps/web/src/routes/player/+page.svelte` — read `?relink=<albumId>` on mount, auto-open that album's editor
- Modify: `apps/web/src/lib/components/AlbumEditor.svelte` — accept `autoOpenRelink` prop

---

### Task 1: Health scans migration

**Files:**
- Create: `migrations/0011_health_scans.sql`

**Interfaces:**
- Produces: table `aby.health_scans` with columns `id, owner_id, state, total, checked, results, error, created_at, updated_at, finished_at` — consumed by Task 2.

- [ ] **Step 1: Write the migration**

```sql
BEGIN;

CREATE TABLE IF NOT EXISTS aby.health_scans (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running','completed','failed')),
  total integer NOT NULL DEFAULT 0 CHECK (total >= 0),
  checked integer NOT NULL DEFAULT 0 CHECK (checked >= 0),
  results jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS health_scans_owner_state_idx
  ON aby.health_scans(owner_id, state, created_at DESC);

COMMIT;
```

- [ ] **Step 2: Verify it applies cleanly against the local/dev database**

Run: `cd /Users/zztt/projects/apps/aby && npx --yes bun@1.3.14 --env-file=apps/web/.env run db:migrate`
Expected: output includes `{"service":"aby-migrate","migration":"0011_health_scans.sql","status":"applied"}` with exit code 0. (If there is no local `.env`/database configured, skip this verification step and rely on the VPS deploy step later — do not fabricate a passing result.)

- [ ] **Step 3: Commit**

```bash
git add migrations/0011_health_scans.sql
git commit -m "Add aby.health_scans table for STORAGE health scan jobs"
```

---

### Task 2: Health scan repository

**Files:**
- Create: `apps/web/src/lib/server/health-scan-repository.ts`

**Interfaces:**
- Consumes: `readConfig()` from `./config`, `AbyError` from `./errors`.
- Produces:
  - `type HealthScanResult = { assetId: string; objectKey: string; status: 'ok' | 'missing' | 'error'; error?: string }`
  - `type HealthScanState = 'running' | 'completed' | 'failed'`
  - `interface HealthScan { id: string; ownerId: string; state: HealthScanState; total: number; checked: number; results: HealthScanResult[]; error?: string; createdAt: string; updatedAt: string; finishedAt?: string }`
  - `class HealthScanRepository { create(ownerId, total): Promise<HealthScan>; get(ownerId, id): Promise<HealthScan | null>; getLatest(ownerId): Promise<HealthScan | null>; update(ownerId, id, patch): Promise<HealthScan> }`
  - `function getHealthScanRepository(): HealthScanRepository` — consumed by Task 4 (executor) and Task 5 (endpoints).

- [ ] **Step 1: Write the repository, mirroring `media-relocation-repository.ts`'s shape exactly**

```typescript
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { readConfig } from './config';
import { AbyError } from './errors';

export type HealthScanState = 'running' | 'completed' | 'failed';

export interface HealthScanResult {
  assetId: string;
  objectKey: string;
  status: 'ok' | 'missing' | 'error';
  error?: string;
}

export interface HealthScan {
  id: string;
  ownerId: string;
  state: HealthScanState;
  total: number;
  checked: number;
  results: HealthScanResult[];
  error?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}

type HealthScanPatch = Partial<Pick<HealthScan, 'state' | 'checked' | 'results' | 'error' | 'finishedAt'>>;

function mapHealthScan(row: any): HealthScan {
  return {
    id: row.id, ownerId: row.owner_id, state: row.state,
    total: Number(row.total), checked: Number(row.checked), results: row.results ?? [],
    ...(row.error ? { error: row.error } : {}),
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.finished_at ? { finishedAt: new Date(row.finished_at).toISOString() } : {})
  };
}

export class HealthScanRepository {
  readonly #pool: pg.Pool;

  constructor(databaseUrl: string) {
    this.#pool = new pg.Pool({ connectionString: databaseUrl, max: 5 });
  }

  async create(ownerId: string, total: number): Promise<HealthScan> {
    const result = await this.#pool.query(
      `INSERT INTO aby.health_scans (id, owner_id, total) VALUES ($1, $2, $3) RETURNING *`,
      [randomUUID(), ownerId, total]
    );
    return mapHealthScan(result.rows[0]);
  }

  async get(ownerId: string, id: string): Promise<HealthScan | null> {
    const result = await this.#pool.query(
      'SELECT * FROM aby.health_scans WHERE id=$1 AND owner_id=$2',
      [id, ownerId]
    );
    return result.rows[0] ? mapHealthScan(result.rows[0]) : null;
  }

  async getLatest(ownerId: string): Promise<HealthScan | null> {
    const result = await this.#pool.query(
      'SELECT * FROM aby.health_scans WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 1',
      [ownerId]
    );
    return result.rows[0] ? mapHealthScan(result.rows[0]) : null;
  }

  async update(ownerId: string, id: string, patch: HealthScanPatch): Promise<HealthScan> {
    const current = await this.get(ownerId, id);
    if (!current) throw new AbyError('health_scan_not_found', 'Health scan not found', 404);
    const next = { ...current, ...patch };
    const result = await this.#pool.query(
      `UPDATE aby.health_scans SET state=$1, checked=$2, results=$3, error=$4, finished_at=$5, updated_at=now()
       WHERE id=$6 AND owner_id=$7 RETURNING *`,
      [next.state, next.checked, JSON.stringify(next.results), next.error ?? null, next.finishedAt ?? null, id, ownerId]
    );
    return mapHealthScan(result.rows[0]);
  }
}

let repository: HealthScanRepository | undefined;
export function getHealthScanRepository() {
  if (repository) return repository;
  const config = readConfig();
  if (!config.DATABASE_URL) {
    throw new AbyError('health_scan_database_required', 'Health scans require PostgreSQL', 503);
  }
  repository = new HealthScanRepository(config.DATABASE_URL);
  return repository;
}
```

- [ ] **Step 2: Type-check**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && npx svelte-check --workspace .`
Expected: no new errors mentioning `health-scan-repository.ts` (the 8 pre-existing unrelated errors in `ingest.ts`/`promotion.ts`/`+page.svelte` are expected and out of scope for this plan — do not attempt to fix them here).

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/lib/server/health-scan-repository.ts
git commit -m "Add HealthScanRepository for STORAGE health scan jobs"
```

---

### Task 3: Concurrency-limited batch helper (pure, unit tested)

**Files:**
- Create: `apps/web/src/lib/server/concurrency.ts`
- Test: `apps/web/test/concurrency.test.ts`

**Interfaces:**
- Produces: `function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]>` — consumed by Task 4. The worker is responsible for catching its own errors if partial failures should not abort the whole batch (this helper does not swallow rejections — a thrown/rejected worker call rejects the whole `mapWithConcurrency` call, same as `Promise.all`).

- [ ] **Step 1: Write the failing test**

```typescript
import { expect, test } from 'bun:test';
import { mapWithConcurrency } from '../src/lib/server/concurrency';

test('mapWithConcurrency preserves result order regardless of completion timing', async () => {
  const delays = [30, 10, 20];
  const results = await mapWithConcurrency(delays, 3, async (delay, index) => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    return index;
  });
  expect(results).toEqual([0, 1, 2]);
});

test('mapWithConcurrency never runs more than `limit` workers at once', async () => {
  let current = 0;
  let max = 0;
  const items = Array.from({ length: 10 }, (_, index) => index);
  await mapWithConcurrency(items, 3, async () => {
    current += 1;
    max = Math.max(max, current);
    await new Promise((resolve) => setTimeout(resolve, 5));
    current -= 1;
  });
  expect(max).toBeLessThanOrEqual(3);
});

test('mapWithConcurrency propagates a worker rejection', async () => {
  await expect(mapWithConcurrency([1, 2, 3], 2, async (value) => {
    if (value === 2) throw new Error('boom');
    return value;
  })).rejects.toThrow('boom');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && bun test test/concurrency.test.ts`
Expected: FAIL — `Cannot find module '../src/lib/server/concurrency'` (file doesn't exist yet).

- [ ] **Step 3: Write the implementation**

```typescript
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runNext(): Promise<void> {
    const current = nextIndex;
    nextIndex += 1;
    if (current >= items.length) return;
    results[current] = await worker(items[current]!, current);
    await runNext();
  }

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => runNext()));
  return results;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && bun test test/concurrency.test.ts`
Expected: `3 pass, 0 fail`

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/server/concurrency.ts apps/web/test/concurrency.test.ts
git commit -m "Add mapWithConcurrency helper for bounded-parallel async batches"
```

---

### Task 4: Health scan executor

**Files:**
- Create: `apps/web/src/lib/server/health-scan-executor.ts`

**Interfaces:**
- Consumes:
  - `getHealthScanRepository()`, `HealthScan` from `./health-scan-repository` (Task 2)
  - `mapWithConcurrency` from `./concurrency` (Task 3)
  - `getRepository()` from `./repository` (existing)
  - `headWasabiObjectOrNull` from `./storage` (existing, confirmed at `storage.ts:135-137`)
  - `readConfig` from `./config` (existing; `config.storagePrefix` is always `'aby/'`)
- Produces: `function startHealthScan(ownerId: string): Promise<HealthScan>` — consumed by Task 5's `POST` endpoint. Returns the existing running scan if one is already in progress for that owner (dedupe), otherwise creates a new one and fires the background scan.

- [ ] **Step 1: Write the executor**

```typescript
import { getHealthScanRepository, type HealthScanResult } from './health-scan-repository';
import { mapWithConcurrency } from './concurrency';
import { getRepository } from './repository';
import { headWasabiObjectOrNull } from './storage';
import { readConfig } from './config';

const running = new Set<string>();
const CONCURRENCY = 8;

export async function startHealthScan(ownerId: string) {
  const repository = getHealthScanRepository();
  const existing = await repository.getLatest(ownerId);
  if (existing && existing.state === 'running') return existing;

  const config = readConfig();
  const catalog = await getRepository().listCatalog(ownerId);
  const canonicalAssets = catalog
    .map((item) => item.asset)
    .filter((asset) => asset.objectKey.startsWith(config.storagePrefix));

  const scan = await repository.create(ownerId, canonicalAssets.length);
  running.add(scan.id);

  void (async () => {
    const results: HealthScanResult[] = [];
    let checked = 0;
    try {
      await mapWithConcurrency(canonicalAssets, CONCURRENCY, async (asset) => {
        let status: HealthScanResult['status'];
        let error: string | undefined;
        try {
          const head = await headWasabiObjectOrNull(asset.objectKey);
          status = head ? 'ok' : 'missing';
        } catch (headError) {
          status = 'error';
          error = headError instanceof Error ? headError.message : 'Unknown Wasabi error';
        }
        results.push({ assetId: asset.id, objectKey: asset.objectKey, status, ...(error ? { error } : {}) });
        checked += 1;
        await repository.update(ownerId, scan.id, { checked, results: [...results] });
      });
      await repository.update(ownerId, scan.id, {
        state: 'completed', checked, results, finishedAt: new Date().toISOString()
      });
    } catch (executorError) {
      await repository.update(ownerId, scan.id, {
        state: 'failed',
        error: executorError instanceof Error ? executorError.message : 'Health scan failed',
        finishedAt: new Date().toISOString()
      });
    } finally {
      running.delete(scan.id);
    }
  })();

  return scan;
}
```

- [ ] **Step 2: Type-check**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && npx svelte-check --workspace .`
Expected: no new errors mentioning `health-scan-executor.ts`.

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/lib/server/health-scan-executor.ts
git commit -m "Add background health scan executor for canonical Wasabi assets"
```

---

### Task 5: Health scan API endpoints

**Files:**
- Create: `apps/web/src/routes/api/storage/health-scan/+server.ts`
- Create: `apps/web/src/routes/api/storage/health-scan/latest/+server.ts`

**Interfaces:**
- Consumes: `startHealthScan` (Task 4), `getHealthScanRepository` (Task 2), `api`/`ownerFor` from `$lib/server/errors` (existing pattern, see `apps/web/src/routes/api/storage/operations/+server.ts:1-13`).
- Produces: `POST /api/storage/health-scan` → `{ scan: HealthScan }`; `GET /api/storage/health-scan/latest` → `{ scan: HealthScan | null }`. Consumed by Task 9 (frontend).

- [ ] **Step 1: Write the POST endpoint**

```typescript
import { api, ownerFor } from '$lib/server/errors';
import { startHealthScan } from '$lib/server/health-scan-executor';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = (event) => api('storage.health-scan.start', async () => ({
  scan: await startHealthScan(ownerFor(event))
}));
```

- [ ] **Step 2: Write the GET latest endpoint**

```typescript
import { api, ownerFor } from '$lib/server/errors';
import { getHealthScanRepository } from '$lib/server/health-scan-repository';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = (event) => api('storage.health-scan.latest', async () => ({
  scan: await getHealthScanRepository().getLatest(ownerFor(event))
}));
```

- [ ] **Step 3: Type-check**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && npx svelte-check --workspace .`
Expected: no new errors under `api/storage/health-scan`.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/routes/api/storage/health-scan
git commit -m "Add POST/GET endpoints to start and poll STORAGE health scans"
```

---

### Task 6: Extend storage board with migrationState + health

**Files:**
- Modify: `apps/web/src/routes/api/storage/board/+server.ts`

**Interfaces:**
- Consumes: `getHealthScanRepository` (Task 2), `config.storagePrefix` (existing).
- Produces: each audio card in the board response gains `migrationState: 'canonical' | 'pending-migration'` and `health: 'ok' | 'missing' | 'unknown'`. Consumed by Task 9 (frontend badges).

- [ ] **Step 1: Read the current audio card mapping to confirm the exact insertion point**

Run: `sed -n '1,55p' apps/web/src/routes/api/storage/board/+server.ts`
Expected: see the `audio = [...groups.entries()].map(...)` block (already read earlier in this session — `collectionCode`, `anomalies`, `coverUrl` fields are computed there per card).

- [ ] **Step 2: Add the health-scan lookup and per-card fields**

In `apps/web/src/routes/api/storage/board/+server.ts`, add the import:

```typescript
import { getHealthScanRepository } from '$lib/server/health-scan-repository';
```

Change the `Promise.all` at the top of the handler to also fetch the latest scan, and build a lookup map keyed by `assetId`:

```typescript
const [catalog, videos, operations, latestScan] = await Promise.all([
  getRepository().listCatalog(ownerId),
  getAvRepository().listItems(ownerId),
  getMediaRelocationRepository().list(ownerId),
  getHealthScanRepository().getLatest(ownerId).catch(() => null)
]);
const healthByAssetId = new Map(
  (latestScan?.state === 'completed' ? latestScan.results : []).map((result) => [result.assetId, result.status])
);
```

Inside the `audio = [...groups.entries()].map(([id, items]) => { ... })` block, after `const anomalies = ...` and before the `return`, add:

```typescript
const migrationState = first.asset.objectKey.startsWith(config.storagePrefix) ? 'canonical' : 'pending-migration';
const health = migrationState === 'canonical' ? (healthByAssetId.get(first.asset.id) ?? 'unknown') : 'unknown';
const visibleAnomalies = migrationState === 'pending-migration'
  ? anomalies.filter((anomaly) => anomaly !== 'path differs from current metadata')
  : anomalies;
```

Update the `return` object's `anomalies` field to use `visibleAnomalies` instead of the raw `anomalies`, and add the two new fields:

```typescript
return {
  mediaKind: 'audio', entityType: first.albumId ? 'album' : 'work', entityId: id,
  title: first.albumTitle || first.workTitle, setTitle: metadata.albumSet?.title,
  collectionCode, entitySlug, container, sourcePrefix: currentAudioPrefix(first.asset.objectKey),
  destinationPrefix: operation?.destinationPrefix ?? destinationPrefix, fileCount: items.length + bookletCount,
  sizeBytes: items.reduce((total, item) => total + (item.asset.technicalMetadata.sizeBytes ?? 0), 0),
  anomalies: [...new Set(visibleAnomalies)],
  coverUrl: first.coverUrl,
  migrationState, health,
  operation
};
```

- [ ] **Step 3: Type-check**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && npx svelte-check --workspace .`
Expected: no new errors mentioning `storage/board`.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/routes/api/storage/board/+server.ts
git commit -m "Add migrationState and health fields to STORAGE board cards"
```

---

### Task 7: SOLVED — dismiss a single stuck operation

**Files:**
- Create: `apps/web/src/routes/api/storage/operations/[id]/+server.ts`

**Interfaces:**
- Consumes: `getMediaRelocationRepository` (existing), `api`/`ownerFor` (existing).
- Produces: `DELETE /api/storage/operations/:id` → `{ deleted: true }` or 404 if not owned/found. Consumed by Task 9 (SOLVED button).

- [ ] **Step 1: Check whether `MediaRelocationRepository` already has a single-row delete method**

Run: `grep -n "async delete\|DELETE FROM aby.media_relocation_operations" apps/web/src/lib/server/media-relocation-repository.ts`
Expected: only the batch `clearUntouchedStopped`/`clearFinished` queries exist (confirmed earlier in this session) — no single-id delete. Add one.

- [ ] **Step 2: Add a `deleteOne` method to `MediaRelocationRepository`**

In `apps/web/src/lib/server/media-relocation-repository.ts`, add this method to the `MediaRelocationRepository` class (after `clearFinished`, before `update`):

```typescript
  async deleteOne(ownerId: string, id: string): Promise<{ deleted: boolean }> {
    const result = await this.#pool.query(
      'DELETE FROM aby.media_relocation_operations WHERE id=$1 AND owner_id=$2',
      [id, ownerId]
    );
    return { deleted: (result.rowCount ?? 0) > 0 };
  }
```

- [ ] **Step 3: Write the DELETE endpoint**

```typescript
import { AbyError, api, ownerFor } from '$lib/server/errors';
import { getMediaRelocationRepository } from '$lib/server/media-relocation-repository';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = (event) => api('storage.operation.dismiss', async () => {
  const result = await getMediaRelocationRepository().deleteOne(ownerFor(event), event.params.id);
  if (!result.deleted) throw new AbyError('relocation_not_found', 'Storage relocation not found', 404);
  return { deleted: true };
});
```

- [ ] **Step 4: Type-check**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && npx svelte-check --workspace .`
Expected: no new errors under `media-relocation-repository.ts` or `api/storage/operations/[id]`.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/server/media-relocation-repository.ts "apps/web/src/routes/api/storage/operations/[id]/+server.ts"
git commit -m "Add single-operation dismiss endpoint (SOLVED) for stuck STORAGE jobs"
```

---

### Task 8: Siblings-browser endpoint

**Files:**
- Modify: `apps/web/src/lib/server/storage.ts`
- Test: `apps/web/test/storage-siblings.test.ts`
- Create: `apps/web/src/routes/api/storage/siblings/+server.ts`

**Interfaces:**
- Produces: `function assertBrowsablePrefix(prefix: string): string` (pure, exported from `storage.ts`, unit tested) and `GET /api/storage/siblings?prefix=<value>` → `{ files: Array<{ key: string; sizeBytes: number }> }`. Consumed by Task 9 (popover).

- [ ] **Step 1: Write the failing test for the boundary-validation helper**

```typescript
import { expect, test } from 'bun:test';
import { assertBrowsablePrefix } from '../src/lib/server/storage';

test('browsable prefixes must stay within ref/, mov/, or aby/', () => {
  expect(assertBrowsablePrefix('ref/20 late/Gavin Bryars')).toBe('ref/20 late/Gavin Bryars');
  expect(assertBrowsablePrefix('mov/some-film')).toBe('mov/some-film');
  expect(assertBrowsablePrefix('aby/aud/20L/boulez/Repons')).toBe('aby/aud/20L/boulez/Repons');
  expect(() => assertBrowsablePrefix('libros/scores')).toThrow();
  expect(() => assertBrowsablePrefix('aby/aud/../escape')).toThrow();
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && bun test test/storage-siblings.test.ts`
Expected: FAIL — `assertBrowsablePrefix is not a function` (doesn't exist yet).

- [ ] **Step 3: Add `assertBrowsablePrefix` and `listWasabiObjectsUnderPrefix` to `storage.ts`**

Add near the other `assert*` boundary functions (after `assertScoreObjectKey`, matching the same style):

```typescript
export function assertBrowsablePrefix(value: string): string {
  const config = readConfig();
  const key = normalizeObjectKey(value);
  const withinBoundary = key.startsWith('ref/') || key.startsWith('mov/') || key.startsWith(config.storagePrefix);
  if (!key || key.split('/').some((part) => !part || part === '.' || part === '..') || !withinBoundary) {
    throw new AbyError('invalid_browse_prefix', 'Prefix must stay within ref/, mov/, or aby/', 400);
  }
  return key;
}

export async function listWasabiObjectsUnderPrefix(prefix: string): Promise<Array<{ key: string; sizeBytes: number }>> {
  const key = assertBrowsablePrefix(prefix);
  const config = readConfig();
  const bucket = config.WASABI_BUCKET!;
  const physicalPrefix = toWasabiKey(key.endsWith('/') ? key : `${key}/`, config.wasabiRootPrefix);
  const response = await wasabiClient().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: physicalPrefix }));
  const root = config.wasabiRootPrefix ? normalizeObjectKey(config.wasabiRootPrefix).replace(/\/+$/, '') + '/' : '';
  return (response.Contents ?? [])
    .filter((object) => object.Key && !object.Key.endsWith('/'))
    .map((object) => ({
      key: root && object.Key!.startsWith(root) ? object.Key!.slice(root.length) : object.Key!,
      sizeBytes: object.Size ?? 0
    }));
}
```

Confirm `ListObjectsV2Command` is already imported at the top of `storage.ts` (it is — used by `listWasabiSourceKeys`); if not, add it to the existing `@aws-sdk/client-s3` import.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && bun test test/storage-siblings.test.ts`
Expected: `1 pass, 0 fail`

- [ ] **Step 5: Write the siblings endpoint**

```typescript
import { z } from 'zod';
import { api, ownerFor } from '$lib/server/errors';
import { listWasabiObjectsUnderPrefix } from '$lib/server/storage';
import type { RequestHandler } from './$types';

const querySchema = z.object({ prefix: z.string().trim().min(1) });

export const GET: RequestHandler = (event) => api('storage.siblings.list', async () => {
  ownerFor(event);
  const { prefix } = querySchema.parse({ prefix: event.url.searchParams.get('prefix') });
  return { files: await listWasabiObjectsUnderPrefix(prefix) };
});
```

- [ ] **Step 6: Type-check**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && npx svelte-check --workspace .`
Expected: no new errors under `storage.ts` or `api/storage/siblings`.

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/lib/server/storage.ts apps/web/test/storage-siblings.test.ts apps/web/src/routes/api/storage/siblings
git commit -m "Add siblings-browser endpoint for STORAGE source/destination popovers"
```

---

### Task 9: STORAGE page — health scan UI, SOLVED, column reorder, siblings popover, button CSS

**Files:**
- Modify: `apps/web/src/routes/storage/+page.svelte`

**Interfaces:**
- Consumes: `POST /api/storage/health-scan`, `GET /api/storage/health-scan/latest` (Task 5), `migrationState`/`health` fields on cards (Task 6), `DELETE /api/storage/operations/:id` (Task 7), `GET /api/storage/siblings?prefix=` (Task 8).

- [ ] **Step 1: Add health-scan state and replace `refreshAndClear`'s REFRESH half**

In the `<script>` block, add near the other `$state` declarations (after `let poll`):

```typescript
let healthScan = $state<{ id: string; state: string; total: number; checked: number } | null>(null);
let healthPoll: ReturnType<typeof setInterval> | undefined;
let siblingsFor = $state<string | null>(null);
let siblingsFiles = $state<Array<{ key: string; sizeBytes: number }>>([]);
let siblingsLoading = $state(false);
```

Replace the body of `refreshAndClear` (keep the function name and button wiring, split the "refresh" concern into a real health scan):

```typescript
async function refreshAndClear() {
  message = 'Clearing untouched stopped plans…';
  try {
    const result = await json('/api/storage/operations', { method: 'DELETE' });
    selected = null;
    await load(true);
    message = `Refreshed. ${result.deleted} stopped plans cleared${result.preserved ? `; ${result.preserved} partial failures preserved for review` : ''}.`;
    await startHealthScan();
  } catch (error) {
    message = error instanceof Error ? error.message : 'Refresh failed';
  }
}

async function startHealthScan() {
  try {
    const body = await json('/api/storage/health-scan', { method: 'POST' });
    healthScan = body.scan;
    if (!healthPoll) {
      healthPoll = setInterval(async () => {
        const latest = await json('/api/storage/health-scan/latest');
        healthScan = latest.scan;
        if (healthScan?.state !== 'running') {
          clearInterval(healthPoll);
          healthPoll = undefined;
          await load(true);
        }
      }, 2000);
    }
  } catch (error) {
    message = error instanceof Error ? error.message : 'Health scan failed to start';
  }
}

async function dismissOperation(operationId: string) {
  try {
    await json(`/api/storage/operations/${operationId}`, { method: 'DELETE' });
    await load(true);
    message = 'Marked as solved.';
  } catch (error) {
    message = error instanceof Error ? error.message : 'Could not dismiss operation';
  }
}

async function toggleSiblings(prefix: string) {
  if (siblingsFor === prefix) { siblingsFor = null; return; }
  siblingsFor = prefix;
  siblingsLoading = true;
  siblingsFiles = [];
  try {
    const body = await json(`/api/storage/siblings?prefix=${encodeURIComponent(prefix)}`);
    siblingsFiles = body.files ?? [];
  } catch (error) {
    message = error instanceof Error ? error.message : 'Could not list Wasabi folder';
  } finally {
    siblingsLoading = false;
  }
}
```

- [ ] **Step 2: Verify the `Card` type includes the new fields**

Update the `type Card = {...}` declaration near the top of the script to add:

```typescript
migrationState: 'canonical' | 'pending-migration';
health: 'ok' | 'missing' | 'unknown';
```

(insert alongside the existing `anomalies: string[];` field)

- [ ] **Step 3: Reorder the table columns (SOURCE before DESTINATION) and add badges + RELINK link + SOLVED + siblings buttons**

In the `<thead>` for the audio lane table (`<th style="width: 25%;">TITLE / ANOMALIES</th>` block), swap the column order:

```svelte
<thead>
  <tr>
    <th style="width: 25%;">TITLE / ANOMALIES</th>
    <th style="width: 25%;">SOURCE</th>
    <th style="width: 25%;">DESTINATION</th>
    <th style="width: 10%;">INFO</th>
    <th style="width: 15%;">STATUS & ACTIONS</th>
  </tr>
</thead>
```

In the row body, swap the two `<td>` cells (FROM/source before destination), add the popover trigger to each, and add badges + RELINK link in the title cell. The RELINK link only makes sense for `entityType === 'album'` (a `'work'` card has no album to relink) and uses `?relink=<albumId>` — Task 10's `player/+page.svelte` change reads that param and calls its existing `editAlbumById(albumId)`, which matches by `item.albumId`, so `card.entityId` (already the album id for audio album cards) is exactly the right value:

```svelte
<td>
  <div class="title-cell">
    <strong>{card.title}</strong>
    {#if card.setTitle}<small class="set-name">SET: {card.setTitle}</small>{/if}
    {#if card.migrationState === 'pending-migration'}
      <span class="anomaly-badge pending">PENDING MIGRATION</span>
    {:else if card.health === 'missing'}
      <span class="anomaly-badge missing">MISSING IN WASABI</span>
      {#if card.entityType === 'album'}
        <a class="relink-link" href={`/player?relink=${card.entityId}`}>RELINK →</a>
      {/if}
    {/if}
    {#if card.anomalies.length}
      <div class="anomalies-list">
        {#each card.anomalies as anomaly (anomaly)}
          <span class="anomaly-badge">{anomaly}</span>
        {/each}
      </div>
    {/if}
  </div>
</td>
<td>
  <div class="dest-cell">
    <code class="path-code">{card.sourcePrefix}</code>
    <button class="browse-btn" onclick={() => toggleSiblings(card.sourcePrefix)}>📁</button>
    {#if siblingsFor === card.sourcePrefix}
      <div class="siblings-popover">
        {#if siblingsLoading}<small>Loading…</small>
        {:else if !siblingsFiles.length}<small>No files found.</small>
        {:else}{#each siblingsFiles as file (file.key)}<div class="sibling-row"><code>{file.key}</code></div>{/each}{/if}
      </div>
    {/if}
  </div>
</td>
<td>
  <div class="dest-cell">
    <input bind:value={card.destinationPrefix} />
    <button class="browse-btn" onclick={() => toggleSiblings(card.destinationPrefix)}>📁</button>
    {#if siblingsFor === card.destinationPrefix}
      <div class="siblings-popover">
        {#if siblingsLoading}<small>Loading…</small>
        {:else if !siblingsFiles.length}<small>No files found.</small>
        {:else}{#each siblingsFiles as file (file.key)}<div class="sibling-row"><code>{file.key}</code></div>{/each}{/if}
      </div>
    {/if}
  </div>
</td>
```

- [ ] **Step 4: Add a SOLVED button next to stuck operations**

In the `row-actions` block (appears twice: audio lane and video lane), add the SOLVED button alongside the existing `RETIRE SOURCES` button:

```svelte
<div class="row-actions">
  {#if ['draft','failed'].includes(card.operation.state)}
    <button onclick={()=>plan(card)} class="sub-btn">UPDATE</button>
    <button class="sub-btn signal" onclick={()=>execute(card)}>COPY + VERIFY</button>
  {/if}
  {#if card.operation.state==='retirement_pending'}
    <button class="sub-btn danger" onclick={()=>retire(card)}>RETIRE SOURCES</button>
  {/if}
  {#if card.operation.state === 'retirement_pending' || (card.operation.state === 'failed' && card.operation.transferredBytes > 0)}
    <button class="sub-btn" onclick={() => dismissOperation(card.operation.id)}>SOLVED</button>
  {/if}
</div>
```

- [ ] **Step 5: Fix the cramped button CSS**

Replace the `.sub-btn` and `.actions-cell` rules:

```css
.actions-cell {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sub-btn {
  flex: 1;
  height: 36px;
  padding: 0 10px;
  font-size: 10px;
  letter-spacing: .04em;
  font-family: ui-monospace, monospace;
  background: #161814;
  border: 1px solid #2c3028;
  color: #ccc;
  cursor: pointer;
}
.sub-btn:hover {
  border-color: #6c7265;
  color: #fff;
}
```

Add badge/popover/link styles near the existing `.anomaly-badge` rule:

```css
.anomaly-badge.pending { border-color: #6c7265; color: #9da198; }
.anomaly-badge.missing { border-color: #8d453b; color: #e69789; }
.relink-link { display: inline-block; margin-top: 4px; color: var(--signal); font: 9px ui-monospace, monospace; text-decoration: underline; }
.browse-btn { margin-left: 6px; border: 1px solid #2c3028; background: transparent; color: var(--muted); cursor: pointer; }
.siblings-popover { position: absolute; z-index: 20; margin-top: 4px; padding: 8px; max-height: 200px; overflow-y: auto; background: #1b1e19; border: 1px solid #2a2f26; }
.sibling-row code { font: 8px ui-monospace, monospace; color: #ccc; }
```

- [ ] **Step 6: Trigger a health scan on mount alongside the existing load**

In `onMount`, after `load();`, add: `void startHealthScan();`

- [ ] **Step 7: Type-check and lint**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && npx svelte-check --workspace . && cd /Users/zztt/projects/apps/aby && npx eslint apps/web/src/routes/storage --max-warnings=0`
Expected: no new errors/warnings.

- [ ] **Step 8: Commit**

```bash
git add apps/web/src/routes/storage/+page.svelte
git commit -m "Redesign STORAGE: real health scan, SOLVED dismiss, source/destination reorder, siblings popover"
```

---

### Task 10: Auto-open RELINK from a `?relink=<albumId>` link

**Files:**
- Modify: `apps/web/src/routes/player/+page.svelte`
- Modify: `apps/web/src/lib/components/AlbumEditor.svelte`

**Interfaces:**
- Consumes: existing `editAlbumById(albumId: string)` in `player/+page.svelte:446` (unchanged), existing `relinkDialogOpen` state in `AlbumEditor.svelte:133` (unchanged).
- Produces: `AlbumEditor` accepts a new optional prop `autoOpenRelink?: boolean`.

- [ ] **Step 1: Add the prop to `AlbumEditor.svelte`**

Change the props destructuring at `AlbumEditor.svelte:61-65`:

```typescript
let { items: initialItems, onclose, onsaved, autoOpenRelink = false }: {
  items: CatalogItem[];
  onclose: () => void;
  onsaved: (items: CatalogItem[]) => void;
  autoOpenRelink?: boolean;
} = $props();
```

Change the `relinkDialogOpen` initialization at `AlbumEditor.svelte:133` to start from the prop:

```typescript
let relinkDialogOpen = $state(autoOpenRelink);
```

(The existing `$effect` at `AlbumEditor.svelte:139-143` already calls `loadRelinkCandidates()` whenever `relinkDialogOpen` is true, including its initial `true` value, so no further wiring is needed.)

- [ ] **Step 2: Read `?relink=` on mount in `player/+page.svelte` and pass the prop through**

In the `onMount` block (after `items = body.items;` and before `syncPlaybackCatalog(items);` — see `player/+page.svelte:263-264`), add:

```typescript
const relinkAlbumId = new URL(window.location.href).searchParams.get('relink');
```

After `selected = items.find(...) ?? ... ?? null;` (around `player/+page.svelte:272`), add:

```typescript
let autoOpenRelink = false;
if (relinkAlbumId) {
  editAlbumById(relinkAlbumId);
  autoOpenRelink = true;
}
```

Declare `autoOpenRelink` as a module-level `$state` near the other editor-related state (next to `let editingAlbumItems`, around line 40): `let autoOpenRelink = $state(false);` — then in `onMount` just assign it (`autoOpenRelink = true;`) instead of redeclaring with `let`.

Update the `<AlbumEditor>` invocation at `player/+page.svelte:869`:

```svelte
{#key editingAlbumItems[0].albumId}<AlbumEditor items={editingAlbumItems} {autoOpenRelink} onclose={() => editingAlbumItems = null} onsaved={replaceAlbumItems} />{/key}
```

- [ ] **Step 3: Type-check and lint**

Run: `cd /Users/zztt/projects/apps/aby/apps/web && npx svelte-check --workspace . && cd /Users/zztt/projects/apps/aby && npx eslint apps/web/src/routes/player apps/web/src/lib/components/AlbumEditor.svelte --max-warnings=0`
Expected: no new errors/warnings.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/routes/player/+page.svelte apps/web/src/lib/components/AlbumEditor.svelte
git commit -m "Auto-open RELINK ALBUM FOLDER dialog from a STORAGE ?relink= link"
```

---

## Final verification (after all tasks)

- [ ] Run the full suite: `cd /Users/zztt/projects/apps/aby && npx --yes bun@1.3.14 run lint && npx --yes bun@1.3.14 run test && npx --yes bun@1.3.14 run build`
Expected: lint clean, all tests pass (existing 95 + this plan's new concurrency/storage-siblings tests), build succeeds. `bun run typecheck` is expected to still report the 8 pre-existing, out-of-scope errors documented in the spec — that is a known, accepted gap, not a regression to chase down here.
- [ ] Manually verify on the VPS after deploy: open STORAGE, confirm REFRESH shows a running health scan with progress, an asset still under `ref/`/`mov/` shows "PENDING MIGRATION" (not an anomaly), a `failed`-with-progress or `retirement_pending` operation shows a SOLVED button that removes it, clicking the 📁 icon on SOURCE/DESTINATION opens a real file listing, and — if any card is flagged `MISSING IN WASABI` — the RELINK → link opens that album's editor with the relink dialog already open.
