<script lang="ts">
  import { onMount } from 'svelte';

  type Operation = {
    id: string; state: string; stage: string; sizeBytes: number; transferredBytes: number;
    speedBytesPerSecond: number; etaSeconds?: number; error?: string;
  };
  type Card = {
    mediaKind: 'audio' | 'video'; entityType: string; entityId: string; title: string;
    collectionCode: string; entitySlug: string; container: string;
    destinationPrefix: string; fileCount: number; sizeBytes: number;
    coverUrl?: string; operation: Operation | null;
  };

  let cards = $state<Card[]>([]);
  let knownCollections = $state<string[]>([]);
  let extraLanes = $state<string[]>([]);
  let loading = $state(true);
  let message = $state('');
  let search = $state('');
  let dragged = $state<string | null>(null);
  let dragOverLane = $state<string | null>(null);
  let addingLane = $state(false);
  let newLaneName = $state('');
  let poll: ReturnType<typeof setInterval> | undefined;

  const audioCards = $derived(cards.filter((card) => card.mediaKind === 'audio'));
  const visible = $derived(audioCards.filter((card) =>
    `${card.title} ${card.collectionCode}`.toLowerCase().includes(search.toLowerCase())
  ));
  const lanes = $derived([...new Set([...knownCollections, ...extraLanes, ...visible.map((card) => card.collectionCode)])].sort());
  const activeOperations = $derived(cards.filter((card) => card.operation && ['copying', 'verifying', 'retiring'].includes(card.operation.state)));

  function laneCards(lane: string) {
    return visible.filter((card) => card.collectionCode === lane);
  }

  function formatBytes(value: number) {
    if (!value) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const power = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
    return `${(value / 1024 ** power).toFixed(power > 2 ? 2 : 1)} ${units[power]}`;
  }

  function progress(operation: Operation) {
    return operation.sizeBytes ? Math.min(100, Math.round((operation.transferredBytes / operation.sizeBytes) * 100)) : 0;
  }

  async function json(url: string, options?: Parameters<typeof fetch>[1]) {
    const response = await fetch(url, options);
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error?.message ?? `Request failed (${response.status})`);
    return body;
  }

  async function load(silent = false) {
    try {
      const body = await json('/api/storage/board');
      cards = body.cards;
      knownCollections = body.collections;
    } catch (error) {
      if (!silent) message = error instanceof Error ? error.message : 'Collections could not be loaded';
    } finally {
      loading = false;
    }
  }

  function startDrag(entityId: string) {
    dragged = entityId;
  }

  function laneDragOver(lane: string, event: DragEvent) {
    event.preventDefault();
    dragOverLane = lane;
  }

  async function dropOnLane(lane: string) {
    dragOverLane = null;
    if (!dragged) return;
    const card = cards.find((candidate) => candidate.entityId === dragged);
    dragged = null;
    if (!card || card.mediaKind !== 'audio' || card.collectionCode === lane) return;
    if (card.operation && ['copying', 'verifying', 'retiring'].includes(card.operation.state)) {
      message = `${card.title} is already moving.`;
      return;
    }
    const parts = card.destinationPrefix.split('/');
    parts[2] = lane;
    const destinationPrefix = parts.join('/');
    card.collectionCode = lane;
    card.destinationPrefix = destinationPrefix;
    cards = [...cards];
    message = `Moving “${card.title}” to ${lane}…`;
    try {
      const planned = await json('/api/storage/operations', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mediaKind: card.mediaKind, entityId: card.entityId, destinationPrefix })
      });
      card.operation = planned.operation;
      cards = [...cards];
      await json(`/api/storage/operations/${planned.operation.id}/execute`, { method: 'POST' });
      message = `${card.title} is moving to ${lane} in the background.`;
      await load(true);
    } catch (error) {
      message = error instanceof Error ? error.message : 'Move failed';
      await load(true);
    }
  }

  function confirmNewLane() {
    const clean = newLaneName.trim();
    if (clean && /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/.test(clean) && !lanes.includes(clean)) {
      extraLanes = [...extraLanes, clean];
    }
    newLaneName = '';
    addingLane = false;
  }

  onMount(() => {
    load();
    poll = setInterval(() => { if (activeOperations.length) load(true); }, 2000);
    return () => { if (poll) clearInterval(poll); };
  });
</script>

