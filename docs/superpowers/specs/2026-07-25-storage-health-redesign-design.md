# STORAGE page redesign: real health, resolvable jobs, clearer hierarchy

## Context

The STORAGE page (`apps/web/src/routes/storage/+page.svelte`) mixes three concerns in one flat view: anomaly detection (path/naming mismatches), manual reorganization (drag albums between collection lanes, hand-edit destination), and a process monitor for background copy/verify/retire jobs. The user asked to keep it as a single view but redesign it with a clearer conceptual hierarchy, and raised five concrete problems:

1. **REFRESH is not a real health check.** It only recomputes anomalies from DB metadata; it never confirms canonical (`aby/...`) files still exist in Wasabi. Assets still pointing at legacy `ref/`/`mov/` locations (never migrated) get flagged the same way as genuinely broken canonical references, which is misleading — those are simply not yet organized, not broken.
2. **CLEAR CONSOLE leaves stuck operations visible.** `clearFinished` only deletes `succeeded`/`cancelled` operations, and `clearUntouchedStopped` only deletes `draft` or zero-progress `failed` operations. Operations in `retirement_pending` (verified copy, awaiting explicit source retirement) or `failed` with partial progress are intentionally preserved for review — but there's no way to manually dismiss them once the user has resolved the situation outside the app.
3. **SAVE PLAN and other row-action buttons are visually cramped** (`.sub-btn { height: 24px; font-size: 8px; }`), described as "achatado" (squished).
4. **SOURCE and DESTINATION columns are in the wrong reading order** (destination before source) and SOURCE is read-only, with no way to browse the real sibling files in either location or to hand-correct a source pointer that has drifted from reality.
5. General visual/hierarchy clarity.

## Goals

- REFRESH becomes a real background health scan that HEAD-checks every canonical (`aby/`) asset against Wasabi, run as a job with visible progress (same pattern as existing relocation jobs) rather than a synchronous button.
- Assets still under `ref/`/`mov/` (never migrated) are shown as "pending migration", not as anomalies.
- A manual "SOLVED" dismiss action exists for the two operation states that never auto-clear (`retirement_pending`, `failed` with partial progress), deleting just that operation row.
- A "repair pointer" flow lets the user hand-correct a canonical asset's `object_key` when the health scan finds it missing at its recorded location, without a full copy job — provided the corrected path is verified to exist first.
- SOURCE and DESTINATION columns are reordered (source first), both editable-adjacent with a small button that opens a popover listing real sibling files in Wasabi at that prefix.
- Row-action buttons are resized for legibility (36px height, 10px font, better contrast) and the actions area is reorganized so SAVE PLAN doesn't look flattened.

## Non-goals

- No new tabs/views — the page stays a single view, reorganized for clarity.
- No changes to the STRICT MOVE protocol (plan → copy → verify → catalog switch → explicit retirement) itself.
- No bulk health-scan scheduling (cron) — health scan is triggered manually via REFRESH for now.
- No changes to the Gallery Collections Kanban (separate, already shipped feature) beyond anything it incidentally shares (none expected).

## Architecture

### 1. Health scan job (new subsystem, mirrors `media-relocation-*`)

**Migration** `migrations/0011_health_scans.sql`, following the exact style of `0010_media_relocation_operations.sql`:

```sql
CREATE TABLE IF NOT EXISTS aby.health_scans (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running','completed','failed')),
  total integer NOT NULL DEFAULT 0,
  checked integer NOT NULL DEFAULT 0,
  results jsonb NOT NULL DEFAULT '[]'::jsonb, -- [{assetId, objectKey, status: 'ok'|'missing'|'error', error?}]
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS health_scans_owner_state_idx
  ON aby.health_scans(owner_id, state, created_at DESC);
```

**Repository** `apps/web/src/lib/server/health-scan-repository.ts` (in-memory + DB implementations, same dual-implementation pattern as `media-relocation-repository.ts`): `create(ownerId, total)`, `get(ownerId, id)`, `list(ownerId)`, `update(ownerId, id, patch)`.

**Executor** `apps/web/src/lib/server/health-scan-executor.ts`, mirroring `media-relocation-executor.ts`'s fire-and-forget pattern with a local `running` Set to prevent duplicate execution:
- Input: all catalog assets whose `objectKey` starts with `aby/` (via `getRepository().listCatalog(ownerId)`, filtered).
- Runs `headWasabiObjectOrNull(asset.objectKey)` (already exists in `storage.ts`) with a concurrency limit of 8 (simple semaphore, no new dependency).
- After each batch, patches the scan record with `checked` count and accumulated `results`.
- On completion, sets `state: 'completed'`, `finished_at`.

**API:**
- `POST /api/storage/health-scan` — creates a scan row (`total` = count of canonical assets) and fires the executor in the background; returns the scan record immediately (`state: 'running'`).
- `GET /api/storage/health-scan/latest` — returns the most recent scan for the owner (or `null`), used for polling.

**Board integration:** `GET /api/storage/board` gains a `migrationState: 'canonical' | 'pending-migration'` field per audio/video card (derived from whether `objectKey` starts with `aby/`), and a `health: 'ok' | 'missing' | 'unknown'` field populated by joining the latest completed scan's `results` by `assetId`ॉ(`unknown` before any scan has run). Cards with `migrationState === 'pending-migration'` suppress the existing "path differs from current metadata" anomaly (still show other genuine anomalies like duplicate folders) and instead render a neutral "PENDING MIGRATION" badge.

