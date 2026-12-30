<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { onMount, tick } from 'svelte';
  import type { CatalogItem } from '@zztt/aby-domain';
  import { displayTrackTitle } from '$lib/presentation';

  type AvItemSummary = {
    id: string;
    title: string;
    director?: string | null;
    year?: number | null;
    collectionCode?: string | null;
  };

  type SearchResult =
    | { kind: 'album'; id: string; title: string; subtitle: string; meta?: string; coverUrl?: string; item: CatalogItem; score: number }
    | { kind: 'track'; id: string; title: string; subtitle: string; meta?: string; coverUrl?: string; item: CatalogItem; score: number }
    | { kind: 'av'; id: string; title: string; subtitle: string; meta?: string; avId: string; score: number }
    | { kind: 'nav'; id: string; title: string; subtitle: string; href: string; score: number };

  let dialogEl = $state<HTMLDialogElement | null>(null);
  let inputEl = $state<HTMLInputElement | null>(null);
  let open = $state(false);
  let query = $state('');
  let activeIndex = $state(0);
  let loading = $state(false);
  let catalogItems = $state<CatalogItem[]>([]);
  let avItems = $state<AvItemSummary[]>([]);
  let fetchedOnce = $state(false);

  const navRoutes = [
    { id: 'nav-listen', title: 'Listen', subtitle: 'Audio player & unified Catalog', href: '/player', keywords: 'listen player audio catalog gallery' },
    { id: 'nav-view', title: 'View', subtitle: 'Cinema & audiovisual archive', href: '/view', keywords: 'view cinema video movies film' },
    { id: 'nav-analysis', title: 'Analysis', subtitle: 'Spectral & temporal audio analysis', href: '/analysis', keywords: 'analysis spectral mir waveform' },
    { id: 'nav-workspace', title: 'Workspace', subtitle: 'Captures, segments & shares', href: '/workspace', keywords: 'workspace captures segments' },
    { id: 'nav-inspect', title: 'Inspect', subtitle: 'Ingest & source retirement', href: '/inspect', keywords: 'inspect ingest ref migration' }
  ];

  async function ensureData() {
    if (fetchedOnce || loading) return;
    loading = true;
    try {
      const [catRes, avRes] = await Promise.all([
        fetch('/api/catalog').catch(() => null),
        fetch('/api/av/items').catch(() => null)
      ]);
      if (catRes?.ok) {
        const body = await catRes.json();
        catalogItems = Array.isArray(body.items) ? body.items : [];
      }
      if (avRes?.ok) {
        const body = await avRes.json();
        const raw = Array.isArray(body.items) ? body.items : [];
        avItems = raw.map((entry: any) => ({
          id: entry.id,
          title: entry.title || entry.originalFilename || 'Untitled',
          director: entry.director ?? entry.metadata?.director ?? null,
          year: entry.year ?? entry.metadata?.year ?? null,
          collectionCode: entry.collectionCode ?? null
        }));
      }
      fetchedOnce = true;
    } finally {
      loading = false;
    }
  }

  export async function openModal() {
    open = true;
    query = '';
    activeIndex = 0;
    await tick();
    if (dialogEl && !dialogEl.open) {
      dialogEl.showModal();
    }
    inputEl?.focus();
    void ensureData();
  }

  function closeModal() {
    open = false;
    if (dialogEl?.open) dialogEl.close();
  }

  function normalizeText(value: string) {
    return value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase();
  }

  function scoreFields(tokens: string[], primary: string, secondary: string, extra: string): number {
    if (!tokens.length) return 1;
    const p = normalizeText(primary);
    const s = normalizeText(secondary);
    const e = normalizeText(extra);
    const combined = `${p} ${s} ${e}`;
    let score = 0;
    for (const token of tokens) {
      if (p === token) score += 120;
      else if (p.startsWith(token)) score += 80;
      else if (p.includes(token)) score += 50;
      else if (s.startsWith(token)) score += 40;
      else if (s.includes(token)) score += 28;
      else if (e.includes(token)) score += 14;
      else if (!combined.includes(token)) return 0;
    }
    return score;
  }

  const results = $derived.by<SearchResult[]>(() => {
    const trimmed = query.trim();
    const tokens = trimmed ? normalizeText(trimmed).split(/\s+/).filter(Boolean) : [];
    const out: SearchResult[] = [];

    // Deduplicated albums
    const albumsMap = new Map<string, CatalogItem>();
    for (const item of catalogItems) {
      const key = item.albumId ?? `work:${item.asset.workId}`;
      const existing = albumsMap.get(key);
      if (!existing || (!existing.coverUrl && item.coverUrl)) albumsMap.set(key, item);
    }

    if (!tokens.length) {
      // Show recently added albums + quick nav when query is empty
      const recentAlbums = [...albumsMap.values()]
        .sort((a, b) => b.asset.createdAt.localeCompare(a.asset.createdAt))
        .slice(0, 8);
      for (const item of recentAlbums) {
        out.push({
          kind: 'album',
          id: `alb:${item.albumId ?? item.asset.workId}`,
          title: item.albumTitle ?? item.workTitle,
          subtitle: item.albumArtist ?? item.creator ?? 'Unknown artist',
          meta: item.asset.canonicalMetadata.collectionCode ?? item.releaseDate,
          coverUrl: item.coverUrl,
          item,
          score: 100
        });
      }
      for (const nav of navRoutes) {
        out.push({ kind: 'nav', id: nav.id, title: nav.title, subtitle: nav.subtitle, href: nav.href, score: 10 });
      }
      return out;
    }

    for (const item of albumsMap.values()) {
      const title = item.albumTitle ?? item.workTitle;
      const subtitle = item.albumArtist ?? item.creator ?? 'Unknown artist';
      const extra = [
        item.workTitle,
        item.label,
        item.releaseDate,
        item.asset.canonicalMetadata.collectionCode,
        item.asset.canonicalMetadata.catalogNumber,
        item.asset.canonicalMetadata.notes,
        item.asset.canonicalMetadata.albumNotes,
        ...(item.asset.canonicalMetadata.tags ?? []),
        ...(item.asset.canonicalMetadata.albumTags ?? []),
        ...(item.asset.canonicalMetadata.roles?.map((r) => `${r.name} ${r.role}`) ?? [])
      ].filter(Boolean).join(' ');
      const score = scoreFields(tokens, title, subtitle, extra);
      if (score > 0) {
        out.push({
          kind: 'album',
          id: `alb:${item.albumId ?? item.asset.workId}`,
          title,
          subtitle,
          meta: [item.asset.canonicalMetadata.collectionCode, item.releaseDate].filter(Boolean).join(' · '),
          coverUrl: item.coverUrl,
          item,
          score: score + 15
        });
      }
    }

    for (const item of catalogItems) {
      const title = displayTrackTitle(item.recordingTitle, item.trackNumber);
      const subtitle = `${item.albumArtist ?? item.creator ?? 'Unknown'} — ${item.albumTitle ?? item.workTitle}`;
      const extra = [
        item.workTitle,
        item.asset.objectKey,
        ...(item.asset.canonicalMetadata.tags ?? [])
      ].filter(Boolean).join(' ');
      const score = scoreFields(tokens, title, subtitle, extra);
      if (score > 0) {
        out.push({
          kind: 'track',
          id: `trk:${item.asset.id}`,
          title,
          subtitle,
          meta: item.asset.canonicalMetadata.collectionCode,
          coverUrl: item.coverUrl,
          item,
          score
        });
      }
    }

    for (const av of avItems) {
      const subtitle = [av.director, av.year].filter(Boolean).join(' · ') || 'Audiovisual';
      const score = scoreFields(tokens, av.title, subtitle, av.collectionCode ?? '');
      if (score > 0) {
        out.push({
          kind: 'av',
          id: `av:${av.id}`,
          title: av.title,
          subtitle,
          meta: av.collectionCode ?? 'MOV',
          avId: av.id,
          score: score + 10
        });
      }
    }

    for (const nav of navRoutes) {
      const score = scoreFields(tokens, nav.title, nav.subtitle, nav.keywords);
      if (score > 0) {
        out.push({ kind: 'nav', id: nav.id, title: nav.title, subtitle: nav.subtitle, href: nav.href, score: score - 5 });
      }
    }

    return out.sort((a, b) => b.score - a.score).slice(0, 24);
  });

  $effect(() => {
    void results;
    activeIndex = 0;
  });

  async function selectResult(result: SearchResult) {
    closeModal();
    if (result.kind === 'album' || result.kind === 'track') {
      if (page.url.pathname.startsWith('/player')) {
        window.dispatchEvent(new CustomEvent('aby:smart-find-select', { detail: { assetId: result.item.asset.id } }));
      } else {
        await goto(resolve('/player'), { state: { assetId: result.item.asset.id } });
      }
    } else if (result.kind === 'av') {
      await goto(`${resolve('/view')}?item=${encodeURIComponent(result.avId)}`);
    } else {
      await goto(resolve(result.href as any));
    }
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'p') {
      event.preventDefault();
      if (open) closeModal();
      else void openModal();
    }
  }

  function handleInputKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (results.length) activeIndex = (activeIndex + 1) % results.length;
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length) activeIndex = (activeIndex - 1 + results.length) % results.length;
    } else if (event.key === 'Enter') {
      const hit = results[activeIndex];
      if (hit) {
        event.preventDefault();
        void selectResult(hit);
      }
    }
  }

  // Fallback for browsers without native <dialog closedby="any"> (e.g. Safari)
  function handleDialogClick(event: MouseEvent) {
    if (!dialogEl || 'closedBy' in HTMLDialogElement.prototype) return;
    if (event.target !== dialogEl) return;
    const rect = dialogEl.getBoundingClientRect();
    const inside =
      rect.top <= event.clientY &&
      event.clientY <= rect.top + rect.height &&
      rect.left <= event.clientX &&
      event.clientX <= rect.left + rect.width;
    if (!inside) closeModal();
  }

  onMount(() => {
    const onOpenEvent = () => { void openModal(); };
    window.addEventListener('aby:open-smart-find', onOpenEvent);
    return () => window.removeEventListener('aby:open-smart-find', onOpenEvent);
  });
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<dialog
  bind:this={dialogEl}
  class="smart-find-dialog"
  {...({ closedby: 'any' } as Record<string, string>)}
  aria-label="Global smart find"
  onclose={() => (open = false)}
  onclick={handleDialogClick}
