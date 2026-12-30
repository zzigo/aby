<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import type { CatalogItem } from '@zztt/aby-domain';

  export type GalleryTileSize = 'small' | 'medium' | 'large';
  export type GalleryGroupBy = 'none' | 'tags' | 'artist' | 'year' | 'composer' | 'collection' | 'set';
  export type GallerySortBy = 'recent' | 'title' | 'artist' | 'year' | 'composer' | 'collection' | 'set';

  let {
    items,
    onselect,
    ondelete,
    embedded = false,
    externalGroupBy,
    externalSortBy,
    externalSortDescending
  }: {
    items: CatalogItem[];
    onselect: (item: CatalogItem) => void;
    ondelete?: (item: CatalogItem) => void;
    embedded?: boolean;
    externalGroupBy?: GalleryGroupBy;
    externalSortBy?: GallerySortBy;
    externalSortDescending?: boolean;
  } = $props();

  let showTitle = $state(true);
  let showYear = $state(true);
  let showTags = $state(false);
  let showArtist = $state(true);
  let tileSize = $state<GalleryTileSize>('medium');
  let groupBy = $state<GalleryGroupBy>('none');
  let sortBy = $state<GallerySortBy>('recent');
  let sortDescending = $state(true);

  let albumTouchStartX = 0;
  let activeSwipeKey = $state<string | null>(null);
  let activeSwipeOffset = $state(0);

  const activeGroupBy = $derived(externalGroupBy ?? groupBy);
  const activeSortBy = $derived(externalSortBy ?? sortBy);
  const activeSortDescending = $derived(externalSortDescending ?? sortDescending);

  function onAlbumTouchStart(event: TouchEvent, key: string) {
    if (!ondelete) return;
    const touch = event.touches[0];
    if (touch) {
      albumTouchStartX = touch.clientX;
      activeSwipeKey = key;
      activeSwipeOffset = 0;
    }
  }

  function onAlbumTouchMove(event: TouchEvent) {
    if (!activeSwipeKey || !ondelete) return;
    const touch = event.touches[0];
    if (touch) {
      const dx = touch.clientX - albumTouchStartX;
      activeSwipeOffset = dx < 0 ? dx : 0;
    }
  }

  function onAlbumTouchEnd(_event: TouchEvent, item: CatalogItem) {
    if (!activeSwipeKey) return;
    if (ondelete && activeSwipeOffset < -100) {
      ondelete(item);
    }
    activeSwipeKey = null;
    activeSwipeOffset = 0;
  }

  function handleSelect(item: CatalogItem, event: MouseEvent) {
    if (activeSwipeOffset < -10) {
      event.preventDefault();
      return;
    }
    onselect(item);
  }

  const albums = $derived.by(() => {
    const groups = new SvelteMap<string, { item: CatalogItem; latestCreatedAt: string }>();
    for (const item of items) {
      const key = item.albumId ?? `work:${item.asset.workId}`;
      const current = groups.get(key);
      if (!current) {
        groups.set(key, { item, latestCreatedAt: item.asset.createdAt });
      } else {
        const latestCreatedAt = item.asset.createdAt > current.latestCreatedAt ? item.asset.createdAt : current.latestCreatedAt;
        const chosen = !current.item.coverUrl && item.coverUrl ? item : current.item;
        groups.set(key, { item: chosen, latestCreatedAt });
      }
    }
    return [...groups.values()];
  });

  function albumTitle(item: CatalogItem) {
    return item.albumTitle ?? item.workTitle;
  }

  function artist(item: CatalogItem) {
    return item.albumArtist ?? item.creator ?? 'Unknown artist';
  }

  function composer(item: CatalogItem) {
    return item.asset.canonicalMetadata.roles?.find((credit) => /compos/i.test(credit.role))?.name
      ?? item.creator
      ?? 'Unknown composer';
  }

  function year(item: CatalogItem) {
    return item.releaseDate?.match(/(?:18|19|20|21)\d{2}/)?.[0] ?? 'Unknown year';
  }

  function collection(item: CatalogItem) {
    return item.asset.canonicalMetadata.collectionCode ?? 'Uncatalogued';
  }

  function setName(item: CatalogItem) {
    return item.asset.canonicalMetadata.albumSet?.title ?? 'No set';
  }

  function tags(item: CatalogItem) {
    return [...new Set([...(item.asset.canonicalMetadata.albumTags ?? []), ...(item.asset.canonicalMetadata.tags ?? [])])].slice(0, 4);
  }

  function sortValue(entry: { item: CatalogItem; latestCreatedAt: string }, key: GallerySortBy) {
    if (key === 'recent') return entry.latestCreatedAt;
    if (key === 'artist') return artist(entry.item);
    if (key === 'year') return year(entry.item);
    if (key === 'composer') return composer(entry.item);
    if (key === 'collection') return collection(entry.item);
    if (key === 'set') return setName(entry.item);
    return albumTitle(entry.item);
  }

  function groupValues(item: CatalogItem): string[] {
    if (activeGroupBy === 'tags') return tags(item).length ? tags(item) : ['Untagged'];
    if (activeGroupBy === 'artist') return [artist(item)];
    if (activeGroupBy === 'year') return [year(item)];
    if (activeGroupBy === 'composer') return [composer(item)];
    if (activeGroupBy === 'collection') return [collection(item)];
    if (activeGroupBy === 'set') return [setName(item)];
    return ['All albums'];
  }

  const albumGroups = $derived.by(() => {
    const groups = new SvelteMap<string, Array<{ item: CatalogItem; latestCreatedAt: string }>>();
    for (const entry of albums) {
      for (const value of groupValues(entry.item)) {
        groups.set(value, [...(groups.get(value) ?? []), entry]);
      }
    }
    const direction = activeSortDescending ? -1 : 1;
    return [...groups.entries()]
      .sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true }))
      .map(([label, entries]) => ({
        label,
        items: entries
          .sort((left, right) => {
            const primary = sortValue(left, activeSortBy).localeCompare(sortValue(right, activeSortBy), undefined, { numeric: true });
            return (primary || albumTitle(left.item).localeCompare(albumTitle(right.item))) * direction;
          })
          .map((e) => e.item)
      }));
  });

  onMount(() => {
    const stored = localStorage.getItem('aby.gallery-settings');
    if (!stored) return;
    try {
      const value = JSON.parse(stored);
      showTitle = value.showTitle !== false;
      showYear = value.showYear !== false;
      showTags = value.showTags === true;
      showArtist = value.showArtist !== false;
      if (value.tileSize === 'small' || value.tileSize === 'medium' || value.tileSize === 'large') tileSize = value.tileSize;
      if (['none', 'tags', 'artist', 'year', 'composer', 'collection', 'set'].includes(value.groupBy)) groupBy = value.groupBy;
      if (['recent', 'title', 'artist', 'year', 'composer', 'collection', 'set'].includes(value.sortBy)) sortBy = value.sortBy;
      if (typeof value.sortDescending === 'boolean') sortDescending = value.sortDescending;
    } catch { /* keep gallery defaults */ }
  });

  function persist() {
    localStorage.setItem('aby.gallery-settings', JSON.stringify({
      showTitle, showYear, showTags, showArtist, tileSize, groupBy, sortBy, sortDescending
    }));
  }

  function handleSortChange() {
    if (sortBy === 'recent') sortDescending = true;
    persist();
  }

  const displayPopoverId = $derived(embedded ? 'gallery-display-pop-embedded' : 'gallery-display-pop-standalone');
