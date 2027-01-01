<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import type { CatalogItem } from '@zztt/aby-domain';
  import { currentPlayback } from '$lib/player';
  import { coverFinish, COVER_FINISH_OPTIONS, type CoverFinish } from '$lib/cover-finish';

  export type GalleryTileSize = 'small' | 'medium' | 'large' | 'huge';
  export type GalleryGroupBy = 'none' | 'tags' | 'artist' | 'year' | 'composer' | 'collection' | 'set';
  export type GallerySortBy = 'recent' | 'title' | 'artist' | 'year' | 'composer' | 'collection' | 'set';

  let {
    items,
    onselect,
    ondelete,
    ontilesizechange,
    embedded = false,
    externalGroupBy,
    externalSortBy,
    externalSortDescending
  }: {
    items: CatalogItem[];
    onselect: (item: CatalogItem) => void;
    ondelete?: (item: CatalogItem) => void;
    ontilesizechange?: (size: GalleryTileSize) => void;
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
  let albumTouchStartY = 0;
  let activeSwipeKey = $state<string | null>(null);
  let activeSwipeOffset = $state(0);
  let openSetTitle = $state<string | null>(null);

  const activeGroupBy = $derived(externalGroupBy ?? groupBy);
  const activeSortBy = $derived(externalSortBy ?? sortBy);
  const activeSortDescending = $derived(externalSortDescending ?? sortDescending);

  $effect(() => {
    ontilesizechange?.(tileSize);
  });

  function onAlbumTouchStart(event: TouchEvent, key: string) {
    if (!ondelete) return;
    const touch = event.touches[0];
    if (touch) {
      albumTouchStartX = touch.clientX;
      albumTouchStartY = touch.clientY;
      activeSwipeKey = key;
      activeSwipeOffset = 0;
    }
  }

  function onAlbumTouchMove(event: TouchEvent) {
    if (!activeSwipeKey || !ondelete) return;
    const touch = event.touches[0];
    if (touch) {
      const dx = touch.clientX - albumTouchStartX;
      const dy = touch.clientY - albumTouchStartY;
      if (dx < -18 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        activeSwipeOffset = dx;
      } else {
        activeSwipeOffset = 0;
      }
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

  const playingAssetId = $derived($currentPlayback?.assetId ?? null);
  const playingAlbumKey = $derived.by(() => {
    if (!playingAssetId) return null;
    const hit = items.find((it) => it.asset.id === playingAssetId);
    return hit ? albumKey(hit) : null;
  });

  function isCardPlaying(card: { key: string; item: CatalogItem; setMembers?: Array<{ key: string; item: CatalogItem }> }): boolean {
    if (!playingAssetId) return false;
    if (card.setMembers) {
      return card.setMembers.some((m) => m.key === playingAlbumKey || m.item.asset.id === playingAssetId);
    }
    return card.key === playingAlbumKey || card.item.asset.id === playingAssetId;
  }

  function handleSelect(item: CatalogItem, event: MouseEvent) {
    if (activeSwipeOffset < -24) {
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

  type GalleryCard = {
    key: string;
    item: CatalogItem;
    latestCreatedAt: string;
    setTitle?: string;
    setCount?: number;
  };

  const albumGroups = $derived.by(() => {
    const direction = activeSortDescending ? -1 : 1;

    // If viewing inside a Box Set / Collection, show its member discs ordered by position
    if (openSetTitle) {
      const members = albums
        .filter((e) => e.item.asset.canonicalMetadata.albumSet?.title === openSetTitle)
        .sort((a, b) => {
          const pa = a.item.asset.canonicalMetadata.albumSet?.position ?? Number.MAX_SAFE_INTEGER;
          const pb = b.item.asset.canonicalMetadata.albumSet?.position ?? Number.MAX_SAFE_INTEGER;
          return pa - pb || albumTitle(a.item).localeCompare(albumTitle(b.item), undefined, { numeric: true });
        });
      return [{
        label: openSetTitle,
        cards: members.map((e): GalleryCard => ({
          key: e.item.albumId ?? `work:${e.item.asset.workId}`,
          item: e.item,
          latestCreatedAt: e.latestCreatedAt
        }))
      }];
    }

    // Collapse multi-volume albumSets into a single Series-style stacked card when groupBy === 'none'
    let visibleEntries: GalleryCard[];
    if (activeGroupBy === 'none') {
      const bySet = new SvelteMap<string, Array<{ item: CatalogItem; latestCreatedAt: string }>>();
      const singles: GalleryCard[] = [];
      for (const entry of albums) {
        const st = entry.item.asset.canonicalMetadata.albumSet?.title;
        if (st) {
          bySet.set(st, [...(bySet.get(st) ?? []), entry]);
        } else {
          singles.push({
            key: entry.item.albumId ?? `work:${entry.item.asset.workId}`,
            item: entry.item,
            latestCreatedAt: entry.latestCreatedAt
          });
        }
      }
      for (const [st, members] of bySet.entries()) {
        if (members.length === 1) {
          const only = members[0]!;
          singles.push({
            key: only.item.albumId ?? `work:${only.item.asset.workId}`,
            item: only.item,
            latestCreatedAt: only.latestCreatedAt
          });
        } else {
          const sorted = [...members].sort((a, b) =>
            (a.item.asset.canonicalMetadata.albumSet?.position ?? 999) - (b.item.asset.canonicalMetadata.albumSet?.position ?? 999)
          );
          const rep = sorted.find((m) => m.item.coverUrl) ?? sorted[0]!;
          const latestCreatedAt = members.reduce((max, m) => (m.latestCreatedAt > max ? m.latestCreatedAt : max), members[0]!.latestCreatedAt);
          singles.push({
            key: `set:${st}`,
            item: rep.item,
            latestCreatedAt,
            setTitle: st,
            setCount: members.length
          });
        }
      }
      visibleEntries = singles;
      return [{
        label: 'All albums',
        cards: visibleEntries.sort((left, right) => {
          const lVal = left.setTitle && activeSortBy === 'title' ? left.setTitle : sortValue(left, activeSortBy);
          const rVal = right.setTitle && activeSortBy === 'title' ? right.setTitle : sortValue(right, activeSortBy);
          const primary = lVal.localeCompare(rVal, undefined, { numeric: true });
          return (primary || (left.setTitle ?? albumTitle(left.item)).localeCompare(right.setTitle ?? albumTitle(right.item))) * direction;
        })
      }];
    }

    const groups = new SvelteMap<string, Array<{ item: CatalogItem; latestCreatedAt: string }>>();
    for (const entry of albums) {
      for (const value of groupValues(entry.item)) {
        groups.set(value, [...(groups.get(value) ?? []), entry]);
      }
    }
    return [...groups.entries()]
      .sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true }))
      .map(([label, entries]) => ({
        label,
        cards: entries
          .sort((left, right) => {
            const primary = sortValue(left, activeSortBy).localeCompare(sortValue(right, activeSortBy), undefined, { numeric: true });
            return (primary || albumTitle(left.item).localeCompare(albumTitle(right.item))) * direction;
          })
          .map((e): GalleryCard => ({
            key: e.item.albumId ?? `work:${e.item.asset.workId}`,
            item: e.item,
            latestCreatedAt: e.latestCreatedAt
          }))
      }));
  });

  onMount(() => {
    coverFinish.hydrate();
    const stored = localStorage.getItem('aby.gallery-settings');
    if (stored) {
      try {
        const value = JSON.parse(stored);
        showTitle = value.showTitle !== false;
        showYear = value.showYear !== false;
        showTags = value.showTags === true;
        showArtist = value.showArtist !== false;
        if (value.tileSize === 'small' || value.tileSize === 'medium' || value.tileSize === 'large' || value.tileSize === 'huge') tileSize = value.tileSize;
        if (['none', 'tags', 'artist', 'year', 'composer', 'collection', 'set'].includes(value.groupBy)) groupBy = value.groupBy;
        if (['recent', 'title', 'artist', 'year', 'composer', 'collection', 'set'].includes(value.sortBy)) sortBy = value.sortBy;
        if (typeof value.sortDescending === 'boolean') sortDescending = value.sortDescending;
      } catch { /* keep gallery defaults */ }
    }
    const sizes: GalleryTileSize[] = ['small', 'medium', 'large', 'huge'];
    const onTileSize = (event: Event) => {
      const detail = (event as CustomEvent<{ size?: GalleryTileSize; step?: -1 | 1 }>).detail;
      if (!detail) return;
      if (detail.size && sizes.includes(detail.size)) {
        tileSize = detail.size;
        persist();
      } else if (detail.step) {
        const idx = sizes.indexOf(tileSize);
        const next = sizes[Math.max(0, Math.min(sizes.length - 1, idx + detail.step))];
        if (next && next !== tileSize) {
          tileSize = next;
          persist();
        }
      }
    };
    window.addEventListener('aby:gallery-tile-size', onTileSize);
    return () => window.removeEventListener('aby:gallery-tile-size', onTileSize);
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

  function handleCrateWheel(event: WheelEvent) {
    if (tileSize !== 'huge') return;
    const el = event.currentTarget as HTMLElement;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      el.scrollLeft += event.deltaY;
      event.preventDefault();
    }
  }

  const displayPopoverId = $derived(embedded ? 'gallery-display-pop-embedded' : 'gallery-display-pop-standalone');
</script>

<div class="gallery-view" class:embedded class:is-huge={tileSize === 'huge'} data-cover-finish={$coverFinish} role="region" aria-label="Album gallery">
  <div class="gallery-content">
    {#if openSetTitle}
      <div class="set-breadcrumb">
        <button type="button" class="set-back-btn" onclick={() => (openSetTitle = null)}>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          All albums
        </button>
        <span class="set-crumb-title">{openSetTitle}</span>
      </div>
    {/if}
    {#each albumGroups as group (group.label)}
      <section class="gallery-group">
        {#if activeGroupBy !== 'none' && !openSetTitle}<h2>{group.label}<small>{group.cards.length}</small></h2>{/if}
        <div class="gallery-grid" class:small={tileSize === 'small'} class:large={tileSize === 'large'} class:huge={tileSize === 'huge'} onwheel={handleCrateWheel}>
          {#each group.cards as card (card.key)}
            {@const item = card.item}
            {@const playing = isCardPlaying(card)}
            <div class="swipe-container" class:is-set={Boolean(card.setTitle)} class:is-playing={playing}>
              {#if ondelete && !card.setTitle}
                <div class="swipe-delete-indicator" aria-hidden="true">DELETE</div>
              {/if}
              <button
                type="button"
                class="gallery-album"
                class:is-playing={playing}
                onclick={(e) => {
                  if (card.setTitle) {
                    openSetTitle = card.setTitle;
                  } else {
                    handleSelect(item, e);
                  }
                }}
                ontouchstart={(e) => { if (!card.setTitle) onAlbumTouchStart(e, card.key); }}
                ontouchmove={onAlbumTouchMove}
                ontouchend={(e) => { if (!card.setTitle) onAlbumTouchEnd(e, item); }}
                style={activeSwipeKey === card.key ? `transform: translateX(${activeSwipeOffset}px); transition: none;` : 'transform: translateX(0); transition: transform 0.2s ease;'}
              >
                <span class="gallery-cover">
                  {#if item.coverUrl}<img src={tileSize === 'huge' ? item.coverUrl : `${item.coverUrl}${item.coverUrl.includes('?') ? '&' : '?'}w=360`} alt="" loading="lazy" decoding="async" />{:else}<span>{(card.setTitle ?? albumTitle(item)).slice(0, 1)}</span>{/if}
                  {#if playing}
                    <span class="playing-badge" aria-label="Now playing"></span>
                  {/if}
                  {#if card.setCount}
                    <span class="set-badge">{card.setCount} VOLS</span>
                  {/if}
                </span>
                {#if showTitle || showYear || showArtist || showTags}
                  <span class="gallery-meta">
                    {#if showTitle}<strong>{card.setTitle ?? albumTitle(item)}</strong>{/if}
                    {#if showArtist}<small>{artist(item)}</small>{/if}
                    {#if showYear}<small>{card.setCount ? `Collection · ${card.setCount} discs` : (item.releaseDate ?? '—')}</small>{/if}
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
      {#each (['small', 'medium', 'large', 'huge'] as const) as size (size)}
        <button
          type="button"
          class:active={tileSize === size}
          onclick={() => { tileSize = size; persist(); }}
          title={size === 'huge' ? 'Huge · Batea shelf (Shift+H)' : `Tile size: ${size} (Shift+${size.slice(0, 1).toUpperCase()})`}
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
    <div class="popover-sep" aria-hidden="true"></div>
    <div class="popover-finish">
      <span>Cover finish</span>
      <div class="finish-pills" role="group" aria-label="Cover finish preset">
        {#each COVER_FINISH_OPTIONS as opt (opt.id)}
          <button
            type="button"
            class:active={$coverFinish === opt.id}
            onclick={() => coverFinish.set(opt.id as CoverFinish)}
            title={opt.hint}
          >{opt.label}</button>
        {/each}
      </div>
    </div>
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

  /* Huge (H) — iTunes batea / full-height horizontal record-crate shelf */
  .gallery-view.is-huge .gallery-content {
    display: flex;
    flex-direction: column;
    padding: 12px 18px 68px;
  }

  .gallery-view.is-huge .gallery-group {
    flex: 1 0 auto;
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: calc(100% - 8px);
  }

  .gallery-grid.huge {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 20px;
    overflow-x: auto;
    overflow-y: hidden;
    scroll-snap-type: x proximity;
    padding: 10px 12px 16px;
    scrollbar-width: thin;
  }

  .gallery-grid.huge .swipe-container {
    flex: 0 0 min(62svh, 540px, 80vw);
    width: min(62svh, 540px, 80vw);
    scroll-snap-align: center;
    background: transparent;
  }

  .gallery-grid.huge .gallery-album {
    background: transparent;
  }

  .gallery-grid.huge .gallery-cover {
    border-radius: 3px;
    box-shadow: 0 22px 54px rgba(0, 0, 0, 0.65), 0 4px 14px rgba(0, 0, 0, 0.45);
  }

  .gallery-grid.huge .gallery-meta {
    min-height: 62px;
    padding: 12px 4px 4px;
    text-align: center;
    gap: 4px;
  }

  .gallery-grid.huge .gallery-meta strong {
    font-size: 14px;
    letter-spacing: -0.01em;
  }

  .gallery-grid.huge .gallery-meta small {
    font-size: 10.5px;
  }

  .swipe-container {
    position: relative;
    overflow: hidden;
    background: #000;
    transition: box-shadow 0.2s ease, outline-color 0.2s ease;
  }

  .swipe-container.is-playing {
    outline: 2px solid var(--signal);
    outline-offset: -2px;
    box-shadow: 0 0 0 1px var(--signal), 0 0 22px rgba(198, 255, 82, 0.28);
    z-index: 2;
  }

  .gallery-grid.huge .swipe-container.is-playing {
    outline: none;
    box-shadow: none;
  }

  .gallery-grid.huge .swipe-container.is-playing .gallery-cover {
    outline: 2px solid var(--signal);
    outline-offset: 3px;
    box-shadow: 0 0 28px rgba(198, 255, 82, 0.34), 0 22px 54px rgba(0, 0, 0, 0.65);
  }

  .gallery-album.is-playing .gallery-meta strong {
    color: var(--signal);
  }

  .playing-badge {
    position: absolute;
    top: 8px;
    left: 8px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--signal);
    box-shadow: 0 0 0 2px rgba(10, 11, 10, 0.78), 0 0 10px var(--signal);
    z-index: 3;
    pointer-events: none;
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
    position: relative;
    aspect-ratio: 1;
    display: grid;
    place-items: center;
    overflow: hidden;
    background: #20231d;
    color: var(--signal);
    font: 40px Georgia, serif;
  }

  .swipe-container.is-set {
    box-shadow: 0 -2px 0 rgba(198, 255, 82, 0.28), 0 -4px 0 rgba(198, 255, 82, 0.12);
  }

  .set-badge {
    position: absolute;
    top: 7px;
    right: 7px;
    padding: 3px 6px;
    border-radius: 4px;
    background: rgba(14, 15, 14, 0.88);
    border: 1px solid rgba(198, 255, 82, 0.45);
    color: var(--signal);
    font: 600 8px ui-monospace, monospace;
    letter-spacing: 0.08em;
  }

  .set-breadcrumb {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 2px 0 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--line);
  }

  .set-back-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 10px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.04);
    color: var(--signal);
    font: 10px ui-monospace, monospace;
    cursor: pointer;
  }

  .set-back-btn:hover {
    background: rgba(255, 255, 255, 0.1);
  }

  .set-crumb-title {
    color: #f2f3ef;
    font: 600 11px ui-monospace, monospace;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .gallery-cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    transition: filter 240ms ease, transform 280ms cubic-bezier(.2, .8, .2, 1);
  }

  .gallery-view:not([data-cover-finish="raw"]) .gallery-cover::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 0 0 1px rgba(255, 255, 255, 0.06);
    background: linear-gradient(135deg, rgba(255, 255, 255, 0.08) 0%, transparent 48%);
    mix-blend-mode: soft-light;
  }

  .gallery-view[data-cover-finish="editorial"] .gallery-cover img {
    filter: contrast(1.06) saturate(1.08) brightness(1.02);
  }

  .gallery-view[data-cover-finish="vivid"] .gallery-cover img {
    filter: contrast(1.13) saturate(1.22) brightness(1.04);
  }

  .gallery-view[data-cover-finish="archive"] .gallery-cover img {
    filter: contrast(1.05) saturate(0.94) sepia(0.08) brightness(1.01);
  }

  .gallery-view[data-cover-finish="raw"] .gallery-cover img {
    filter: none;
  }

  @media (prefers-reduced-motion: no-preference) {
    .gallery-view:not([data-cover-finish="raw"]) .gallery-album:hover .gallery-cover img {
      transform: scale(1.03);
    }
  }

  .gallery-view:not([data-cover-finish="raw"]) .gallery-album:hover .gallery-cover::after {
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 0 0 1px rgba(198, 255, 82, 0.24);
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

  .popover-sep {
    height: 1px;
    background: rgba(255, 255, 255, 0.1);
    margin: 2px 0;
  }

  .popover-finish {
    display: grid;
    gap: 6px;
  }

  .popover-finish > span {
    color: var(--muted);
    font: 9px ui-monospace, monospace;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .finish-pills {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 4px;
  }

  .finish-pills button {
    padding: 5px 7px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 5px;
    background: rgba(255, 255, 255, 0.03);
    color: var(--muted);
    font: 10px ui-monospace, monospace;
    cursor: pointer;
    text-align: center;
  }

  .finish-pills button:hover {
    color: #fff;
    border-color: rgba(255, 255, 255, 0.26);
  }

  .finish-pills button.active {
    background: var(--signal);
    border-color: var(--signal);
    color: #10110f;
    font-weight: 600;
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