>
  <div class="smart-find-panel">
    <div class="smart-find-input-row">
      <svg class="sf-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        bind:this={inputEl}
        bind:value={query}
        type="search"
        placeholder="Smart find across Aby — albums, tracks, composers, credits, cinema…"
        aria-label="Smart find across Aby"
        onkeydown={handleInputKeydown}
      />
      <kbd>ESC</kbd>
      <button type="button" class="sf-close" onclick={closeModal} aria-label="Close smart find">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </div>

    <div class="smart-find-results" role="listbox" aria-label="Search results">
      {#if loading && !results.length}
        <p class="sf-empty">Indexing Aby…</p>
      {:else if !results.length}
        <p class="sf-empty">No matches for “{query}”.</p>
      {:else}
        {#if !query.trim()}
          <div class="sf-section-label">RECENTLY ADDED &amp; QUICK JUMP</div>
        {/if}
        {#each results as result, idx (result.id)}
          <button
            type="button"
            role="option"
            aria-selected={idx === activeIndex}
            class="sf-row"
            class:active={idx === activeIndex}
            onmouseenter={() => (activeIndex = idx)}
            onclick={() => selectResult(result)}
          >
            <span class="sf-thumb">
              {#if (result.kind === 'album' || result.kind === 'track') && result.coverUrl}
                <img src={result.coverUrl} alt="" />
              {:else}
                <span class="sf-badge">{result.kind.toUpperCase()}</span>
              {/if}
            </span>
            <span class="sf-copy">
              <strong>{result.title}</strong>
              <small>{result.subtitle}</small>
            </span>
            {#if 'meta' in result && result.meta}
              <span class="sf-meta">{result.meta}</span>
            {/if}
            <span class="sf-kind">{result.kind}</span>
          </button>
        {/each}
      {/if}
    </div>
  </div>
</dialog>

<style>
  .smart-find-dialog {
    width: min(640px, calc(100vw - 24px));
    max-width: 640px;
    margin: min(12vh, 96px) auto auto;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 10px;
    background: rgba(16, 17, 15, 0.97);
    color: #f2f3ef;
    box-shadow: 0 24px 80px rgba(0, 0, 0, 0.72);
    overflow: hidden;
  }

  .smart-find-dialog::backdrop {
    background: rgba(6, 7, 6, 0.68);
    backdrop-filter: blur(6px);
  }

  .smart-find-panel {
    display: flex;
    flex-direction: column;
    max-height: min(72svh, 560px);
  }

  .smart-find-input-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-bottom: 1px solid var(--line, rgba(255, 255, 255, 0.1));
  }

  .sf-icon {
    color: var(--signal, #c6ff52);
    flex: 0 0 auto;
  }

  .smart-find-input-row input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    background: transparent;
    color: #fff;
    font: 13px/1.3 ui-sans-serif, system-ui, sans-serif;
    outline: none;
  }

  .smart-find-input-row input::placeholder {
    color: var(--muted, #8c8f88);
  }

  .smart-find-input-row kbd {
    padding: 2px 6px;
    border: 1px solid rgba(255, 255, 255, 0.15);
    border-radius: 4px;
    color: var(--muted, #8c8f88);
    font: 9px ui-monospace, monospace;
  }

  .sf-close {
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--muted, #8c8f88);
    cursor: pointer;
  }

  .sf-close:hover {
    color: #fff;
    background: rgba(255, 255, 255, 0.08);
  }

  .smart-find-results {
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .sf-section-label {
    padding: 6px 10px 4px;
    color: var(--muted, #8c8f88);
    font: 9px ui-monospace, monospace;
    letter-spacing: 0.12em;
  }

  .sf-empty {
    margin: 0;
    padding: 28px 14px;
    text-align: center;
    color: var(--muted, #8c8f88);
    font: 11px ui-monospace, monospace;
  }

  .sf-row {
    width: 100%;
    display: grid;
    grid-template-columns: 36px minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 10px;
    padding: 7px 10px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: #f2f3ef;
    text-align: left;
    cursor: pointer;
  }

  .sf-row.active,
  .sf-row:hover {
    background: rgba(198, 255, 82, 0.12);
  }

  .sf-thumb {
    width: 36px;
    height: 36px;
    border-radius: 4px;
    overflow: hidden;
    background: #20231d;
    display: grid;
    place-items: center;
    flex: 0 0 auto;
  }

  .sf-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .sf-badge {
    font: 8px ui-monospace, monospace;
    color: var(--signal, #c6ff52);
    letter-spacing: 0.05em;
  }

  .sf-copy {
    min-width: 0;
    display: grid;
    gap: 2px;
  }

  .sf-copy strong,
  .sf-copy small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sf-copy strong {
    font-size: 12px;
    font-weight: 500;
  }

  .sf-copy small {
    color: var(--muted, #8c8f88);
    font-size: 11px;
  }

  .sf-meta {
    color: var(--muted, #8c8f88);
    font: 9px ui-monospace, monospace;
    white-space: nowrap;
  }

  .sf-kind {
    padding: 2px 6px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.06);
    color: var(--signal, #c6ff52);
    font: 8px ui-monospace, monospace;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  @media (max-width: 640px) {
    .smart-find-dialog {
      width: calc(100vw - 16px);
      margin: 12px auto auto;
    }
    .sf-meta {
      display: none;
    }
  }
</style>
