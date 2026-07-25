<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { onMount } from 'svelte';
  import type { CatalogItem } from '@zztt/aby-domain';
  import GalleryView from '$lib/components/GalleryView.svelte';
  import CollectionsBoard from '$lib/components/CollectionsBoard.svelte';

  let items = $state<CatalogItem[]>([]);
  let loading = $state(true);
  let message = $state('');
  let view = $state<'grid' | 'collections'>(
    typeof localStorage !== 'undefined' && localStorage.getItem('aby.gallery-view') === 'collections' ? 'collections' : 'grid'
  );

  function setView(next: 'grid' | 'collections') {
    view = next;
    localStorage.setItem('aby.gallery-view', next);
  }

  onMount(async () => {
    try {
      const response = await fetch('/api/catalog');
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Gallery could not be loaded');
      items = body.items;
    } catch (error) {
      message = error instanceof Error ? error.message : 'Gallery could not be loaded';
    } finally {
      loading = false;
    }
  });

  function openItem(item: CatalogItem) {
    void goto(resolve('/player'), { state: { assetId: item.asset.id } });
  }

  async function deleteAlbum(targetItem: CatalogItem) {
    const groupKey = targetItem.albumId ?? `work:${targetItem.asset.workId}`;
    const matchingItems = items.filter(item => {
      const key = item.albumId ?? `work:${item.asset.workId}`;
      return key === groupKey;
    });

    items = items.filter(item => {
      const key = item.albumId ?? `work:${item.asset.workId}`;
      return key !== groupKey;
    });

    try {
      await Promise.all(matchingItems.map(item =>
        fetch(`/api/assets/${item.asset.id}`, { method: 'DELETE' }).then(res => {
          if (!res.ok) throw new Error(`Failed to delete asset ${item.asset.id}`);
        })
      ));
    } catch (error) {
      console.error('Delete failed:', error);
      const response = await fetch('/api/catalog');
      const body = await response.json();
      if (response.ok) items = body.items;
      message = error instanceof Error ? error.message : 'Deletion failed';
    }
  }
</script>

<svelte:head>
  <title>Aby — Gallery</title>
  <meta name="description" content="Aby album gallery." />
</svelte:head>

<main class="gallery-page">
  <div class="view-tabs">
    <button class:active={view === 'grid'} onclick={() => setView('grid')}>GRID</button>
    <button class:active={view === 'collections'} onclick={() => setView('collections')}>COLLECTIONS</button>
  </div>
  {#if view === 'collections'}
    <CollectionsBoard />
  {:else if loading}<p class="gallery-state">…</p>
  {:else if message}<p class="gallery-state failure">{message}</p>
  {:else}<GalleryView {items} onselect={openItem} ondelete={deleteAlbum} />{/if}
</main>

<style>
  .gallery-page{position:relative;width:100%;height:calc(100svh - 64px);margin:0;padding:0;overflow:hidden;background:#0b0c0b}.gallery-state{margin:0;padding:24px;color:var(--muted);font:10px ui-monospace,monospace}.failure{color:#ff8e78}
  .view-tabs{position:absolute;z-index:8;top:12px;right:12px;display:flex;gap:2px}
  .view-tabs button{height:32px;padding:0 14px;border:1px solid var(--line);background:#111310cc;color:var(--muted);font:9px ui-monospace,monospace;letter-spacing:.08em}
  .view-tabs button.active{color:#10110f;background:var(--signal);border-color:var(--signal)}
</style>