</script>

<div class="gallery-view" class:embedded role="region" aria-label="Album gallery">
  <div class="gallery-content">
    {#each albumGroups as group (group.label)}
      <section class="gallery-group">
        {#if activeGroupBy !== 'none'}<h2>{group.label}<small>{group.items.length}</small></h2>{/if}
        <div class="gallery-grid" class:small={tileSize === 'small'} class:large={tileSize === 'large'}>
          {#each group.items as item (item.albumId ?? item.asset.workId)}
            <div class="swipe-container">
              {#if ondelete}
                <div class="swipe-delete-indicator" aria-hidden="true">DELETE</div>
              {/if}
              <button
                type="button"
                class="gallery-album"
                onclick={(e) => handleSelect(item, e)}
                ontouchstart={(e) => onAlbumTouchStart(e, item.albumId ?? `work:${item.asset.workId}`)}
                ontouchmove={onAlbumTouchMove}
                ontouchend={(e) => onAlbumTouchEnd(e, item)}
                style={activeSwipeKey === (item.albumId ?? `work:${item.asset.workId}`) ? `transform: translateX(${activeSwipeOffset}px); transition: none;` : 'transform: translateX(0); transition: transform 0.2s ease;'}
              >
                <span class="gallery-cover">
                  {#if item.coverUrl}<img src={item.coverUrl} alt="" loading="lazy" />{:else}<span>{albumTitle(item).slice(0, 1)}</span>{/if}
                </span>
                {#if showTitle || showYear || showArtist || showTags}
                  <span class="gallery-meta">
                    {#if showTitle}<strong>{albumTitle(item)}</strong>{/if}
                    {#if showArtist}<small>{artist(item)}</small>{/if}
                    {#if showYear}<small>{item.releaseDate ?? '—'}</small>{/if}
                    {#if showTags && tags(item).length}<small>{tags(item).join(' · ')}</small>{/if}
                  </span>
                {/if}
              </button>
            </div>
          {/each}
        </div>
      </section>
    {:else}
      <p class="gallery-empty">No matching albums.</p>
    {/each}
  </div>

  <!-- Minimalist floating bottom icon bar (zero layout shift, replaces legacy sidebar) -->
  <div class="gallery-dock" role="toolbar" aria-label="Gallery controls">
    {#if !embedded}
      <label class="dock-select" title="Group albums by">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" />
        </svg>
        <select bind:value={groupBy} onchange={persist} aria-label="Group albums by">
          <option value="none">All</option>
          <option value="artist">Artist</option>
          <option value="composer">Composer</option>
          <option value="year">Year</option>
          <option value="collection">Collection</option>
          <option value="set">Set</option>
          <option value="tags">Tags</option>
        </select>
      </label>

      <label class="dock-select" title="Sort albums by">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 6h18M6 12h12M10 18h4" />
        </svg>
        <select bind:value={sortBy} onchange={handleSortChange} aria-label="Sort albums by">
          <option value="recent">Recently added</option>
          <option value="title">Title</option>
          <option value="artist">Artist</option>
          <option value="year">Year</option>
          <option value="composer">Composer</option>
          <option value="collection">Collection</option>
          <option value="set">Set</option>
        </select>
      </label>

      <button
        type="button"
        class="dock-icon-btn"
        onclick={() => { sortDescending = !sortDescending; persist(); }}
        aria-label={sortDescending ? 'Sort descending' : 'Sort ascending'}
        title={sortDescending ? 'Descending' : 'Ascending'}
      >
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          {#if sortDescending}
            <path d="M12 5v14m0 0-5-5m5 5 5-5" />
          {:else}
            <path d="M12 19V5m0 0-5 5m5-5 5 5" />
          {/if}
        </svg>
      </button>

      <span class="dock-sep" aria-hidden="true"></span>
    {/if}

    <div class="dock-sizes" role="group" aria-label="Tile size">
      {#each (['small', 'medium', 'large'] as const) as size (size)}
        <button
          type="button"
          class:active={tileSize === size}
          onclick={() => { tileSize = size; persist(); }}
          title={`Tile size: ${size}`}
          aria-label={`Tile size ${size}`}
        >{size.slice(0, 1).toUpperCase()}</button>
      {/each}
    </div>

    <button
      type="button"
      class="dock-icon-btn"
      popovertarget={displayPopoverId}
      aria-label="Card display options"
      title="Card display fields"
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="4" y1="6" x2="20" y2="6" /><circle cx="9" cy="6" r="2" />
        <line x1="4" y1="12" x2="20" y2="12" /><circle cx="15" cy="12" r="2" />
        <line x1="4" y1="18" x2="20" y2="18" /><circle cx="10" cy="18" r="2" />
      </svg>
    </button>
  </div>

  <div id={displayPopoverId} popover="auto" class="display-popover" aria-label="Card display fields">
    <label><input type="checkbox" bind:checked={showTitle} onchange={persist} /> Title</label>
    <label><input type="checkbox" bind:checked={showArtist} onchange={persist} /> Artist</label>
    <label><input type="checkbox" bind:checked={showYear} onchange={persist} /> Year</label>
    <label><input type="checkbox" bind:checked={showTags} onchange={persist} /> Tags</label>
  </div>
</div>

<style>
  .gallery-view {
    position: relative;
    width: 100%;
    height: 100%;
    background: #0b0c0b;
    overflow: hidden;
  }

  .gallery-content {
    height: 100%;
    box-sizing: border-box;
    padding: 12px 14px 84px;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }

  .gallery-view.embedded .gallery-content {
    padding: 10px 14px 72px;
  }

  .gallery-empty {
    margin: 0;
    padding: 34px 12px;
    color: var(--muted);
    font: 11px ui-monospace, monospace;
  }

  .gallery-group > h2 {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin: 22px 0 10px;
    color: #f2f3ef;
    font: 600 11px ui-monospace, monospace;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .gallery-group:first-child > h2 {
    margin-top: 6px;
  }

  .gallery-group > h2 small {
    color: var(--muted);
    font-size: 9px;
  }

  .gallery-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(176px, 1fr));
    align-content: start;
    gap: 4px;
  }

  .gallery-grid.small {
    grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
  }

  .gallery-grid.large {
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  }

  .swipe-container {
    position: relative;
    overflow: hidden;
    background: #000;
  }

  .swipe-delete-indicator {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding-right: 18px;
    background: #8d453b;
    color: #fff;
    font: 700 10px ui-monospace, monospace;
    pointer-events: none;
  }

  .gallery-album {
    width: 100%;
    min-width: 0;
    padding: 0;
    border: 0;
    background: #111210;
    color: #fff;
    text-align: left;
    cursor: pointer;
    display: block;
  }

  .gallery-cover {
    aspect-ratio: 1;
    display: grid;
    place-items: center;
    overflow: hidden;
    background: #20231d;
    color: var(--signal);
    font: 40px Georgia, serif;
  }

  .gallery-cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .gallery-meta {
    min-height: 58px;
    padding: 8px 9px;
    display: grid;
    align-content: start;
    gap: 3px;
  }

  .gallery-meta strong,
  .gallery-meta small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .gallery-meta strong {
    font-size: 11px;
    font-weight: 500;
  }

  .gallery-meta small {
    color: var(--muted);
    font: 9px ui-monospace, monospace;
  }

  /* Minimalist bottom dock — zero layout shift */
  .gallery-dock {
    position: absolute;
    z-index: 8;
    left: 50%;
    bottom: 14px;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 6px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 999px;
    background: rgba(16, 17, 15, 0.92);
    backdrop-filter: blur(16px);
    box-shadow: 0 10px 32px rgba(0, 0, 0, 0.55);
    max-width: calc(100% - 20px);
  }

  .dock-select {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 8px;
    border-radius: 999px;
    color: var(--muted);
    background: rgba(255, 255, 255, 0.04);
  }

  .dock-select select {
    border: 0;
    background: transparent;
    color: #f2f3ef;
    font: 10px ui-monospace, monospace;
    outline: none;
    cursor: pointer;
  }

  .dock-select option {
    background: #141513;
    color: #f2f3ef;
  }

  .dock-sep {
    width: 1px;
    height: 16px;
    background: rgba(255, 255, 255, 0.12);
    margin: 0 2px;
  }

  .dock-sizes {
    display: inline-flex;
    gap: 2px;
  }

  .dock-sizes button,
  .dock-icon-btn {
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--muted);
    display: inline-grid;
    place-items: center;
    font: 10px ui-monospace, monospace;
    cursor: pointer;
  }

  .dock-sizes button:hover,
  .dock-icon-btn:hover {
    color: #fff;
    background: rgba(255, 255, 255, 0.08);
  }

  .dock-sizes button.active {
    background: var(--signal);
    color: #10110f;
    font-weight: 600;
  }

  .display-popover {
    margin: auto auto 72px;
    padding: 10px 14px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 10px;
    background: rgba(18, 19, 17, 0.97);
    color: #f2f3ef;
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.65);
    min-width: 160px;
  }

  .display-popover:is(:popover-open, .\:popover-open) {
    display: grid;
    gap: 8px;
  }

  .display-popover label {
    display: flex;
    align-items: center;
    gap: 10px;
    font: 11px ui-monospace, monospace;
    cursor: pointer;
  }

  .display-popover input {
    accent-color: var(--signal);
  }

  @media (max-width: 640px) {
    .gallery-grid {
      grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    }
    .gallery-grid.small {
      grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
    }
    .gallery-dock {
      bottom: 10px;
      padding: 4px;
    }
  }
</style>