<div class="collections-board">
  <header>
    <input type="search" bind:value={search} placeholder="SEARCH ALBUM · COLLECTION" />
    {#if message}<span class="message">{message}</span>{/if}
  </header>
  {#if loading}
    <p class="board-state">…</p>
  {:else}
    <div class="lanes">
      {#each lanes as lane (lane)}
        <section
          class="lane"
          class:drag-over={dragOverLane === lane}
          role="group"
          aria-label={`Collection ${lane}`}
          ondragover={(event) => laneDragOver(lane, event)}
          ondragleave={() => { if (dragOverLane === lane) dragOverLane = null; }}
          ondrop={() => dropOnLane(lane)}
        >
          <h2>{lane}<small>{laneCards(lane).length}</small></h2>
          <div class="lane-cards">
            {#each laneCards(lane) as card (card.entityId)}
              <div
                class="album-card"
                role="button"
                tabindex="0"
                draggable="true"
                ondragstart={() => startDrag(card.entityId)}
              >
                <span class="cover">
                  {#if card.coverUrl}<img src={card.coverUrl} alt="" />{:else}<span>{card.title.slice(0, 1)}</span>{/if}
                </span>
                <span class="meta">
                  <strong>{card.title}</strong>
                  <small>{card.fileCount} tracks · {formatBytes(card.sizeBytes)}</small>
                  {#if card.operation && ['copying', 'verifying', 'retiring'].includes(card.operation.state)}
                    <small class="moving">MOVING… {progress(card.operation)}%</small>
                    <span class="move-progress"><i style={`width:${progress(card.operation)}%`}></i></span>
                  {/if}
                </span>
              </div>
            {/each}
          </div>
        </section>
      {/each}
      <section class="lane new-lane">
        {#if addingLane}
          <input
            bind:value={newLaneName}
            placeholder="new-collection"
            onkeydown={(event) => { if (event.key === 'Enter') confirmNewLane(); if (event.key === 'Escape') { addingLane = false; newLaneName = ''; } }}
            onblur={confirmNewLane}
          />
        {:else}
          <button onclick={() => addingLane = true}>+ NEW COLLECTION</button>
        {/if}
      </section>
    </div>
  {/if}
</div>

<style>
  .collections-board{height:100%;box-sizing:border-box;display:flex;flex-direction:column;background:#0b0c0b}
  header{display:flex;align-items:center;gap:12px;padding:10px 12px;border-bottom:1px solid var(--line)}
  header input[type="search"]{flex:0 0 260px;height:32px;border:1px solid var(--line);background:#20231d;color:#f2f3ef;padding:0 10px;font:10px ui-monospace,monospace}
  .message{color:var(--signal);font:9px ui-monospace,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .board-state{margin:0;padding:24px;color:var(--muted);font:10px ui-monospace,monospace}
  .lanes{flex:1;display:flex;gap:2px;overflow-x:auto;padding:12px}
  .lane{flex:0 0 240px;display:flex;flex-direction:column;background:#111210;border:1px solid var(--line);min-height:0}
  .lane.drag-over{outline:2px solid var(--signal);outline-offset:-2px}
  .lane h2{display:flex;align-items:baseline;gap:8px;margin:0;padding:10px 10px 8px;color:#f2f3ef;font:11px ui-monospace,monospace;text-transform:uppercase;letter-spacing:.08em;border-bottom:1px solid var(--line)}
  .lane h2 small{color:var(--muted);font-size:8px}
  .lane-cards{flex:1;overflow-y:auto;padding:6px;display:grid;gap:6px;align-content:start}
  .album-card{display:flex;gap:8px;padding:6px;background:#161813;cursor:grab}
  .cover{flex:0 0 44px;height:44px;display:grid;place-items:center;overflow:hidden;background:#20231d;color:var(--signal);font:20px Georgia,serif}
  .cover img{width:100%;height:100%;object-fit:cover}
  .meta{display:grid;align-content:center;gap:2px;min-width:0}
  .meta strong{font-size:10px;font-weight:500;color:#f2f3ef;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .meta small{color:var(--muted);font:8px ui-monospace,monospace}
  .meta small.moving{color:var(--signal)}
  .move-progress{display:block;margin-top:2px;height:3px;background:#242620;overflow:hidden}
  .move-progress i{display:block;height:100%;background:var(--signal);transition:width .4s ease}
  .new-lane{flex:0 0 180px;align-items:flex-start;justify-content:flex-start;border-style:dashed;background:transparent}
  .new-lane button{width:100%;height:40px;margin:10px;border:1px dashed var(--line);background:transparent;color:var(--muted);font:10px ui-monospace,monospace}
  .new-lane input{margin:10px;width:calc(100% - 20px);height:32px;border:1px solid var(--signal);background:#20231d;color:#f2f3ef;padding:0 10px;font:10px ui-monospace,monospace}
</style>