### 2. Repair pointer — reuse the existing relink feature, don't rebuild it

While building the health scan, discovered that this already exists: `POST /api/albums/[id]/relink` + `GET /api/albums/[id]/relink/candidates` (`apps/web/src/routes/api/albums/[id]/relink/`) scan real Wasabi folders, score candidates by size/filename match against the album's tracks, and call the existing `repository.relinkAsset(ownerId, assetId, targetObjectKey)` (already implemented in both `MemoryAbyRepository` and the DB repository) to fix the DB pointer — no data copy, exactly the "repair, don't move" semantics this section originally asked for. It's already wired to a "RELINK ALBUM FOLDER" button + modal in `AlbumEditor.svelte`.

Revised plan: no new repair endpoint. When a card's `health === 'missing'`, STORAGE shows a **RELINK →** link that navigates to that album in Gallery with the relink dialog opened (a `?relink=<albumId>` query param that `AlbumEditor.svelte` reads on mount to auto-open `relinkDialogOpen`). SOURCE stays read-only in STORAGE; the fix happens where the existing UI already lives.

### 3. SOLVED dismiss

- `DELETE /api/storage/operations/:id` — deletes exactly the one operation row for the owner, regardless of state (new endpoint; the existing bulk `DELETE /api/storage/operations` stays as-is for the automatic clear-stopped-and-finished behavior).
- Frontend: a **SOLVED** button appears in `row-actions` (lane cards) and in the process dock's batch rows, but only when `operation.state === 'retirement_pending'` or (`operation.state === 'failed'` and `operation.transferredBytes > 0`). Clicking it calls the new endpoint and reloads the board.

### 4. Column reorder + sibling browser popover

- Table header/row order becomes: TITLE/ANOMALIES → SOURCE → DESTINATION → INFO → STATUS & ACTIONS (source and destination swapped from today).
- Both SOURCE and DESTINATION cells get a small 📁 icon button. Clicking it opens a lightweight popover (a small absolutely-positioned panel, closed on outside click) showing the real sibling objects at that prefix.
- New endpoint `GET /api/storage/siblings?prefix=<objectKey-parent>` — lists objects under that Wasabi prefix (reuses the existing S3 `ListObjectsV2Command` plumbing already present in `storage.ts`, scoped generically rather than to `ref/`/`mov`/`aby/` specifically — a new `listWasabiObjectsUnderPrefix(prefix)` helper that validates the prefix stays within `ref/`, `mov/`, or `aby/` via the existing `assertSourceObjectKey`/`assertAbyObjectKey` guards depending on which boundary the prefix falls under).

### 5. Visual/hierarchy CSS

- `.sub-btn`: height 24px → 36px, font-size 8px → 10px, added `letter-spacing` and hover contrast bump.
- `.actions-cell` gets a touch more vertical gap; `.sub-btn.wide` (SAVE PLAN) gets explicit padding so it doesn't look like a stretched sliver.
- Anomaly badges vs the new "PENDING MIGRATION" / "MISSING" badges get distinct colors: existing amber/red for real anomalies and broken health, a neutral gray for pending-migration so it doesn't read as urgent.

## Data flow summary

```
REFRESH click
  → POST /api/storage/health-scan (creates scan row, fires executor, returns immediately)
  → frontend polls GET /api/storage/health-scan/latest every 2s while state='running'
  → executor HEAD-checks each canonical asset, patches progress
  → on completion, board's next load() picks up health:'missing'|'ok' per card via the latest completed scan

Card shows health:'missing'
  → user edits SOURCE input, clicks REPAIR POINTER
  → POST /api/storage/repair-pointer { assetId, correctedObjectKey }
  → HEAD check → update aby.assets.object_key → board reload shows health:'ok' next scan

Operation stuck in retirement_pending or failed-with-progress
  → user clicks SOLVED
  → DELETE /api/storage/operations/:id
  → board reload, operation gone
```

## Error handling

- Health scan executor: per-asset HEAD failures (network errors, not just 404) are recorded as `status: 'error'` with the error message, not conflated with `missing` (404) — surfaced distinctly in the UI so transient network issues aren't mistaken for actually-deleted files.
- Repair pointer: never mutates `object_key` unless the corrected path is confirmed to exist; returns a clear `AbyError` otherwise.
- Only one health scan can run at a time per owner (executor checks for an existing `running` scan before starting a new one; `POST /api/storage/health-scan` returns the existing running scan instead of starting a duplicate).

## Testing

- Unit test the concurrency-limited HEAD-check batch runner in `health-scan-executor.ts` against a mocked Wasabi client (existing test patterns in the repo mock `wasabiClient()`).
- Unit test `repair-pointer` endpoint: happy path (path exists → object_key updated), failure path (path doesn't exist → no mutation, clear error).
- Unit test the new `DELETE /api/storage/operations/:id` endpoint: deletes regardless of state, scoped to owner (can't delete another owner's operation).
- Unit test `listWasabiObjectsUnderPrefix` boundary validation (rejects prefixes outside `ref/`, `mov/`, `aby/`).

## Open questions / risks

- Concurrency limit of 8 for HEAD checks is a starting guess, not measured against real Wasabi latency — may need tuning after first real run on the full catalog.
- Sibling-browser popover reuses `ListObjectsV2Command`; for very large folders it truncates to the first page (no pagination in v1) — acceptable since album folders are small in practice.
