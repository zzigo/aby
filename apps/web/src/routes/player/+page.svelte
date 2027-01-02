<script lang="ts">
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import { onMount } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import type { Capture, CatalogItem, CatalogSegment, TimedTextDocument } from '@zztt/aby-domain';
  import type { PageData } from './$types';
  import { displayTrackTitle, formatDuration, formatTechnicalFormat } from '$lib/presentation';
  import {
    currentPlayback,
    currentPlaybackTimeMs,
    loadPlayback,
    loadSegmentPlayback,
    playbackIsPlaying,
    setPlaybackCatalog,
    standbyPlayback,
    type PlaybackContextItem
  } from '$lib/player';
  import AssetAnalysisView from '$lib/components/AssetAnalysisView.svelte';
  import WaveformView from '$lib/components/WaveformView.svelte';
  import FloatingCapture from '$lib/components/FloatingCapture.svelte';
  import TrackEditor from '$lib/components/TrackEditor.svelte';
  import AlbumEditor from '$lib/components/AlbumEditor.svelte';
  import GalleryView, { type GalleryGroupBy, type GallerySortBy, type GalleryTileSize } from '$lib/components/GalleryView.svelte';
  import { coverFinish, COVER_FINISH_OPTIONS } from '$lib/cover-finish';
  import { readInterfaceState, saveInterfaceState, DEFAULT_INTERFACE_STATE } from '$lib/interface-state';

  const views = ['Cover', 'Waveform', 'Analysis'] as const;
  type CatalogView = 'list' | 'gallery';
  type CatalogMode = 'album' | 'work' | 'creator' | 'folder' | 'tag';
  type DrawerMode = 'minimized' | 'strip' | 'half' | 'full';
  const DRAWER_BAR_HEIGHT = 54;
  let { data }: { data: PageData } = $props();
  let items = $state<CatalogItem[]>([]);
  let selected = $state<CatalogItem | null>(null);
  let viewIndex = $state(0);
  let drawerMode = $state<DrawerMode>('minimized');
  const drawerOpen = $derived(drawerMode !== 'minimized');
  const drawerExpanded = $derived(drawerMode === 'full');
  let galleryTileSize = $state<GalleryTileSize>('medium');
  let viewportHeight = $state(900);
  let viewportWidth = $state(1280);
  let isDraggingDrawer = $state(false);
  let dragHeightPx = $state<number | null>(null);
  let drawerAnnouncement = $state('');
  let tracklistOpen = $state(false);
  let loading = $state(true);
  let message = $state('');
  // Fresh default: Gallery view grouped by folder. Replaced by the saved interface state on mount.
  let catalogView = $state<CatalogView>(DEFAULT_INTERFACE_STATE.catalogView);
  let catalogMode = $state<CatalogMode>(DEFAULT_INTERFACE_STATE.catalogMode);
  let interfaceStateReady = $state(false);
  let catalogSortBy = $state<GallerySortBy>('recent');
  let catalogSortDesc = $state(true);
  let catalogQuery = $state('');
  let filterOpen = $state(false);
  const galleryGroupBy = $derived<GalleryGroupBy>(
    catalogMode === 'album' ? 'none'
    : catalogMode === 'work' ? 'year'
    : catalogMode === 'creator' ? 'composer'
    : catalogMode === 'folder' ? 'collection'
    : 'tags'
  );
  let activeFolder = $state<string | null>(null);
  let favoriteFolders = $state<string[]>([]);
  let recentFolders = $state<string[]>([]);
  let folderTreeOpen = $state(false);
  let openActionsId = $state<string | null>(null);
  let editingItem = $state<CatalogItem | null>(null);
  let editingAlbumItems = $state<CatalogItem[] | null>(null);
  let autoOpenRelink = $state(false);
  let coverFlipped = $state(false);
  let bookletPageIndex = $state(-1);
  let bookletAssetId = $state('');
  let captureBusy = $state(false);
  let lastCapture = $state<Capture | null>(null);
  let lyricsOpen = $state(false);
  let lyricsDocument = $state<TimedTextDocument | null>(null);
  let lyricsLoading = $state(false);
  let lyricsScrollElement = $state<HTMLElement | null>(null);
  let itemGesture = { id: '', x: 0, y: 0 };
  let suppressClickId = '';
  let gestureStart = { x: 0, y: 0 };
  let handleDrag = { active: false, pointerId: -1, startY: 0, startHeight: DRAWER_BAR_HEIGHT, moved: false };
  let suppressHandleClick = false;
  let announcementTimer: ReturnType<typeof setTimeout> | null = null;

  const stripAllowed = $derived(!(catalogView === 'gallery' && galleryTileSize === 'huge'));
  const playbarVisible = $derived(Boolean($currentPlayback || selected));
  const playbarApproxHeight = $derived(playbarVisible ? (viewportWidth <= 760 ? 48 : 46) : 0);
  const maxDrawerHeight = $derived(Math.max(DRAWER_BAR_HEIGHT + 120, Math.round(viewportHeight - 64 - playbarApproxHeight)));
  const stripHeightPx = $derived.by(() => {
    const cap = Math.round(maxDrawerHeight * 0.44);
    if (catalogView === 'list') return Math.min(256, Math.max(DRAWER_BAR_HEIGHT + 96, cap));
    const isNarrow = viewportWidth <= 640;
    const tileW = galleryTileSize === 'small'
      ? (isNarrow ? 108 : 132)
      : galleryTileSize === 'large'
        ? (isNarrow ? 156 : 276)
        : (isNarrow ? 150 : 192);
    // Bar (54) + 1 square cover (tileW) + card meta (~58) + top/bottom padding (~28)
    return Math.min(cap, Math.max(DRAWER_BAR_HEIGHT + 120, DRAWER_BAR_HEIGHT + tileW + 86));
  });
  const halfHeightPx = $derived(Math.max(stripHeightPx + 48, Math.round(maxDrawerHeight * 0.52)));
  const drawerSnapModes = $derived<DrawerMode[]>(stripAllowed ? ['minimized', 'strip', 'half', 'full'] : ['minimized', 'half', 'full']);
  const drawerSnapHeight = (mode: DrawerMode): number => {
    if (mode === 'minimized') return DRAWER_BAR_HEIGHT;
    if (mode === 'strip') return stripAllowed ? stripHeightPx : halfHeightPx;
    if (mode === 'half') return halfHeightPx;
    return maxDrawerHeight;
  };
  const activeDrawerHeightPx = $derived(
    isDraggingDrawer && dragHeightPx !== null ? dragHeightPx : drawerSnapHeight(drawerMode)
  );

  function setDrawerMode(next: DrawerMode, announce = false) {
    const resolved: DrawerMode = next === 'strip' && !stripAllowed ? 'half' : next;
    drawerMode = resolved;
    if (announce) {
      const labels: Record<DrawerMode, string> = {
        minimized: 'Catalog minimized',
        strip: 'Catalog set to single album row',
        half: 'Catalog set to half height',
        full: 'Catalog expanded to full window'
      };
      drawerAnnouncement = labels[resolved];
      if (announcementTimer) clearTimeout(announcementTimer);
      announcementTimer = setTimeout(() => { drawerAnnouncement = ''; }, 1200);
    }
  }

  function cycleDrawerMode() {
    const modes = drawerSnapModes;
    const idx = modes.indexOf(drawerMode);
    const next = modes[(idx + 1) % modes.length] ?? 'minimized';
    setDrawerMode(next, true);
  }

  $effect(() => {
    if (drawerMode === 'strip' && !stripAllowed) {
      drawerMode = 'half';
    }
  });
  const storageSuffix = $derived(data.user?.id ?? 'anonymous');
  const folderOptions = $derived.by(() => {
    const paths: string[] = [];
    for (const item of items) {
      const parts = item.asset.objectKey.split('/');
      if (parts[0] !== 'aby' || !['aud', 'mov'].includes(parts[1] ?? '')) continue;
      const directory = parts.slice(0, -1);
      for (let end = 3; end <= directory.length; end += 1) {
        const path = directory.slice(0, end).join('/');
        if (!paths.includes(path)) paths.push(path);
      }
    }
    return paths.sort((left, right) => left.localeCompare(right));
  });
  const shortcutFolders = $derived([...favoriteFolders, ...recentFolders]
    .filter((path, index, paths) => paths.indexOf(path) === index && folderOptions.includes(path)).slice(0, 5));
  const visibleItems = $derived.by(() => {
    const folderItems = activeFolder ? items.filter((item) => item.asset.objectKey.startsWith(`${activeFolder}/`)) : items;
    const query = catalogQuery.trim().toLocaleLowerCase();
    if (!query) return folderItems;
    return folderItems.filter((item) => [
      item.workTitle, item.albumTitle, item.recordingTitle, item.creator, item.albumArtist,
      item.asset.canonicalMetadata.collectionCode, item.asset.objectKey,
      ...(item.asset.canonicalMetadata.tags ?? []),
      ...(item.asset.canonicalMetadata.albumTags ?? []),
      ...Object.values(item.asset.technicalMetadata.tags)
    ].some((value) => value?.toLocaleLowerCase().includes(query)));
  });
  const sortTracks = (tracks: CatalogItem[]) => tracks.sort((a, b) =>
    (a.trackNumber ?? Number.MAX_SAFE_INTEGER) - (b.trackNumber ?? Number.MAX_SAFE_INTEGER)
    || a.recordingTitle.localeCompare(b.recordingTitle, undefined, { numeric: true })
  );
  const catalogGroups = $derived.by(() => {
    const works = new SvelteMap<string, { id: string; title: string; direct: CatalogItem[]; albums: SvelteMap<string, { id: string; title: string; items: CatalogItem[] }> }>();
    for (const item of visibleItems) {
      let work = works.get(item.asset.workId);
      if (!work) {
        work = { id: item.asset.workId, title: item.workTitle, direct: [], albums: new SvelteMap() };
        works.set(item.asset.workId, work);
      }
      if (item.albumId && item.albumTitle) {
        let album = work.albums.get(item.albumId);
        if (!album) { album = { id: item.albumId, title: item.albumTitle, items: [] }; work.albums.set(item.albumId, album); }
        album.items.push(item);
      } else work.direct.push(item);
    }
    return [...works.values()].map((work) => ({
      ...work, direct: sortTracks(work.direct),
      albums: [...work.albums.values()].map((album) => ({ ...album, items: sortTracks(album.items) }))
        .sort((a, b) => a.title.localeCompare(b.title))
    })).sort((a, b) => a.title.localeCompare(b.title));
  });
  const albumGroups = $derived.by(() => {
    const groups = new SvelteMap<string, { id: string; title: string; albumId?: string; latestCreatedAt: string; items: CatalogItem[] }>();
    for (const item of visibleItems) {
      const id = item.albumId ?? `direct:${item.asset.workId}`;
      let group = groups.get(id);
      if (!group) {
        group = { id, title: item.albumTitle ?? item.workTitle, ...(item.albumId ? { albumId: item.albumId } : {}), latestCreatedAt: item.asset.createdAt, items: [] };
        groups.set(id, group);
      } else if (item.asset.createdAt > group.latestCreatedAt) {
        group.latestCreatedAt = item.asset.createdAt;
      }
      group.items.push(item);
    }
    const dir = catalogSortDesc ? -1 : 1;
    return [...groups.values()]
      .map((group) => ({ ...group, items: sortTracks(group.items) }))
      .sort((left, right) => {
        if (catalogSortBy === 'recent') {
          return (left.latestCreatedAt.localeCompare(right.latestCreatedAt) || left.title.localeCompare(right.title)) * dir;
        }
        return left.title.localeCompare(right.title) * dir;
      });
  });
  const creatorGroups = $derived.by(() => nestedGroups(visibleItems, (item) => item.albumArtist || item.creator || 'Unknown', (item) => item.workTitle));
  const folderGroups = $derived.by(() => nestedGroups(
    visibleItems,
    (item) => item.asset.canonicalMetadata.collectionCode || item.asset.objectKey.split('/')[2] || 'uncatalogued',
    (item) => item.albumArtist || item.creator || item.asset.objectKey.split('/')[3] || 'Unknown'
  ));
  const tagGroups = $derived.by(() => {
    const groups = new SvelteMap<string, { id: string; title: string; items: CatalogItem[] }>();
    for (const item of visibleItems) {
      const canonicalTags = [...new Set([
        ...(item.asset.canonicalMetadata.tags ?? []),
        ...(item.asset.canonicalMetadata.albumTags ?? [])
      ])];
      const labels = canonicalTags.length
        ? canonicalTags
        : [item.asset.canonicalMetadata.collectionCode || 'untagged'];
      for (const label of labels) {
        const id = label.toLocaleLowerCase();
        let group = groups.get(id);
        if (!group) { group = { id, title: label, items: [] }; groups.set(id, group); }
        group.items.push(item);
      }
    }
    return [...groups.values()].map((group) => ({ ...group, items: sortTracks(group.items) }))
      .sort((left, right) => left.title.localeCompare(right.title));
  });
  const navigationAlbums = $derived.by(() => {
    const groups = new SvelteMap<string, { id: string; title: string; items: CatalogItem[] }>();
    for (const item of items) {
      const id = item.albumId ?? `work:${item.asset.workId}`;
      let group = groups.get(id);
      if (!group) {
        group = { id, title: item.albumTitle ?? item.workTitle, items: [] };
        groups.set(id, group);
      }
      group.items.push(item);
    }
    return [...groups.values()]
      .map((group) => ({ ...group, items: sortTracks(group.items) }))
      .sort((left, right) => left.title.localeCompare(right.title));
  });
  const selectedAlbumId = $derived(selected ? selected.albumId ?? `work:${selected.asset.workId}` : '');
  const selectedAlbumIndex = $derived(navigationAlbums.findIndex((album) => album.id === selectedAlbumId));
  const selectedAlbumItems = $derived(selectedAlbumIndex >= 0 ? navigationAlbums[selectedAlbumIndex]?.items ?? [] : []);
  const selectedAssetId = $derived(selected?.asset.id ?? '');
  const selectedBookletPages = $derived(selected?.asset.canonicalMetadata.bookletPages ?? []);
  const selectedTrackIndex = $derived(selectedAssetId ? selectedAlbumItems.findIndex((item) => item.asset.id === selectedAssetId) : -1);
  const activeLyricIndex = $derived.by(() => {
    if (!lyricsDocument?.cues.length || lyricsDocument.syncLevel === 'none') return -1;
    const adjustedTime = ($currentPlaybackTimeMs - lyricsDocument.offsetMs) / lyricsDocument.timeScale;
    let active = -1;
    for (const [index, cue] of lyricsDocument.cues.entries()) {
      if (cue.startMs !== null && cue.startMs <= adjustedTime) active = index;
      else if (cue.startMs !== null && cue.startMs > adjustedTime) break;
    }
    return active;
  });
  $effect(() => {
    if (selectedAssetId !== bookletAssetId) {
      bookletAssetId = selectedAssetId;
      bookletPageIndex = -1;
    }
  });
  $effect(() => {
    const index = activeLyricIndex;
    const container = lyricsScrollElement;
    if (!$playbackIsPlaying || index < 0 || !container) return;
    requestAnimationFrame(() => {
      const active = container.querySelector<HTMLElement>(`[data-lyric-index="${index}"]`);
      if (!active) return;
      const viewport = window.visualViewport;
      const viewportAnchor = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) * .75;
      const containerRect = container.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      const localAnchor = Math.max(0, Math.min(container.clientHeight, viewportAnchor - containerRect.top));
      const activeContentCenter = activeRect.top - containerRect.top + container.scrollTop + activeRect.height / 2;
      container.scrollTo({ top: Math.max(0, activeContentCenter - localAnchor), behavior: 'smooth' });
    });
  });

  function nestedGroups(source: CatalogItem[], parentTitle: (item: CatalogItem) => string, childTitle: (item: CatalogItem) => string) {
    const parents = new SvelteMap<string, { id: string; title: string; children: SvelteMap<string, { id: string; title: string; items: CatalogItem[] }> }>();
    for (const item of source) {
      const title = parentTitle(item);
      const id = title.toLocaleLowerCase();
      let parent = parents.get(id);
      if (!parent) { parent = { id, title, children: new SvelteMap() }; parents.set(id, parent); }
      const nestedTitle = childTitle(item);
      const nestedId = nestedTitle.toLocaleLowerCase();
      let child = parent.children.get(nestedId);
      if (!child) { child = { id: nestedId, title: nestedTitle, items: [] }; parent.children.set(nestedId, child); }
      child.items.push(item);
    }
    return [...parents.values()].map((parent) => ({
      id: parent.id, title: parent.title,
      children: [...parent.children.values()].map((child) => ({ ...child, items: sortTracks(child.items) }))
        .sort((left, right) => left.title.localeCompare(right.title))
    })).sort((left, right) => left.title.localeCompare(right.title));
  }

  function asciiSlug(value: string, maxLen: number): string {
    return value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, maxLen);
  }

  function primaryWordSlug(value: string, maxLen = 10): string {
    const cleaned = value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/^the\s+/i, '')
      .trim();
    const parts = cleaned.split(/[^a-zA-Z0-9]+/).filter(Boolean);
    // Prefer surname for "First Last" when two words, otherwise first word
    const word = parts.length === 2 ? parts[1]! : (parts[0] ?? 'aby');
    return word.toLowerCase().slice(0, maxLen) || 'aby';
  }

  const permalinkByAssetId = $derived.by(() => {
    const map = new SvelteMap<string, string>();
    const used = new Map<string, number>();
    for (const item of items) {
      const creatorPart = primaryWordSlug(item.albumArtist ?? item.creator ?? item.albumTitle ?? 'aby', 10);
      const trackPart = String(item.trackNumber ?? 0).padStart(2, '0');
      const titlePart = asciiSlug(displayTrackTitle(item.recordingTitle, item.trackNumber) || item.workTitle, 10) || 'track';
      const base = `${creatorPart}-${trackPart}-${titlePart}`;
      const count = used.get(base) ?? 0;
      used.set(base, count + 1);
      map.set(item.asset.id, count === 0 ? base : `${base}-${item.asset.id.slice(0, 4)}`);
    }
    return map;
  });

  $effect(() => {
    if (!selected || typeof window === 'undefined') return;
    const slug = permalinkByAssetId.get(selected.asset.id);
    if (!slug) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('p') !== slug) {
      url.searchParams.set('p', slug);
      url.searchParams.delete('asset');
      window.history.replaceState(window.history.state, '', `${url.pathname}?${url.searchParams.toString()}`);
    }
  });

  async function copyPermalink() {
    if (!selected || typeof window === 'undefined') return;
    const slug = permalinkByAssetId.get(selected.asset.id);
    const url = new URL(window.location.href);
    if (slug) {
      url.searchParams.set('p', slug);
      url.searchParams.delete('asset');
    }
    try {
      await navigator.clipboard.writeText(url.toString());
      message = `Permalink copied: ?p=${slug}`;
    } catch {
      message = url.toString();
    }
  }

  function folderLabel(path: string) {
    return path.replace(/^aby\//, '');
  }

  function persistFolders() {
    localStorage.setItem(`aby.favorite-folders:${storageSuffix}`, JSON.stringify(favoriteFolders));
    localStorage.setItem(`aby.recent-folders:${storageSuffix}`, JSON.stringify(recentFolders));
  }

  function selectFolder(path: string | null) {
    activeFolder = path;
    folderTreeOpen = false;
    if (path) recentFolders = [path, ...recentFolders.filter((candidate) => candidate !== path)].slice(0, 5);
    persistFolders();
  }

  function toggleFavorite(path: string) {
    favoriteFolders = favoriteFolders.includes(path)
      ? favoriteFolders.filter((candidate) => candidate !== path)
      : [path, ...favoriteFolders];
    persistFolders();
  }

  function playbackContext(item: CatalogItem): PlaybackContextItem {
    return {
      assetId: item.asset.id,
      title: displayTrackTitle(item.recordingTitle, item.trackNumber),
      subtitle: item.albumArtist ?? item.creator ?? item.albumTitle ?? item.workTitle,
      ...(item.albumId ? { albumId: item.albumId } : {}),
      ...(item.trackNumber !== undefined ? { trackNumber: item.trackNumber } : {})
    };
  }

  function syncPlaybackCatalog(source: CatalogItem[] = items) {
    setPlaybackCatalog(source.map(playbackContext));
  }

  onMount(async () => {
    try {
      let response = await fetch('/api/catalog', { headers: { accept: 'application/json' } });
      let ct = response.headers.get('content-type') ?? '';
      if (!ct.includes('application/json')) {
        await new Promise((r) => setTimeout(r, 650));
        response = await fetch('/api/catalog', { headers: { accept: 'application/json' } });
        ct = response.headers.get('content-type') ?? '';
      }
      if (!ct.includes('application/json')) {
        throw new Error(response.redirected ? 'Session expired — reload to sign in' : `Catalog temporarily unavailable (${response.status}) — reload to retry`);
      }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Catalog could not be loaded');
      items = body.items;
      syncPlaybackCatalog(items);
      const navigationState = page.state as { assetId?: unknown };
      const params = new URL(window.location.href).searchParams;
      const requestedAssetId = typeof navigationState.assetId === 'string'
        ? navigationState.assetId
        : params.get('asset');
      const requestedSlug = params.get('p')?.trim().toLowerCase();
      const relinkAlbumId = params.get('relink');
      let slugMatch: CatalogItem | undefined;
      if (requestedSlug) {
        for (const item of items) {
          if (permalinkByAssetId.get(item.asset.id) === requestedSlug) {
            slugMatch = item;
            break;
          }
        }
      }
      const playingMatch = $currentPlayback?.assetId
        ? items.find((item) => item.asset.id === $currentPlayback?.assetId)
        : undefined;
      selected = slugMatch
        ?? items.find((item) => item.asset.id === requestedAssetId)
        ?? playingMatch
        ?? items[0]
        ?? null;
      if (relinkAlbumId) {
        editAlbumById(relinkAlbumId);
        autoOpenRelink = true;
      }
      let savedInterface: ReturnType<typeof readInterfaceState> = null;
      try {
        const storedFavorites: unknown = JSON.parse(localStorage.getItem(`aby.favorite-folders:${storageSuffix}`) ?? '[]');
        const storedRecents: unknown = JSON.parse(localStorage.getItem(`aby.recent-folders:${storageSuffix}`) ?? '[]');
        favoriteFolders = Array.isArray(storedFavorites) ? storedFavorites.filter((value): value is string => typeof value === 'string') : [];
        recentFolders = Array.isArray(storedRecents) ? storedRecents.filter((value): value is string => typeof value === 'string') : [];
        savedInterface = readInterfaceState();
        const storedView = savedInterface?.catalogView ?? localStorage.getItem('aby.catalog-view');
        if (storedView === 'list' || storedView === 'gallery') catalogView = storedView;
        if (savedInterface?.catalogMode) catalogMode = savedInterface.catalogMode;
        if (savedInterface && typeof savedInterface.viewIndex === 'number') viewIndex = savedInterface.viewIndex;
        const storedSort = localStorage.getItem('aby.catalog-sort');
        if (storedSort && ['recent', 'title', 'artist', 'year', 'composer', 'collection', 'set'].includes(storedSort)) {
          catalogSortBy = storedSort as GallerySortBy;
        }
        const storedDesc = localStorage.getItem('aby.catalog-sort-desc');
        if (storedDesc === 'true' || storedDesc === 'false') catalogSortDesc = storedDesc === 'true';
        const storedGallery = localStorage.getItem('aby.gallery-settings');
        if (storedGallery) {
          const parsed = JSON.parse(storedGallery);
          if (parsed?.tileSize === 'small' || parsed?.tileSize === 'medium' || parsed?.tileSize === 'large' || parsed?.tileSize === 'huge') {
            galleryTileSize = parsed.tileSize;
          }
        }
      } catch {
        favoriteFolders = [];
        recentFolders = [];
      }
      if (!recentFolders.length && items[0]) {
        const parts = items[0].asset.objectKey.split('/');
        const workFolder = parts.slice(0, Math.min(5, parts.length - 1)).join('/');
        if (workFolder.startsWith('aby/')) recentFolders = [workFolder];
      }
      const urlCatalog = page.url.searchParams.get('catalog');
      const urlExpand = page.url.searchParams.get('expand');
      const urlFolder = page.url.searchParams.get('folder');
      if (urlFolder) {
        activeFolder = urlFolder;
        catalogQuery = '';
      } else if (savedInterface?.activeFolder && items.some((item) => item.asset.objectKey.startsWith(`${savedInterface.activeFolder}/`))) {
        activeFolder = savedInterface.activeFolder;
      }
      if (urlCatalog === 'gallery' || urlCatalog === 'list') {
        setCatalogView(urlCatalog);
        setDrawerMode(urlExpand === '1' || urlCatalog === 'gallery' ? 'full' : 'half');
      } else if (savedInterface?.drawerMode) {
        setDrawerMode(savedInterface.drawerMode);
      } else {
        // No saved interface yet: open the Gallery (folder mode) full window.
        setDrawerMode(DEFAULT_INTERFACE_STATE.drawerMode);
      }
      if (savedInterface?.filterOpen) filterOpen = true;
      if (savedInterface?.folderTreeOpen) folderTreeOpen = true;
      interfaceStateReady = true;
      message = '';
      if (selected?.hasLyrics) await loadLyricsDocument(true);
    } catch (error) {
      message = error instanceof Error ? error.message : 'Catalog could not be loaded';
      setDrawerMode('half');
    } finally {
      loading = false;
    }
  });

  onMount(() => {
    const sortByDigit: Record<string, GallerySortBy> = {
      Digit1: 'recent',
      Digit2: 'title',
      Digit3: 'artist',
      Digit4: 'year',
      Digit5: 'composer',
      Digit6: 'collection',
      Digit7: 'set'
    };
    const groupByDigit: Record<string, CatalogMode> = {
      Digit0: 'album',
      Digit1: 'work',
      Digit2: 'creator',
      Digit3: 'folder',
      Digit4: 'tag'
    };

    const focusCatalogSearch = () => {
      if (drawerMode === 'minimized' || drawerMode === 'strip') setDrawerMode('half');
      filterOpen = true;
      requestAnimationFrame(() => {
        const input = document.querySelector<HTMLInputElement>('.catalog-search-inline input');
        input?.focus();
        input?.select();
      });
    };

    const handlePlayerAction = (event: Event) => {
      const type = (event as CustomEvent<{ type?: string }>).detail?.type;
      if (type === 'gallery-full') {
        if (drawerMode === 'full' && catalogView === 'gallery') {
          setDrawerMode('minimized');
        } else {
          setCatalogView('gallery');
          setDrawerMode('full');
        }
      } else if (type === 'list') {
        if (drawerOpen && catalogView === 'list') {
          setDrawerMode('minimized');
        } else {
          setCatalogView('list');
          setDrawerMode('half');
        }
      } else if (type === 'filter') {
        focusCatalogSearch();
      }
    };

    const handleShortcut = async (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], dialog[open], [popover]:popover-open')
        || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;

      const lower = event.key.toLowerCase();

      if (event.key === 'Escape') {
        if (tracklistOpen) { tracklistOpen = false; event.preventDefault(); return; }
        if (drawerOpen) { setDrawerMode('minimized'); event.preventDefault(); return; }
        if (coverFlipped) { coverFlipped = false; event.preventDefault(); return; }
        return;
      }

      if (event.code === 'Space') {
        event.preventDefault();
        if (target instanceof HTMLElement && target.closest('button')) target.blur();
        const audio = document.querySelector<HTMLAudioElement>('.persistent-player-audio');
        if (audio) {
          window.dispatchEvent(new Event('aby:toggle-playback'));
        } else if (selected) {
          await playItem(selected);
        }
        return;
      }

      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        if (event.shiftKey) await navigateAlbum(-1);
        else await navigateTrack(-1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        if (event.shiftKey) await navigateAlbum(1);
        else await navigateTrack(1);
        return;
      }

      if (event.shiftKey && sortByDigit[event.code]) {
        event.preventDefault();
        catalogSortBy = sortByDigit[event.code]!;
        handleCatalogSortChange();
        if (!drawerOpen) setDrawerMode('half');
        return;
      }

      if (!event.shiftKey && groupByDigit[event.code]) {
        event.preventDefault();
        catalogMode = groupByDigit[event.code]!;
        if (!drawerOpen) setDrawerMode('half');
        return;
      }

      if (event.shiftKey) {
        if (lower === 's') {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent('aby:gallery-tile-size', { detail: { size: 'small' } }));
        } else if (lower === 'm') {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent('aby:gallery-tile-size', { detail: { size: 'medium' } }));
        } else if (lower === 'l') {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent('aby:gallery-tile-size', { detail: { size: 'large' } }));
        } else if (lower === 'h') {
          event.preventDefault();
          setCatalogView('gallery');
          setDrawerMode('full');
          requestAnimationFrame(() => {
            window.dispatchEvent(new CustomEvent('aby:gallery-tile-size', { detail: { size: 'huge' } }));
          });
        } else if (lower === 'r') {
          event.preventDefault();
          toggleCatalogSortDir();
        } else if (lower === 'c') {
          event.preventDefault();
          coverFinish.cycle();
        }
        return;
      }

      if (event.key === '[') {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('aby:gallery-tile-size', { detail: { step: -1 } }));
      } else if (event.key === ']') {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('aby:gallery-tile-size', { detail: { step: 1 } }));
      } else if (lower === 't') {
        if (selected && selectedAlbumItems.length > 0) {
          event.preventDefault();
          tracklistOpen = !tracklistOpen;
        }
      } else if (lower === 'i') {
        if (selected) {
          event.preventDefault();
          viewIndex = 0;
          if (coverFlipped) coverFlipped = false;
          else showCoverMetadata();
        }
      } else if (lower === 'c' && $currentPlayback) {
        event.preventDefault();
        const endMs = $currentPlaybackTimeMs;
        const startMs = Math.max(0, endMs - 5000);
        if (endMs > startMs) await saveAudioCapture(startMs, endMs);
      } else if (lower === 'e') {
        event.preventDefault();
        const playingItem = items.find((item) => item.asset.id === $currentPlayback?.assetId);
        const targetItem = selected ?? playingItem;
        if (targetItem) editAlbumForItem(targetItem);
      }
    };

    window.addEventListener('keydown', handleShortcut);
    window.addEventListener('aby:player-action', handlePlayerAction);
    const handleSmartFind = (event: Event) => {
      const assetId = (event as CustomEvent<{ assetId?: string }>).detail?.assetId;
      if (!assetId) return;
      const hit = items.find((item) => item.asset.id === assetId);
      if (hit) {
        viewIndex = 0;
        void playItem(hit);
      }
    };
    const handleSmartFindCollection = (event: Event) => {
      const folder = (event as CustomEvent<{ folder?: string }>).detail?.folder;
      if (!folder) return;
      activeFolder = folder;
      catalogQuery = '';
      filterOpen = false;
      setCatalogView('gallery');
      setDrawerMode('full');
    };
    window.addEventListener('aby:smart-find-select', handleSmartFind);
    window.addEventListener('aby:smart-find-collection', handleSmartFindCollection);
    return () => {
      window.removeEventListener('keydown', handleShortcut);
      window.removeEventListener('aby:player-action', handlePlayerAction);
      window.removeEventListener('aby:smart-find-select', handleSmartFind);
      window.removeEventListener('aby:smart-find-collection', handleSmartFindCollection);
    };
  });

  // Persist the interface state whenever the user changes it (after the initial restore).
  $effect(() => {
    const snapshot = {
      catalogView,
      catalogMode,
      drawerMode,
      activeFolder,
      filterOpen,
      folderTreeOpen,
      viewIndex
    };
    if (!interfaceStateReady) return;
    saveInterfaceState(snapshot);
  });

  function setCatalogView(next: CatalogView) {
    catalogView = next;
    localStorage.setItem('aby.catalog-view', next);
  }

  function handleCatalogSortChange() {
    if (catalogSortBy === 'recent') catalogSortDesc = true;
    localStorage.setItem('aby.catalog-sort', catalogSortBy);
    localStorage.setItem('aby.catalog-sort-desc', String(catalogSortDesc));
  }

  function toggleCatalogSortDir() {
    catalogSortDesc = !catalogSortDesc;
    localStorage.setItem('aby.catalog-sort-desc', String(catalogSortDesc));
  }

  $effect(() => {
    const activeId = $currentPlayback?.assetId;
    if (!activeId || !items.length) return;
    if (selected?.asset.id === activeId) return;
    const hit = items.find((item) => item.asset.id === activeId);
    if (hit) {
      selected = hit;
      coverFlipped = false;
      lyricsOpen = false;
      lyricsDocument = null;
      if (hit.hasLyrics) void loadLyricsDocument(true);
    }
  });

  $effect(() => {
    if (selected) {
      standbyPlayback.set({
        ...playbackContext(selected),
        durationMs: selected.asset.technicalMetadata.durationMs
      });
    } else {
      standbyPlayback.set(null);
    }
  });

  onMount(() => {
    coverFinish.hydrate();
    const syncViewport = () => {
      viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      viewportWidth = window.innerWidth;
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('resize', syncViewport);
    return () => {
      standbyPlayback.set(null);
      window.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('resize', syncViewport);
    };
  });

  function selectView(direction: number) {
    viewIndex = (viewIndex + direction + views.length) % views.length;
  }

  async function navigateTrack(direction: -1 | 1) {
    if (selectedTrackIndex < 0 || !selectedAlbumItems.length) return;
    const target = selectedAlbumItems[(selectedTrackIndex + direction + selectedAlbumItems.length) % selectedAlbumItems.length];
    if (target) await playItem(target);
  }

  async function navigateAlbum(direction: -1 | 1) {
    const target = navigationAlbums[selectedAlbumIndex + direction]?.items[0];
    if (target) await playItem(target);
  }

  function startViewGesture(event: TouchEvent) {
    const touch = event.touches[0];
    if (touch) gestureStart = { x: touch.clientX, y: touch.clientY };
  }

  function endViewGesture(event: TouchEvent) {
    const touch = event.changedTouches[0];
    if (!touch) return;
    const deltaX = touch.clientX - gestureStart.x;
    const deltaY = touch.clientY - gestureStart.y;
    if (Math.abs(deltaX) > 56 && Math.abs(deltaX) > Math.abs(deltaY)) selectView(deltaX < 0 ? 1 : -1);
  }

  function handleDrawerPointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    const el = event.currentTarget as HTMLElement;
    handleDrag = {
      active: true,
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: activeDrawerHeightPx,
      moved: false
    };
    try { el.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }

  function handleDrawerPointerMove(event: PointerEvent) {
    if (!handleDrag.active || event.pointerId !== handleDrag.pointerId) return;
    const deltaY = handleDrag.startY - event.clientY;
    if (!handleDrag.moved && Math.abs(deltaY) < 6) return;
    handleDrag.moved = true;
    isDraggingDrawer = true;
    dragHeightPx = Math.max(DRAWER_BAR_HEIGHT, Math.min(maxDrawerHeight, Math.round(handleDrag.startHeight + deltaY)));
  }

  function finishDrawerDrag(event?: PointerEvent, cancelled = false) {
    if (!handleDrag.active) return;
    const wasMoved = handleDrag.moved;
    const finalHeight = dragHeightPx ?? handleDrag.startHeight;
    const deltaY = event ? handleDrag.startY - event.clientY : finalHeight - handleDrag.startHeight;
    handleDrag = { active: false, pointerId: -1, startY: 0, startHeight: DRAWER_BAR_HEIGHT, moved: false };
    isDraggingDrawer = false;
    dragHeightPx = null;

    if (!wasMoved || cancelled) return;

    suppressHandleClick = true;
    requestAnimationFrame(() => { suppressHandleClick = false; });

    const modes = drawerSnapModes;
    // Slight directional bias so short deliberate drags feel snappy
    const biased = Math.max(DRAWER_BAR_HEIGHT, Math.min(maxDrawerHeight, finalHeight + Math.sign(deltaY) * Math.min(28, Math.abs(deltaY) * 0.18)));
    let nearest: DrawerMode = modes[0]!;
    let minDist = Infinity;
    for (const mode of modes) {
      const dist = Math.abs(drawerSnapHeight(mode) - biased);
      if (dist < minDist) {
        minDist = dist;
        nearest = mode;
      }
    }
    setDrawerMode(nearest, true);
  }

  function handleDrawerClick() {
    if (suppressHandleClick) {
      suppressHandleClick = false;
      return;
    }
    cycleDrawerMode();
  }

  function handleDrawerKeydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const modes = drawerSnapModes;
    const idx = Math.max(0, modes.indexOf(drawerMode));
    const nextIdx = event.key === 'ArrowUp'
      ? Math.min(modes.length - 1, idx + 1)
      : Math.max(0, idx - 1);
    setDrawerMode(modes[nextIdx]!, true);
  }

  async function playItem(item: CatalogItem) {
    selected = item;
    lastCapture = null;
    coverFlipped = false;
    lyricsOpen = false;
    lyricsDocument = null;
    message = '';
    try {
      const context = playbackContext(item);
      await loadPlayback(context.assetId, context.title, context.subtitle, {
        ...(context.albumId ? { albumId: context.albumId } : {}),
        ...(context.trackNumber !== undefined ? { trackNumber: context.trackNumber } : {})
      });
      if (item.hasLyrics) await loadLyricsDocument(true);
      message = '';
    } catch (error) {
      message = error instanceof Error ? error.message : 'Playback failed';
    }
  }

  async function playSegment(item: CatalogItem, segment: CatalogSegment) {
    selected = item;
    try {
      await loadSegmentPlayback(
        item.asset.id,
        segment.label || `${item.workTitle} · segment`,
        item.albumArtist ?? item.creator ?? displayTrackTitle(item.recordingTitle, item.trackNumber),
        segment.startTimeMs,
        segment.endTimeMs
      );
      message = '';
    } catch (error) {
      message = error instanceof Error ? error.message : 'Segment playback failed';
    }
  }

  function startItemGesture(event: PointerEvent, item: CatalogItem) {
    itemGesture = { id: item.asset.id, x: event.clientX, y: event.clientY };
  }

  async function endItemGesture(event: PointerEvent, item: CatalogItem) {
    if (itemGesture.id !== item.asset.id) return;
    const deltaX = event.clientX - itemGesture.x;
    const deltaY = event.clientY - itemGesture.y;
    itemGesture = { id: '', x: 0, y: 0 };
    if (Math.abs(deltaX) < 64 || Math.abs(deltaX) <= Math.abs(deltaY) * 1.4) return;
    suppressClickId = item.asset.id;
    if (deltaX > 0) openActionsId = openActionsId === item.asset.id ? null : item.asset.id;
    else await removeItem(item);
  }

  function cancelItemGesture(_event: PointerEvent, item: CatalogItem) {
    if (itemGesture.id !== item.asset.id) return;
    itemGesture = { id: '', x: 0, y: 0 };
  }

  function editItem(item: CatalogItem) {
    openActionsId = null;
    suppressClickId = '';
    editingAlbumItems = null;
    editingItem = item;
  }

  function editAlbumById(albumId: string) {
    autoOpenRelink = false;
    openActionsId = null;
    suppressClickId = '';
    const completeAlbum = items.filter((item) => item.albumId === albumId);
    if (!completeAlbum.length) {
      message = 'This album no longer resolves in the catalog.';
      return;
    }
    editingItem = null;
    editingAlbumItems = sortTracks([...completeAlbum]);
  }

  function editAlbumForItem(item: CatalogItem) {
    if (item.albumId) editAlbumById(item.albumId);
    else editItem(item);
  }

  function playFromCatalog(item: CatalogItem) {
    if (suppressClickId === item.asset.id) { suppressClickId = ''; return; }
    playItem(item);
  }

  async function removeItem(item: CatalogItem) {
    const before = items;
    items = items.filter((candidate) => candidate.asset.id !== item.asset.id);
    syncPlaybackCatalog(items);
    if (selected?.asset.id === item.asset.id) selected = items[0] ?? null;
    try {
      const response = await fetch(`/api/assets/${item.asset.id}`, { method: 'DELETE' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Delete failed');
      message = '';
    } catch (error) {
      items = before;
      syncPlaybackCatalog(items);
      message = error instanceof Error ? error.message : 'Delete failed';
    }
  }

  function replaceItem(updated: CatalogItem) {
    items = items.map((item) => item.asset.id === updated.asset.id ? updated : item);
    syncPlaybackCatalog(items);
    if (selected?.asset.id === updated.asset.id) selected = updated;
    if (editingItem?.asset.id === updated.asset.id) editingItem = updated;
  }

  function replaceAlbumItems(updated: CatalogItem[]) {
    const replacements = new Map(updated.map((item) => [item.asset.id, item]));
    items = items.map((item) => replacements.get(item.asset.id) ?? item);
    syncPlaybackCatalog(items);
    if (selected) selected = replacements.get(selected.asset.id) ?? selected;
    if (editingItem) editingItem = replacements.get(editingItem.asset.id) ?? editingItem;
    editingAlbumItems = updated;
  }

  async function regenerateItem(item: CatalogItem) {
    message = 'Refreshing metadata…';
    try {
      const response = await fetch(`/api/assets/${item.asset.id}/metadata`, { method: 'POST' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Metadata refresh failed');
      replaceItem(body.item); openActionsId = null; message = '';
    } catch (error) { message = error instanceof Error ? error.message : 'Metadata refresh failed'; }
  }

  async function loadLyricsDocument(open: boolean) {
    if (!selected?.hasLyrics) return;
    if (lyricsDocument) { lyricsOpen = open; return; }
    const assetId = selected.asset.id;
    lyricsLoading = true;
    try {
      const response = await fetch(`/api/assets/${assetId}/lyrics`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Lyrics could not be loaded');
      if (selected?.asset.id !== assetId) return;
      lyricsDocument = body.lyrics;
      lyricsOpen = open && Boolean(lyricsDocument);
    } catch (error) {
      message = error instanceof Error ? error.message : 'Lyrics could not be loaded';
    } finally {
      lyricsLoading = false;
    }
  }

  async function toggleLyrics() {
    if (lyricsOpen) { lyricsOpen = false; return; }
    await loadLyricsDocument(true);
  }

  async function showCoverMetadata() {
    coverFlipped = true;
    bookletPageIndex = -1;
    if (selected?.hasLyrics && !lyricsDocument) await loadLyricsDocument(false);
  }

  function navigateBooklet(direction: number) {
    bookletPageIndex = Math.max(-1, Math.min(selectedBookletPages.length - 1, bookletPageIndex + direction));
  }

  function acceptLyrics(lyrics: TimedTextDocument) {
    lyricsDocument = lyrics;
    lyricsOpen = true;
  }

  async function captureLastSeconds() {
    const endMs = $currentPlaybackTimeMs;
    if (endMs > 0) await saveAudioCapture(Math.max(0, endMs - 5000), endMs);
    else message = 'Play a few seconds before capturing.';
  }

  async function updateCaptureLabel(label: string) {
    if (!lastCapture) return;
    const response = await fetch(`/api/captures/${lastCapture.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message ?? 'Label could not be saved');
    lastCapture = body.capture;
  }

  async function saveAudioCapture(startMs: number, endMs: number) {
    if (!$currentPlayback || captureBusy) return;
    captureBusy = true;
    try {
      const response = await fetch('/api/captures', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mediaKind: 'audio',
          assetId: $currentPlayback!.assetId,
          startTimeMs: Math.round(startMs),
          endTimeMs: Math.round(endMs),
          annotations: []
        })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Capture could not be saved');
      lastCapture = body.capture;
      message = `Capture saved to WORKSPACE: ${formatDuration(startMs)} – ${formatDuration(endMs)}. Share URL ready.`;
    } catch (error) {
      message = error instanceof Error ? error.message : 'Capture could not be saved';
    } finally {
      captureBusy = false;
    }
  }

  async function copyCaptureUrl() {
    if (!lastCapture) return;
    const url = new URL(resolve('/share/[token]', { token: lastCapture.shareToken }), window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      message = 'Closed capture URL copied.';
    } catch {
      message = url;
    }
  }
</script>

<svelte:head>
  <title>Aby — Player</title>
  <meta name="description" content="A touch-first catalog and temporal media instrument." />
</svelte:head>

<main
  class:transport-active={playbarVisible}
  class:signal-active={viewIndex === 1 || viewIndex === 2}
  class:lyrics-active={viewIndex === 0 && lyricsOpen && Boolean(lyricsDocument)}
  class:tracklist-open={tracklistOpen && Boolean(selected) && selectedAlbumItems.length > 0}
  class:drawer-dragging={isDraggingDrawer}
  class:drawer-compact-stage={drawerMode === 'strip' || drawerMode === 'half'}
  data-cover-finish={$coverFinish}
  data-drawer-mode={drawerMode}
  style={`--drawer-h: ${activeDrawerHeightPx}px;`}
  class="instrument-shell"
>
  <section class="instrument-stage" ontouchstart={startViewGesture} ontouchend={endViewGesture} aria-label={`${views[viewIndex]} visualization`}>
    {#if viewIndex === 0 && selected?.coverUrl && $coverFinish !== 'raw'}
      <div class="stage-ambient-glow" aria-hidden="true">
        <img src={selected.coverUrl} alt="" draggable="false" />
      </div>
    {/if}
    {#if message}<div class="instrument-status">{message}</div>{/if}

    {#if selected}
      {#if viewIndex === 0}
        <div class="cover-view">
          <div class="cover-flip" data-flipped={coverFlipped ? 'true' : 'false'}>
            <div class="cover-flip__inner">
              <button class="cover-flip__face cover-flip__front cover-touch" onclick={showCoverMetadata} aria-label={`Show metadata for ${selected.albumTitle ?? selected.workTitle}`}>
                {#if selected.coverUrl}
                  <img src={selected.coverUrl} alt={`Cover for ${selected.albumTitle ?? selected.workTitle}`} draggable="false" />
                {:else}
                  <span class="cover-fallback"><small>{selected.albumArtist ?? selected.creator ?? 'Aby'}</small><strong>{selected.albumTitle ?? selected.workTitle}</strong></span>
                {/if}
                <span class="cover-info" aria-hidden="true">ⓘ</span>
              </button>
              <section class="cover-flip__face cover-flip__back cover-back" aria-label="Album metadata">
                <button class="cover-flip__button flip-back-control" onclick={() => coverFlipped = false} aria-label="Return to cover" title="Return to cover">×</button>
                <button class="cover-edit-control" onclick={() => editAlbumForItem(selected!)} aria-label={`Edit ${selected.albumTitle ?? selected.recordingTitle}`} title={selected.albumId ? 'Edit album' : 'Edit track'}>✎</button>
                {#if bookletPageIndex < 0}
                  {@const meta = selected.asset.canonicalMetadata}
                  {@const discogsMeta = meta.discogs}
                  <dl>
                    <div><dt>Track</dt><dd>{displayTrackTitle(selected.recordingTitle, selected.trackNumber)}</dd></div>
                    <div><dt>Album</dt><dd>{selected.albumTitle ?? '—'}</dd></div>
                    <div><dt>Artist</dt><dd>{selected.albumArtist ?? selected.creator ?? '—'}</dd></div>
                    <div><dt>Work</dt><dd>{selected.workTitle}</dd></div>
                    <div><dt>Release</dt><dd>{selected.releaseDate ?? '—'}{discogsMeta?.country ? ` · ${discogsMeta.country}` : ''}</dd></div>
                    <div><dt>Label</dt><dd>{selected.label ?? '—'}{meta.catalogNumber ? ` (${meta.catalogNumber})` : ''}</dd></div>
                    <div><dt>Format</dt><dd>{formatTechnicalFormat(selected.asset.technicalMetadata)}{discogsMeta?.formats?.length ? ` · ${discogsMeta.formats.map((f) => [f.name, ...(f.descriptions ?? [])].join(', ')).join(' / ')}` : ''}</dd></div>
                    <div><dt>Length</dt><dd>{formatDuration(selected.asset.technicalMetadata.durationMs)}</dd></div>
                    {#if meta.roles?.length}
                      <div class="notes"><dt>Credits</dt><dd>{meta.roles.map((r) => `${r.name} (${r.role})`).join(' · ')}</dd></div>
                    {/if}
                    {#if discogsMeta?.companies?.length}
                      <div class="notes"><dt>Recording</dt><dd>{discogsMeta.companies.map((c) => c.role ? `${c.role}: ${c.name}` : c.name).join(' · ')}</dd></div>
                    {/if}
                    {#if meta.albumTags?.length || meta.tags?.length}
                      <div><dt>Genres</dt><dd>{[...new Set([...(meta.albumTags ?? []), ...(meta.tags ?? [])])].join(' · ')}</dd></div>
                    {/if}
                    <div class="notes"><dt>Notes</dt><dd>{meta.notes ?? meta.albumNotes ?? discogsMeta?.notes ?? '—'}</dd></div>
                    {#if selected.hasLyrics}<div class="back-lyrics"><dt>Plain lyrics</dt><dd>{lyricsDocument?.plainText ?? (lyricsLoading ? 'Loading…' : '—')}</dd></div>{/if}
                  </dl>
                {:else if selectedBookletPages[bookletPageIndex]}
                  {@const bookletPage = selectedBookletPages[bookletPageIndex]}
                  <div class="booklet-page">
                    {#if bookletPage.contentType === 'application/pdf'}
                      <iframe title={`Booklet page ${bookletPage.pageNumber}`} src={`/api/assets/${selected.asset.id}/booklet/${bookletPage.pageNumber}`}></iframe>
                    {:else}
                      <img src={`/api/assets/${selected.asset.id}/booklet/${bookletPage.pageNumber}`} alt={`Booklet page ${bookletPage.pageNumber}`} />
                    {/if}
                  </div>
                {/if}
                <nav class="cover-back-nav">
                  {#if selected.hasLyrics}<button onclick={toggleLyrics}>Lyrics</button>{/if}
                  {#if selectedBookletPages.length}
                    <button onclick={() => bookletPageIndex = -1} class:active={bookletPageIndex < 0}>Metadata</button>
                    <button onclick={() => navigateBooklet(-1)} disabled={bookletPageIndex < 0}>‹</button>
                    <span>{bookletPageIndex < 0 ? `Booklet · ${selectedBookletPages.length}` : `Page ${selectedBookletPages[bookletPageIndex]?.pageNumber}`}</span>
                    <button onclick={() => navigateBooklet(1)} disabled={bookletPageIndex >= selectedBookletPages.length - 1}>›</button>
                  {/if}
                </nav>
              </section>
            </div>
          </div>
          {#if lyricsOpen && lyricsDocument}
            <section class="cover-lyrics" aria-label="Lyrics" aria-live="polite" bind:this={lyricsScrollElement}>
              {#if lyricsDocument.syncLevel === 'none'}
                <div class="plain-lyrics">{lyricsDocument.plainText}</div>
              {:else}
                <div class="timed-lyrics">
                  {#each lyricsDocument.cues as cue, index (cue.id ?? cue.position)}
                    <p class:current={index === activeLyricIndex} data-lyric-index={index}>{cue.text}</p>
                  {/each}
                </div>
              {/if}
            </section>
          {/if}
          <div class="instrument-copy">
            <span class="eyebrow">{selected.releaseDate ?? 'Undated'}{selected.label ? ` · ${selected.label}` : ''}</span>
            <h1>{selected.albumTitle ?? selected.workTitle}</h1>
            <p>{selected.albumArtist ?? selected.creator ?? displayTrackTitle(selected.recordingTitle, selected.trackNumber)}</p>
            <div class="stage-actions">
              {#if selectedAlbumItems.length > 1}
                <button
                  type="button"
                  class="stage-tracklist-btn"
                  class:active={tracklistOpen}
                  onclick={() => (tracklistOpen = !tracklistOpen)}
                  aria-expanded={tracklistOpen}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                    <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
                  </svg>
                  <span>Track {selectedTrackIndex >= 0 ? selectedTrackIndex + 1 : 1} / {selectedAlbumItems.length}</span>
                  <small>{tracklistOpen ? 'Hide tracks' : 'Tracklist'}</small>
                </button>
              {/if}
              <button
                type="button"
                class="stage-tracklist-btn stage-link-btn"
                onclick={copyPermalink}
                title={`Copy permalink (?p=${permalinkByAssetId.get(selected.asset.id) ?? ''})`}
                aria-label="Copy compact permalink"
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                  <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                </svg>
                <small>{permalinkByAssetId.get(selected.asset.id) ?? 'link'}</small>
              </button>
              <button
                type="button"
                class="stage-tracklist-btn stage-finish-btn"
                class:active={$coverFinish !== 'raw'}
                onclick={() => coverFinish.cycle()}
                title={`Cover finish: ${COVER_FINISH_OPTIONS.find((o) => o.id === $coverFinish)?.hint ?? $coverFinish} (click to cycle)`}
                aria-label={`Cover finish: ${$coverFinish}. Click to change preset`}
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                </svg>
                <small>{COVER_FINISH_OPTIONS.find((o) => o.id === $coverFinish)?.label ?? $coverFinish}</small>
              </button>
            </div>
          </div>
        </div>
      {:else if viewIndex === 1}
        <WaveformView asset={selected.asset} />
      {:else if viewIndex === 2}
        <AssetAnalysisView asset={selected.asset} onplay={() => playItem(selected!)} />
      {/if}
    {:else if loading}
      <div class="instrument-empty">Opening the instrument…</div>
    {:else}
      <div class="instrument-empty">Commit an asset in Inspect, then return here to play it.</div>
    {/if}

    <button class="side-navigation visualization previous" onclick={() => selectView(-1)} aria-label="Previous visualization" title="Previous visualization">
      <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M25 16H7m0 0 7-7m-7 7 7 7" /></svg>
    </button>
    <button class="side-navigation visualization next" onclick={() => selectView(1)} aria-label="Next visualization" title="Next visualization">
      <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M7 16h18m0 0-7-7m7 7-7 7" /></svg>
    </button>
    {#if selected}
      <button class="side-navigation album previous" onclick={() => navigateAlbum(-1)} disabled={selectedAlbumIndex <= 0} title="Previous album" aria-label="Previous album">
        <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M9 7v18M24 8l-8 8 8 8" /></svg>
      </button>
      <button class="side-navigation album next" onclick={() => navigateAlbum(1)} disabled={selectedAlbumIndex < 0 || selectedAlbumIndex >= navigationAlbums.length - 1} title="Next album" aria-label="Next album">
        <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M23 7v18M8 8l8 8-8 8" /></svg>
      </button>
      <button class="side-navigation track previous" onclick={() => navigateTrack(-1)} disabled={selectedTrackIndex < 0 || selectedAlbumItems.length < 2} title="Previous track" aria-label="Previous track">
        <svg viewBox="0 0 32 32" aria-hidden="true"><path d="m20 7-9 9 9 9" /></svg>
      </button>
      <button class="side-navigation track next" onclick={() => navigateTrack(1)} disabled={selectedTrackIndex < 0 || selectedAlbumItems.length < 2} title="Next track" aria-label="Next track">
        <svg viewBox="0 0 32 32" aria-hidden="true"><path d="m12 7 9 9-9 9" /></svg>
      </button>
    {/if}
    {#if selected?.hasLyrics}
      <button class:active={lyricsOpen} class="lyrics-toggle" onclick={toggleLyrics} disabled={lyricsLoading} title="Toggle lyrics" aria-label="Toggle lyrics">
        L
      </button>
    {/if}
    {#if $currentPlayback}
      <FloatingCapture capture={lastCapture} busy={captureBusy} oncapture={captureLastSeconds} onlabel={updateCaptureLabel} oncopy={copyCaptureUrl} />
    {/if}
    {#if tracklistOpen && !drawerOpen && selected && selectedAlbumItems.length > 0}
      <aside
        class="album-tracklist-sheet"
        aria-label="Current album tracklist"
        onkeydown={(e) => { if (e.key === 'Escape') tracklistOpen = false; }}
      >
        <button type="button" class="tracklist-close" onclick={() => (tracklistOpen = false)} aria-label="Close tracklist" title="Close tracklist">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
        <div class="tracklist-sheet-body">
          {#each selectedAlbumItems as track (track.asset.id)}
            <button
              type="button"
              class="tracklist-row"
              class:active={selected.asset.id === track.asset.id}
              onclick={() => playItem(track)}
            >
              <span class="trk-title">{displayTrackTitle(track.recordingTitle, track.trackNumber)}</span>
            </button>
          {/each}
        </div>
      </aside>
    {/if}

    <div class="view-switcher" aria-label="Visualization selector">
      {#each views as view, index (view)}
        <button class:active={viewIndex === index} onclick={() => viewIndex = index}>{view}</button>
      {/each}
    </div>
  </section>

  <aside class:open={drawerOpen} class:expanded={drawerExpanded} class="catalog-drawer">
    <div class="sr-only" aria-live="polite">{drawerAnnouncement}</div>
    <div class="catalog-bar unified" class:filter-expanded={drawerOpen && (filterOpen || Boolean(catalogQuery))}>
      <button
        type="button"
        class="drawer-handle-btn"
        class:compact={drawerOpen}
        class:dragging={isDraggingDrawer}
        onclick={handleDrawerClick}
        onpointerdown={handleDrawerPointerDown}
        onpointermove={handleDrawerPointerMove}
        onpointerup={(e) => finishDrawerDrag(e, false)}
        onpointercancel={(e) => finishDrawerDrag(e, true)}
        onlostpointercapture={() => { if (handleDrag.active) finishDrawerDrag(undefined, false); }}
        onkeydown={handleDrawerKeydown}
        aria-expanded={drawerOpen}
        aria-label={`Catalog drawer handle (${drawerMode}). Click to cycle height, drag vertically, or use Up and Down arrow keys.`}
        title="Click to cycle height (minimized · 1 row · half · full) or drag"
      >
        <span class="handle-bars" aria-hidden="true"></span>
        {#if !drawerOpen}
          <strong>Catalog</strong>
          <small class="bar-counts">{navigationAlbums.length} albums · {items.length} items</small>
        {/if}
      </button>

      {#if drawerOpen}
        <div class="catalog-inline-controls">
          <div class="catalog-view-toggle" role="group" aria-label="Catalog view mode">
            <button type="button" class:active={catalogView === 'list'} onclick={() => setCatalogView('list')} title="List view (L)" aria-label="List view">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
              </svg>
            </button>
            <button type="button" class:active={catalogView === 'gallery'} onclick={() => setCatalogView('gallery')} title="Gallery view (G)" aria-label="Gallery view">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" />
              </svg>
            </button>
          </div>

          <span class="header-divider" aria-hidden="true"></span>

          <div class="catalog-modes" role="toolbar" aria-label="Catalog grouping">
            <button type="button" class:active={catalogMode === 'album'} onclick={() => catalogMode = 'album'} title={catalogView === 'gallery' ? 'All albums (0)' : 'Group by album (0)'} aria-label="Group by album">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="2.5" />
              </svg>
            </button>
            <button type="button" class:active={catalogMode === 'work'} onclick={() => catalogMode = 'work'} title={catalogView === 'gallery' ? 'Group by year (1)' : 'Group by work (1)'} aria-label={catalogView === 'gallery' ? 'Group by year' : 'Group by work'}>
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
              </svg>
            </button>
            <button type="button" class:active={catalogMode === 'creator'} onclick={() => catalogMode = 'creator'} title="Group by composer (2)" aria-label="Group by composer">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="8" r="4" /><path d="M4 20a8 8 0 0 1 16 0" />
              </svg>
            </button>
            <button type="button" class:active={catalogMode === 'folder'} onclick={() => catalogMode = 'folder'} title="Group by collection / folder (3)" aria-label="Group by folder">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
              </svg>
            </button>
            <button type="button" class:active={catalogMode === 'tag'} onclick={() => catalogMode = 'tag'} title="Group by tag (4)" aria-label="Group by tag">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18" />
              </svg>
            </button>
          </div>

          <div class="catalog-sort">
            <select bind:value={catalogSortBy} onchange={handleCatalogSortChange} aria-label="Sort catalog">
              <option value="recent">Recent</option>
              <option value="title">Title</option>
              {#if catalogView === 'gallery'}
                <option value="artist">Artist</option>
                <option value="year">Year</option>
                <option value="composer">Composer</option>
                <option value="collection">Collection</option>
                <option value="set">Set</option>
              {/if}
            </select>
            <button type="button" class="sort-dir-btn" onclick={toggleCatalogSortDir} aria-label={catalogSortDesc ? 'Sort descending' : 'Sort ascending'} title={catalogSortDesc ? 'Descending (Shift+R)' : 'Ascending (Shift+R)'}>
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                {#if catalogSortDesc}
                  <path d="M12 5v14m0 0-5-5m5 5 5-5" />
                {:else}
                  <path d="M12 19V5m0 0-5 5m5-5 5 5" />
                {/if}
              </svg>
            </button>
          </div>

          <span class="header-divider" aria-hidden="true"></span>

          <label class="catalog-search-inline" class:has-query={Boolean(catalogQuery)}>
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
            </svg>
            <input
              bind:value={catalogQuery}
              type="search"
              placeholder="FILTER"
              aria-label="Filter catalog"
              onkeydown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  if (catalogQuery) catalogQuery = '';
                  else filterOpen = false;
                }
              }}
            />
            {#if catalogQuery || filterOpen}
              <button
                type="button"
                class="filter-close-btn"
                onclick={() => { catalogQuery = ''; filterOpen = false; }}
                aria-label="Clear filter"
                title="Clear filter"
              >×</button>
            {/if}
          </label>

          <button
            type="button"
            class="filter-toggle-btn mobile-only"
            onclick={() => {
              filterOpen = true;
              requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.catalog-search-inline input')?.focus());
            }}
            aria-label="Open filter (F)"
            title="Filter (F)"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
            </svg>
          </button>

          <span class="header-divider" aria-hidden="true"></span>

          <div class="folder-strip" aria-label="Favorite Aby collections">
            <button type="button" class:active={activeFolder === null} onclick={() => selectFolder(null)}>All</button>
            {#each shortcutFolders as folder (folder)}
              <button type="button" class:active={activeFolder === folder} onclick={() => selectFolder(folder)}>{folderLabel(folder)}</button>
            {/each}
            <button type="button" class="folder-add-btn" class:active={folderTreeOpen} onclick={() => folderTreeOpen = !folderTreeOpen} aria-label="Choose favorite Aby folders" title="Favorite collections">+</button>
          </div>
        </div>
      {/if}

      <div class="catalog-track-navigation" role="group" aria-label="Catalog and track controls">
        {#if drawerOpen}
          <span class="bar-counts-compact" title={`${navigationAlbums.length} albums · ${items.length} items`}>{navigationAlbums.length} · {items.length}</span>
        {/if}
        {#if selected && selectedAlbumItems.length > 1}
          <button
            type="button"
            class="bar-tracklist-btn"
            class:active={tracklistOpen}
            onclick={() => (tracklistOpen = !tracklistOpen)}
            aria-label="Toggle current album tracklist"
            title="Current album tracklist (T)"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
            </svg>
            <span class="bar-trk-count">{selectedTrackIndex >= 0 ? selectedTrackIndex + 1 : 1}/{selectedAlbumItems.length}</span>
          </button>
        {/if}
        <button onclick={() => navigateTrack(-1)} disabled={selectedTrackIndex < 0 || selectedAlbumItems.length < 2} aria-label="Previous track in album" title="Previous track (←)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14M19 5l-10 7 10 7Z" /></svg>
        </button>
        <button onclick={() => navigateTrack(1)} disabled={selectedTrackIndex < 0 || selectedAlbumItems.length < 2} aria-label="Next track in album" title="Next track (→)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 5v14M5 5l10 7-10 7Z" /></svg>
        </button>
      </div>
    </div>
    {#if folderTreeOpen}
      <div class="folder-tree" aria-label="Aby canonical folder tree">
        {#each folderOptions as folder (folder)}
          <div>
            <button class:active={activeFolder === folder} onclick={() => selectFolder(folder)}>{folderLabel(folder)}</button>
            <button class="favorite-toggle" class:active={favoriteFolders.includes(folder)} onclick={() => toggleFavorite(folder)} aria-label={`${favoriteFolders.includes(folder) ? 'Remove' : 'Add'} ${folderLabel(folder)} ${favoriteFolders.includes(folder) ? 'from' : 'to'} favorites`}>★</button>
          </div>
        {/each}
      </div>
    {/if}
    {#snippet trackRow(item: CatalogItem)}
      <article class:selected={selected?.asset.id === item.asset.id} class:actions-open={openActionsId === item.asset.id}>
        {#if openActionsId === item.asset.id}
          <div class="item-actions">
            <button onclick={() => regenerateItem(item)} title="Regenerate metadata" aria-label="Regenerate metadata">↻</button>
            <button onclick={() => editItem(item)} title="Edit track" aria-label="Edit track">✎</button>
          </div>
        {/if}
        <button class="catalog-primary" onclick={() => playFromCatalog(item)} onpointerdown={(event) => startItemGesture(event, item)} onpointerup={(event) => endItemGesture(event, item)} onpointercancel={(event) => cancelItemGesture(event, item)}>
          <span class="catalog-index">{item.trackNumber ? String(item.trackNumber).padStart(2, '0') : '—'}</span>
          {#if item.coverUrl}<img src={`${item.coverUrl}${item.coverUrl.includes('?') ? '&' : '?'}w=64`} alt="" loading="lazy" decoding="async" />{:else}<span class="catalog-cover-fallback">A</span>{/if}
          <span class="catalog-copy"><strong>{displayTrackTitle(item.recordingTitle, item.trackNumber)}</strong><small>{item.albumArtist ?? item.creator ?? item.workTitle}</small></span>
          <span class="catalog-duration">{formatDuration(item.asset.technicalMetadata.durationMs)}</span>
        </button>
        <button class="catalog-edit" onclick={() => editItem(item)} title="Edit track" aria-label={`Edit ${item.recordingTitle}`}>✎</button>
        {#if item.segments.length}<div class="catalog-segments">{#each item.segments as segment (segment.id)}<button onclick={() => playSegment(item, segment)}><span>{segment.label ?? 'Segment'}</span><small>{formatDuration(segment.startTimeMs)}–{formatDuration(segment.endTimeMs)}</small></button>{/each}</div>{/if}
      </article>
    {/snippet}
    <div class="catalog-items" class:gallery-host={catalogView === 'gallery'} class:with-tracklist={catalogView === 'gallery' && tracklistOpen && Boolean(selected) && selectedAlbumItems.length > 0}>
      {#if catalogView === 'gallery'}
        <div class="gallery-main">
          <GalleryView
            items={visibleItems}
            embedded={true}
            externalGroupBy={galleryGroupBy}
            externalSortBy={catalogSortBy}
            externalSortDescending={catalogSortDesc}
            ontilesizechange={(size) => { galleryTileSize = size; }}
            onselect={(item) => {
              selected = item;
              viewIndex = 0;
              void playItem(item);
            }}
          />
        </div>
        {#if tracklistOpen && selected && selectedAlbumItems.length > 0}
          <aside class="gallery-tracklist-sidebar" aria-label="Current album tracklist">
            <button type="button" class="tracklist-close" onclick={() => (tracklistOpen = false)} aria-label="Close tracklist" title="Close tracklist">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
            <div class="tracklist-sheet-body">
              {#each selectedAlbumItems as track (track.asset.id)}
                <button
                  type="button"
                  class="tracklist-row"
                  class:active={selected.asset.id === track.asset.id}
                  onclick={() => void playItem(track)}
                >
                  <span class="trk-title">{displayTrackTitle(track.recordingTitle, track.trackNumber)}</span>
                </button>
              {/each}
            </div>
          </aside>
        {/if}
      {:else if catalogMode === 'album'}
        {#each albumGroups as album (album.id)}
          <details class="album-group ontology-root" class:is-playing={album.items.some((it) => it.asset.id === $currentPlayback?.assetId)}>
            <summary><span>{album.title}</span><span class="album-meta"><small>{album.items.length} tracks</small></span></summary>
            {#if album.albumId}<button class="album-edit-button" onclick={() => editAlbumById(album.albumId!)} aria-label={`Edit album ${album.title}`} title="Edit album">✎</button>{/if}
            {#each album.items as item (item.asset.id)}{@render trackRow(item)}{/each}
          </details>
        {:else}<p class="catalog-empty">No matching items.</p>{/each}
      {:else if catalogMode === 'work'}
        {#each catalogGroups as work (work.id)}
          <section class="work-group"><h3>{work.title}</h3>
            {#each work.direct as item (item.asset.id)}{@render trackRow(item)}{/each}
            {#each work.albums as album (album.id)}
              <details class="album-group" class:is-playing={album.items.some((it) => it.asset.id === $currentPlayback?.assetId)}><summary><span>{album.title}</span><span class="album-meta"><small>version · {album.items.length}</small></span></summary><button class="album-edit-button" onclick={() => editAlbumById(album.id)} aria-label={`Edit version ${album.title}`} title="Edit album version">✎</button>{#each album.items as item (item.asset.id)}{@render trackRow(item)}{/each}</details>
            {/each}
          </section>
        {:else}<p class="catalog-empty">No matching items.</p>{/each}
      {:else if catalogMode === 'creator'}
        {#each creatorGroups as creator (creator.id)}
          <section class="work-group"><h3>{creator.title}</h3>{#each creator.children as work (work.id)}<details class="album-group"><summary><span>{work.title}</span><small>{work.items.length}</small></summary>{#each work.items as item (item.asset.id)}{@render trackRow(item)}{/each}</details>{/each}</section>
        {:else}<p class="catalog-empty">No matching items.</p>{/each}
      {:else if catalogMode === 'folder'}
        {#each folderGroups as folder (folder.id)}
          <section class="work-group"><h3>{folder.title}</h3>{#each folder.children as entity (entity.id)}<details class="album-group"><summary><span>{entity.title}</span><small>{entity.items.length}</small></summary>{#each entity.items as item (item.asset.id)}{@render trackRow(item)}{/each}</details>{/each}</section>
        {:else}<p class="catalog-empty">No matching items.</p>{/each}
      {:else}
        {#each tagGroups as tag (tag.id)}
          <section class="work-group"><h3>#{tag.title}</h3>{#each tag.items as item (item.asset.id)}{@render trackRow(item)}{/each}</section>
        {:else}<p class="catalog-empty">No matching items.</p>{/each}
      {/if}
    </div>
  </aside>
</main>

{#if editingItem}
  {#key editingItem.asset.id}<TrackEditor item={editingItem} onclose={() => editingItem = null} onsaved={replaceItem} onlyrics={acceptLyrics} />{/key}
{/if}
{#if editingAlbumItems?.[0]}
  {#key editingAlbumItems[0].albumId}<AlbumEditor items={editingAlbumItems} {autoOpenRelink} onclose={() => editingAlbumItems = null} onsaved={replaceAlbumItems} />{/key}
{/if}

<style>
  .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
  .work-group>h3{margin:16px 14px 7px;font:600 11px/1.2 ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--signal)}
  .catalog-bar.unified{position:relative;display:flex;align-items:center;gap:6px;height:54px;flex:0 0 54px;padding:0 10px 0 14px;border-bottom:1px solid var(--line);background:#121311}
  .drawer-handle-btn{height:44px;flex:1 1 auto;min-width:0;padding:0 8px 0 2px;display:flex;align-items:center;gap:12px;border:0;background:transparent;color:#fff;text-align:left;cursor:grab;touch-action:none;-webkit-user-select:none;user-select:none}
  .drawer-handle-btn.dragging{cursor:grabbing}
  .drawer-handle-btn.compact{flex:0 0 auto;width:38px;min-width:38px;padding:0;justify-content:center}
  @media (pointer:coarse){.drawer-handle-btn.compact{width:44px;min-width:44px}}
  .handle-bars{width:18px;height:2px;flex:0 0 auto;background:var(--signal);box-shadow:0 -5px 0 #71756d,0 5px 0 #71756d;transition:background .15s ease,box-shadow .15s ease}
  .drawer-handle-btn:hover .handle-bars,.drawer-handle-btn.dragging .handle-bars{box-shadow:0 -5px 0 var(--signal),0 5px 0 var(--signal)}
  .drawer-handle-btn strong{font-size:12px;text-transform:uppercase;letter-spacing:.12em}
  .bar-counts{margin-left:auto;color:var(--muted);font:11px ui-monospace,monospace;white-space:nowrap}
  .bar-counts-compact{color:var(--muted);font:10px ui-monospace,monospace;white-space:nowrap;padding:0 4px}
  .catalog-inline-controls{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px;overflow-x:auto;scrollbar-width:none}.catalog-inline-controls::-webkit-scrollbar{display:none}
  .catalog-view-toggle,.catalog-modes{display:flex;gap:2px;flex:0 0 auto}
  .catalog-view-toggle button,.catalog-modes button,.sort-dir-btn,.filter-toggle-btn{width:30px;height:30px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--muted);display:inline-grid;place-items:center;cursor:pointer;flex:0 0 auto}
  .catalog-view-toggle button:hover,.catalog-modes button:hover,.sort-dir-btn:hover,.filter-toggle-btn:hover{color:#fff;background:rgba(255,255,255,.06)}
  .catalog-view-toggle button.active,.catalog-modes button.active{background:var(--signal);color:#10110f}
  .header-divider{width:1px;height:16px;background:var(--line);flex:0 0 auto}
  .catalog-sort{display:inline-flex;align-items:center;gap:2px;flex:0 0 auto}
  .catalog-sort select{height:28px;padding:0 6px;border:1px solid var(--line);border-radius:4px;background:#171916;color:#f2f3ef;font:10px ui-monospace,monospace;outline:0;cursor:pointer}
  .folder-strip{flex:0 1 auto;min-width:60px;display:flex;align-items:center;gap:2px;overflow-x:auto;scrollbar-width:none}.folder-strip::-webkit-scrollbar{display:none}
  .folder-strip button{flex:0 0 auto;height:28px;padding:0 8px;border:0;border-radius:4px;background:transparent;color:var(--muted);font:10px ui-monospace,monospace;cursor:pointer;white-space:nowrap}
  .folder-strip button:hover{color:#fff;background:rgba(255,255,255,.05)}
  .folder-strip button.active{color:var(--signal);background:rgba(198,255,82,.08)}
  .folder-strip .folder-add-btn{color:#fff;font-size:15px;padding:0 7px}
  .catalog-search-inline{flex:1 1 280px;min-width:180px;max-width:440px;height:30px;display:flex;align-items:center;gap:7px;padding:0 8px;border-bottom:1px solid rgba(255,255,255,.18);color:var(--muted);transition:border-color .15s ease}
  .catalog-search-inline:focus-within,.catalog-search-inline.has-query{border-bottom-color:var(--signal);color:#fff}
  .catalog-search-inline input{width:100%;min-width:0;border:0;background:transparent;color:#fff;outline:0;font:10.5px ui-monospace,monospace;letter-spacing:.08em}
  .filter-toggle-btn.mobile-only{display:none}
  .filter-close-btn{width:20px;height:20px;padding:0;border:0;background:transparent;color:var(--muted);font-size:15px;line-height:1;cursor:pointer}.filter-close-btn:hover{color:#fff}
  @media (max-width:760px){
    .bar-counts-compact{display:none}
    .catalog-search-inline{display:none}
    .filter-toggle-btn.mobile-only{display:inline-grid}
    .catalog-bar.unified.filter-expanded .filter-toggle-btn.mobile-only{display:none}
    .catalog-bar.unified.filter-expanded .catalog-search-inline{position:absolute;inset:8px 12px;z-index:5;display:flex;flex:none;width:auto;max-width:none;min-width:0;background:#141513;border:1px solid var(--signal);border-radius:6px;padding:0 10px}
  }
  .catalog-items.gallery-host{position:relative;overflow:hidden;display:flex;flex-direction:row}
  .gallery-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;overflow:hidden}
  .gallery-tracklist-sidebar{flex:0 0 min(320px,30vw);min-width:220px;display:flex;flex-direction:column;padding:14px 16px 56px 18px;border-left:1px solid var(--line);background:rgba(14,15,13,.76);backdrop-filter:blur(22px) saturate(1.2);-webkit-backdrop-filter:blur(22px) saturate(1.2);overflow:hidden}
  @media (max-width:760px){
    .gallery-tracklist-sidebar{position:absolute;top:0;right:0;bottom:0;z-index:8;width:min(300px,82vw);flex:none;background:rgba(10,11,10,.88);box-shadow:-12px 0 36px rgba(0,0,0,.55)}
  }
  .stage-actions{margin-top:14px;display:inline-flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px}
  .stage-tracklist-btn{height:32px;padding:0 12px;display:inline-flex;align-items:center;gap:7px;border:1px solid rgba(255,255,255,.16);border-radius:999px;background:rgba(255,255,255,.04);color:#f2f3ef;font:10px ui-monospace,monospace;letter-spacing:.05em;cursor:pointer;transition:border-color .15s ease,background .15s ease}
  .stage-link-btn small{text-transform:none !important;letter-spacing:.02em}
  .stage-tracklist-btn:hover,.stage-tracklist-btn.active{border-color:var(--signal);background:rgba(198,255,82,.12);color:var(--signal)}
  .stage-tracklist-btn small{color:var(--muted);text-transform:uppercase;font-size:9px}
  .stage-tracklist-btn.active small{color:var(--signal)}
  .bar-tracklist-btn{width:auto !important;padding:0 10px !important;display:inline-flex !important;align-items:center;gap:6px;color:var(--muted) !important}
  .bar-tracklist-btn.active,.bar-tracklist-btn:hover{color:var(--signal) !important}
  .bar-trk-count{font:10px ui-monospace,monospace;letter-spacing:.04em}
  .album-tracklist-sheet{position:absolute;top:0;right:52px;bottom:0;z-index:13;width:min(360px,calc(32vw - 24px));display:flex;flex-direction:column;padding:18px 16px 56px 28px;border:0;border-radius:0;background:linear-gradient(to left,rgba(10,11,10,.56) 62%,rgba(10,11,10,.18) 92%,transparent);backdrop-filter:blur(22px) saturate(1.2);-webkit-backdrop-filter:blur(22px) saturate(1.2);box-shadow:none;overflow:hidden}
  .tracklist-close{align-self:flex-end;width:30px;height:30px;flex:0 0 auto;display:grid;place-items:center;padding:0;margin-bottom:6px;border:0;border-radius:999px;background:transparent;color:rgba(242,243,239,.62);cursor:pointer;transition:color .15s ease,background .15s ease}
  .tracklist-close:hover{background:rgba(255,255,255,.08);color:#fff}
  .tracklist-sheet-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px 0 32px;overscroll-behavior:contain;scrollbar-width:none;mask-image:linear-gradient(to bottom,transparent 0,#000 5%,#000 90%,transparent 100%);-webkit-mask-image:linear-gradient(to bottom,transparent 0,#000 5%,#000 90%,transparent 100%)}
  .tracklist-sheet-body::-webkit-scrollbar{display:none}
  .tracklist-row{width:100%;display:block;padding:10px 8px 10px 12px;border:0;background:transparent;color:rgba(246,247,242,.86);text-align:left;cursor:pointer;font-size:15px;line-height:1.35;text-shadow:0 1px 10px rgba(0,0,0,.72);transition:color .15s ease}
  .tracklist-row:hover{color:#fff}
  .tracklist-row.active{color:var(--signal);box-shadow:inset 2px 0 var(--signal);font-weight:500}
  .trk-title{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  @media (max-width:760px){.album-tracklist-sheet{right:46px;width:min(300px,calc(100vw - 54px));padding:14px 12px 52px 20px;background:rgba(10,11,10,.62)}.tracklist-row{font-size:14.5px;padding:9px 6px 9px 10px}}
  .ontology-root{border-top:0;border-bottom:1px solid var(--line)}
  .album-group{position:relative;margin:0;border-top:1px solid var(--line)}.album-group.is-playing{outline:1.5px solid var(--signal);outline-offset:-1.5px;box-shadow:inset 0 0 18px rgba(198,255,82,.09)}.album-group.is-playing>summary{color:var(--signal)}.album-group summary{display:flex;justify-content:space-between;align-items:center;min-height:44px;padding:7px 52px 7px 14px;box-sizing:border-box;cursor:pointer;font-size:12px;background:#121411;list-style-position:inside}.album-group summary small{color:var(--muted);font:9px ui-monospace,monospace}.album-group[open] summary{background:#181b16}.album-meta{display:flex;align-items:center;gap:8px}.album-edit-button{position:absolute;z-index:3;top:6px;right:8px;width:36px;height:32px;border:1px solid transparent;background:#151714;color:var(--muted);font-size:16px}.album-edit-button:hover,.album-edit-button:focus-visible{border-color:var(--signal);color:var(--signal)}
  .catalog-items article{position:relative;overflow:hidden;touch-action:pan-y}.catalog-primary{position:relative;z-index:1;padding-right:68px;transition:transform .16s ease;background:var(--surface)}.actions-open .catalog-primary{transform:translateX(92px)}
  .item-actions{position:absolute;inset:0 auto 0 0;width:92px;display:grid;grid-template-columns:1fr 1fr;background:var(--signal)}.item-actions button{border:0;border-right:1px solid #1c2117;background:transparent;color:#10110f;font-size:20px}
  .catalog-edit{position:absolute;z-index:2;top:50%;right:12px;width:38px;height:38px;padding:0;transform:translateY(-50%);border:0;background:transparent;color:var(--muted);font-size:17px}.catalog-edit:hover,.catalog-edit:focus-visible{color:var(--signal)}.actions-open .catalog-edit{pointer-events:none;opacity:0}
</style>
