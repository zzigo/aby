<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { onMount, tick } from 'svelte';
  import type { CatalogItem } from '@zztt/aby-domain';
  import { displayTrackTitle } from '$lib/presentation';

  type WorkspaceMovieSummary = {
    id: string;
    title: string;
    creator: string;
    year: string;
    source: string;
    tags: string[];
  };

  type SearchResult =
    | { kind: 'collection'; id: string; folder: string; code: string; title: string; subtitle: string; meta: string; isCentury: boolean; score: number }
    | { kind: 'set'; id: string; title: string; subtitle: string; meta?: string; coverUrl?: string; item: CatalogItem; score: number }
    | { kind: 'album'; id: string; title: string; subtitle: string; meta?: string; coverUrl?: string; item: CatalogItem; score: number }
    | { kind: 'track'; id: string; title: string; subtitle: string; meta?: string; coverUrl?: string; item: CatalogItem; score: number }
    | { kind: 'film'; id: string; title: string; subtitle: string; meta?: string; source: string; score: number }
    | { kind: 'nav'; id: string; title: string; subtitle: string; href: string; score: number };

  const CENTURY_META: Record<string, { label: string; keywords: string }> = {
    '01': { label: 'Siglo I — Antigüedad', keywords: '1 01 s1 siglo 1 antiguedad grecia roma' },
    '11': { label: 'Siglo XI', keywords: '11 s11 siglo 11 xi medieval canto gregoriano' },
    '12': { label: 'Siglo XII', keywords: '12 s12 siglo 12 xii medieval organum ars antiqua' },
    '13': { label: 'Siglo XIII', keywords: '13 s13 siglo 13 xiii medieval trovadores' },
    '14': { label: 'Siglo XIV', keywords: '14 s14 siglo 14 xiv ars nova machaut' },
    '15': { label: 'Siglo XV', keywords: '15 s15 siglo 15 xv renacimiento ockeghem dufay' },
    '16': { label: 'Siglo XVI', keywords: '16 s16 siglo 16 xvi renacimiento polifonia' },
    '17': { label: 'Siglo XVII', keywords: '17 s17 siglo 17 xvii barroco temprano monteverdi biber' },
    '18': { label: 'Siglo XVIII', keywords: '18 s18 siglo 18 xviii barroco clasicismo bach mozart' },
    '19': { label: 'Siglo XIX', keywords: '19 s19 siglo 19 xix romanticismo' },
    '20': { label: 'Siglo XX', keywords: '20 s20 siglo 20 xx contemporanea vanguardia' },
    '20e': { label: 'Siglo XX Early', keywords: '20 20e s20 siglo 20 early modernismo' },
    '20l': { label: 'Siglo XX Late', keywords: '20 20l s20 siglo 20 late stockhausen ligeti vanguardia contemporanea' },
    '21': { label: 'Siglo XXI', keywords: '21 s21 siglo 21 xxi contemporanea actual' },
    '21lat': { label: 'Siglo XXI Latinoamérica', keywords: '21 21lat siglo 21 latinoamerica contemporanea' }
  };

  const COLLECTION_META: Record<string, { label: string; keywords: string }> = {
    tango: { label: 'Tango', keywords: 'tango milonga buenos aires orquesta' },
    urban: { label: 'Urban', keywords: 'urban hip hop rap electronic beats' },
    rock: { label: 'Rock', keywords: 'rock prog indie pop' },
    caribe: { label: 'Caribe', keywords: 'caribe cumbia salsa son bolero colombia cuba' },
    hablado: { label: 'Hablado', keywords: 'hablado spoken word poesia entrevistas radio' },
    antropologia: { label: 'Antropología', keywords: 'antropologia etnomusicologia campo folk mundo tradicional' },
    impro: { label: 'Impro', keywords: 'impro improvisacion free jazz experimental' },
    opera: { label: 'Ópera', keywords: 'opera lirica teatro musical' },
    funk: { label: 'Funk & Disco', keywords: 'funk disco soul groove' },
    autres: { label: 'Autres', keywords: 'autres varios chanson' },
    espana: { label: 'España', keywords: 'espana flamenco iberica' },
    brasil: { label: 'Brasil', keywords: 'brasil mpb bossa samba' },
    soundtrack: { label: 'Soundtrack', keywords: 'soundtrack cine ost bandas sonoras' }
  };

  function describeCollection(code: string): { title: string; keywords: string; isCentury: boolean } {
    const low = normalizeText(code);
    const century = CENTURY_META[low];
    if (century) return { title: century.label, keywords: `${code} ${century.keywords} coleccion collection gallery`, isCentury: true };
    if (/^\d{1,2}[a-z]*$/i.test(code)) {
      const num = code.replace(/[^\d]/g, '');
      return { title: `Siglo ${code.toUpperCase()}`, keywords: `${code} ${num} s${num} siglo ${num} coleccion collection gallery`, isCentury: true };
    }
    const named = COLLECTION_META[low];
    if (named) return { title: named.label, keywords: `${code} ${named.keywords} coleccion collection gallery`, isCentury: false };
    const pretty = code.charAt(0).toUpperCase() + code.slice(1);
    return { title: pretty, keywords: `${code} ${pretty} coleccion collection gallery`, isCentury: false };
  }

  let dialogEl = $state<HTMLDialogElement | null>(null);
  let inputEl = $state<HTMLInputElement | null>(null);
  let open = $state(false);
  let query = $state('');
  let activeIndex = $state(0);
  let loading = $state(false);
  let catalogItems = $state<CatalogItem[]>([]);
  let movieItems = $state<WorkspaceMovieSummary[]>([]);
  let lastFetchedAt = $state(0);

  const navRoutes = [
    { id: 'nav-listen', title: 'Listen', subtitle: 'Audio player & unified Catalog', href: '/player', keywords: 'listen player audio catalog gallery' },
    { id: 'nav-view', title: 'View', subtitle: 'Cinema & audiovisual archive', href: '/view', keywords: 'view cinema video movies film series' },
    { id: 'nav-analysis', title: 'Analysis', subtitle: 'Spectral & temporal audio analysis', href: '/analysis', keywords: 'analysis spectral mir waveform' },
    { id: 'nav-workspace', title: 'Workspace', subtitle: 'Table, lossless/lossy quality, captures & bulk edit', href: '/workspace', keywords: 'workspace captures segments lossless lossy quality' },
    { id: 'nav-inspect', title: 'Inspect', subtitle: 'Ingest & source retirement', href: '/inspect', keywords: 'inspect ingest ref migration' }
  ];

  async function ensureData(force = false) {
    const now = Date.now();
    if (!force && lastFetchedAt > 0 && now - lastFetchedAt < 15_000) return;
    if (loading) return;
    loading = true;
    try {
      const [catRes, wsRes] = await Promise.all([
        fetch('/api/catalog').catch(() => null),
        fetch('/api/workspace').catch(() => null)
      ]);
      if (catRes?.ok) {
        const body = await catRes.json();
        if (Array.isArray(body.items)) catalogItems = body.items;
      }
      if (wsRes?.ok) {
        const body = await wsRes.json();
        const rows = Array.isArray(body.rows) ? body.rows : [];
        movieItems = rows
          .filter((r: any) => r.media === 'movie' || r.type === 'movie')
          .map((r: any) => ({
            id: String(r.id),
            title: String(r.title || 'Untitled'),
            creator: String(r.creator || ''),
            year: String(r.year || ''),
            source: String(r.source || ''),
            tags: Array.isArray(r.tags) ? r.tags : []
          }));
      }
      lastFetchedAt = Date.now();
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
      if (p === token) score += 140;
      else if (p.startsWith(token)) score += 90;
      else if (p.includes(token)) score += 55;
      else if (s.startsWith(token)) score += 44;
      else if (s.includes(token)) score += 30;
      else if (e.includes(token)) score += 14;
      else if (!combined.includes(token)) return 0;
    }
    return score;
  }

  const results = $derived.by<SearchResult[]>(() => {
    const trimmed = query.trim();
    const tokens = trimmed ? normalizeText(trimmed).split(/\s+/).filter(Boolean) : [];

    // Deduplicated albums, album sets & collections
    const albumsMap = new Map<string, CatalogItem>();
    const setsMap = new Map<string, { title: string; count: number; rep: CatalogItem }>();
    const collectionsMap = new Map<string, { folder: string; code: string; albums: Set<string>; tracks: number }>();
    for (const item of catalogItems) {
      const key = item.albumId ?? `work:${item.asset.workId}`;
      const existing = albumsMap.get(key);
      if (!existing || (!existing.coverUrl && item.coverUrl)) albumsMap.set(key, item);
      const setTitle = item.asset.canonicalMetadata.albumSet?.title;
      if (setTitle) {
        const cur = setsMap.get(setTitle);
        if (!cur) setsMap.set(setTitle, { title: setTitle, count: 1, rep: item });
        else if (!cur.rep.coverUrl && item.coverUrl) cur.rep = item;
      }
      const parts = item.asset.objectKey.split('/');
      if (parts[0] === 'aby' && parts[1] === 'aud' && parts[2]) {
        const code = parts[2];
        const folder = `aby/aud/${code}`;
        let col = collectionsMap.get(folder);
        if (!col) {
          col = { folder, code, albums: new Set(), tracks: 0 };
          collectionsMap.set(folder, col);
        }
        col.albums.add(key);
        col.tracks += 1;
      }
    }
    // Count distinct albums per set
    for (const [st, info] of setsMap.entries()) {
      let c = 0;
      for (const item of albumsMap.values()) {
        if (item.asset.canonicalMetadata.albumSet?.title === st) c += 1;
      }
      info.count = c;
    }

    const collectionEntries = [...collectionsMap.values()].map((col) => {
      const info = describeCollection(col.code);
      return {
        ...col,
        title: info.title,
        keywords: info.keywords,
        isCentury: info.isCentury
      };
    });

    if (!tokens.length) {
      const out: SearchResult[] = [];
      const topCollections = [...collectionEntries]
        .sort((a, b) => b.albums.size - a.albums.size)
        .slice(0, 6);
      for (const col of topCollections) {
        out.push({
          kind: 'collection',
          id: `col:${col.folder}`,
          folder: col.folder,
          code: col.code.toUpperCase(),
          title: col.title,
          subtitle: `Focus Gallery · ${col.albums.size} albums · ${col.tracks} tracks`,
          meta: `${col.albums.size} ALB`,
          isCentury: col.isCentury,
          score: 120
        });
      }
      const recentAlbums = [...albumsMap.values()]
        .sort((a, b) => b.asset.createdAt.localeCompare(a.asset.createdAt))
        .slice(0, 6);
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

    const collectionHits: SearchResult[] = [];
    const normalizedQuery = normalizeText(trimmed);
    for (const col of collectionEntries) {
      const codeNorm = normalizeText(col.code);
      const codeNum = codeNorm.replace(/^0+/, '');
      const exactShortcut =
        normalizedQuery === codeNorm
        || (codeNum.length > 0 && normalizedQuery === codeNum)
        || normalizedQuery === `s${codeNum}`
        || normalizedQuery === `siglo ${codeNum}`
        || normalizedQuery === normalizeText(col.title);
      const baseScore = scoreFields(tokens, col.code, col.title, col.keywords);
      if (exactShortcut || baseScore > 0) {
        collectionHits.push({
          kind: 'collection',
          id: `col:${col.folder}`,
          folder: col.folder,
          code: col.code.toUpperCase(),
          title: col.title,
          subtitle: `Focus Gallery · ${col.albums.size} albums · ${col.tracks} tracks`,
          meta: `${col.albums.size} ALB`,
          isCentury: col.isCentury,
          score: exactShortcut ? 420 : baseScore + 95
        });
      }
    }

    const setHits: SearchResult[] = [];
    for (const info of setsMap.values()) {
      const score = scoreFields(tokens, info.title, info.rep.albumArtist ?? info.rep.creator ?? '', 'collection box set');
      if (score > 0) {
        setHits.push({
          kind: 'set',
          id: `set:${info.title}`,
          title: info.title,
          subtitle: `${info.count} volumes · ${info.rep.albumArtist ?? info.rep.creator ?? 'Collection'}`,
          meta: `${info.count} VOLS`,
          coverUrl: info.rep.coverUrl,
          item: info.rep,
          score: score + 28
        });
      }
    }

    const albumHits: SearchResult[] = [];
    for (const item of albumsMap.values()) {
      const title = item.albumTitle ?? item.workTitle;
      const subtitle = item.albumArtist ?? item.creator ?? 'Unknown artist';
      const extra = [
        item.workTitle,
        item.label,
        item.releaseDate,
        item.asset.canonicalMetadata.collectionCode,
        item.asset.canonicalMetadata.catalogNumber,
        item.asset.canonicalMetadata.albumSet?.title,
        item.asset.canonicalMetadata.notes,
        item.asset.canonicalMetadata.albumNotes,
        item.asset.objectKey,
        ...(item.asset.canonicalMetadata.tags ?? []),
        ...(item.asset.canonicalMetadata.albumTags ?? []),
        ...(item.asset.canonicalMetadata.roles?.map((r) => `${r.name} ${r.role}`) ?? [])
      ].filter(Boolean).join(' ');
      const score = scoreFields(tokens, title, subtitle, extra);
      if (score > 0) {
        albumHits.push({
          kind: 'album',
          id: `alb:${item.albumId ?? item.asset.workId}`,
          title,
          subtitle,
          meta: [item.asset.canonicalMetadata.collectionCode, item.releaseDate].filter(Boolean).join(' · '),
          coverUrl: item.coverUrl,
          item,
          score: score + 22
        });
      }
    }

    const filmHits: SearchResult[] = [];
    for (const m of movieItems) {
      const subtitle = [m.creator, m.year].filter(Boolean).join(' · ') || 'Cinema';
      const score = scoreFields(tokens, m.title, subtitle, `${m.source} ${m.tags.join(' ')}`);
      if (score > 0) {
        filmHits.push({
          kind: 'film',
          id: `film:${m.id}`,
          title: m.title,
          subtitle,
          meta: m.year || 'MOV',
          source: m.source,
          score: score + 20
        });
      }
    }

    const trackHits: SearchResult[] = [];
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
        trackHits.push({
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

    const navHits: SearchResult[] = [];
    for (const nav of navRoutes) {
      const score = scoreFields(tokens, nav.title, nav.subtitle, nav.keywords);
      if (score > 0) {
        navHits.push({ kind: 'nav', id: nav.id, title: nav.title, subtitle: nav.subtitle, href: nav.href, score: score - 5 });
      }
    }

    // Balanced merge so tracks never crowd out matching collections, albums, sets, or films
    const topCols = collectionHits.sort((a, b) => b.score - a.score).slice(0, 8);
    const topSets = setHits.sort((a, b) => b.score - a.score).slice(0, 6);
    const topAlbums = albumHits.sort((a, b) => b.score - a.score).slice(0, 14);
    const topFilms = filmHits.sort((a, b) => b.score - a.score).slice(0, 8);
    const topTracks = trackHits.sort((a, b) => b.score - a.score).slice(0, 16);
    return [...topCols, ...topSets, ...topAlbums, ...topFilms, ...topTracks, ...navHits]
      .sort((a, b) => b.score - a.score)
      .slice(0, 40);
  });

  $effect(() => {
    void results;
    activeIndex = 0;
  });

  async function selectResult(result: SearchResult) {
    closeModal();
    if (result.kind === 'collection') {
      if (page.url.pathname.startsWith('/player')) {
        window.dispatchEvent(new CustomEvent('aby:smart-find-collection', { detail: { folder: result.folder } }));
      } else {
        await goto(`${resolve('/player')}?catalog=gallery&expand=1&folder=${encodeURIComponent(result.folder)}`);
      }
    } else if (result.kind === 'album' || result.kind === 'track' || result.kind === 'set') {
      if (page.url.pathname.startsWith('/player')) {
        window.dispatchEvent(new CustomEvent('aby:smart-find-select', { detail: { assetId: result.item.asset.id } }));
      } else {
        await goto(resolve('/player'), { state: { assetId: result.item.asset.id } });
      }
    } else if (result.kind === 'film') {
      await goto(resolve('/view'));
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
        placeholder="Smart find — try tango, urban, rock, 16, 17, 20L, or any album/track…"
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
          <div class="sf-section-label">RECENTLY ADDED &amp; QUICK JUMP · {catalogItems.length} tracks · {movieItems.length} films</div>
        {/if}
        {#each results as result, idx (result.id)}
          <button
            type="button"
            role="option"
            aria-selected={idx === activeIndex}
            class="sf-row"
            class:is-collection={result.kind === 'collection'}
            class:is-century={result.kind === 'collection' && result.isCentury}
            class:active={idx === activeIndex}
            onmouseenter={() => (activeIndex = idx)}
            onclick={() => selectResult(result)}
          >
            <span class="sf-thumb" class:sf-thumb-col={result.kind === 'collection'}>
              {#if result.kind === 'collection'}
                <span class="sf-col-code">{result.code.slice(0, 5)}</span>
              {:else if (result.kind === 'album' || result.kind === 'track' || result.kind === 'set') && result.coverUrl}
                <img src={`${result.coverUrl}${result.coverUrl.includes('?') ? '&' : '?'}w=64`} alt="" loading="lazy" decoding="async" />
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
            <span class="sf-kind" class:sf-kind-col={result.kind === 'collection'}>{result.kind === 'collection' ? (result.isCentury ? 'century' : 'collection') : result.kind}</span>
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

  .sf-row.is-collection {
    background: rgba(255, 184, 77, 0.06);
    box-shadow: inset 2px 0 #ffb84d;
  }

  .sf-row.is-collection.active,
  .sf-row.is-collection:hover {
    background: rgba(255, 184, 77, 0.17);
  }

  .sf-row.is-collection .sf-copy strong {
    color: #ffd085;
  }

  .sf-row.is-collection.is-century {
    background: rgba(102, 217, 255, 0.06);
    box-shadow: inset 2px 0 #66d9ff;
  }

  .sf-row.is-collection.is-century.active,
  .sf-row.is-collection.is-century:hover {
    background: rgba(102, 217, 255, 0.17);
  }

  .sf-row.is-collection.is-century .sf-copy strong {
    color: #9be7ff;
  }

  .sf-thumb-col {
    background: rgba(255, 184, 77, 0.14);
    border: 1px solid rgba(255, 184, 77, 0.35);
  }

  .sf-row.is-century .sf-thumb-col {
    background: rgba(102, 217, 255, 0.14);
    border-color: rgba(102, 217, 255, 0.35);
  }

  .sf-col-code {
    font: 700 9.5px ui-monospace, monospace;
    letter-spacing: 0.04em;
    color: #ffb84d;
  }

  .sf-row.is-century .sf-col-code {
    color: #66d9ff;
  }

  .sf-kind-col {
    background: rgba(255, 184, 77, 0.16);
    color: #ffb84d;
  }

  .sf-row.is-century .sf-kind-col {
    background: rgba(102, 217, 255, 0.16);
    color: #66d9ff;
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
