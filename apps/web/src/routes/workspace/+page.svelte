<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { goto } from '$app/navigation';
  import { currentPlayback, loadPlayback, playbackIsPlaying } from '$lib/player';

  type WorkspaceRow = Record<string, any> & {
    id: string;
    type: string;
    media: string;
    title: string;
    audioLangs?: string[];
    subtitles?: string[];
    analysis?: string[];
    tags?: string[];
  };

  type FilterKey = 'media' | 'cover' | 'creator' | 'quality' | 'audioLangs' | 'subtitles' | 'analysis' | 'tags';

  const LABELS: Record<string, string> = {
    cover: 'Cover',
    media: 'Media',
    title: 'Title',
    creator: 'Creator',
    year: 'Year',
    quality: 'Quality',
    audioLangs: 'Audio',
    subtitles: 'Subs',
    analysis: 'Analysis',
    durationMs: 'Duration',
    sizeBytes: 'Size',
    tags: 'Tags',
    work: 'Work',
    state: 'State',
    source: 'Source',
  };

  const DEFAULT_COLUMNS = [
    'cover',
    'media',
    'title',
    'creator',
    'year',
    'quality',
    'audioLangs',
    'subtitles',
    'analysis',
    'durationMs',
    'sizeBytes',
    'tags',
  ];

  const FILTER_FIELDS: Array<{ key: FilterKey; label: string }> = [
    { key: 'media', label: 'Media' },
    { key: 'cover', label: 'Cover' },
    { key: 'creator', label: 'Creator' },
    { key: 'quality', label: 'Quality' },
    { key: 'audioLangs', label: 'Audio' },
    { key: 'subtitles', label: 'Subs' },
    { key: 'analysis', label: 'Analysis' },
    { key: 'tags', label: 'Tags' },
  ];

  let rows = $state<WorkspaceRow[]>([]);
  let columns = $state<string[]>([]);
  let visibleColumns = $state<string[]>([...DEFAULT_COLUMNS]);
  let selectedIds = $state<string[]>([]);
  let showColumns = $state(false);
  let groupedMode = $state(false);
  let bulkField = $state<'title' | 'creator' | 'tags'>('tags');
  let bulkValue = $state('');
  let message = $state('');
  let loading = $state(true);
  let sortColumn = $state<string | null>('media');
  let sortDirection = $state<1 | -1>(1);
  let expandedGroups = new SvelteSet<string>();

  // Dynamic searchable dropdown values
  let filters = $state<Record<FilterKey, string>>({
    media: '',
    cover: '',
    creator: '',
    quality: '',
    audioLangs: '',
    subtitles: '',
    analysis: '',
    tags: '',
  });
  let openDropdown = $state<FilterKey | null>(null);

  function rowTokens(row: WorkspaceRow, key: FilterKey): string[] {
    if (key === 'media') return row.media ? [String(row.media)] : [];
    if (key === 'cover') return [row.hasCover ? 'has-cover' : 'missing'];
    if (key === 'creator') return row.creator ? [String(row.creator)] : [];
    if (key === 'quality') {
      const out: string[] = [];
      if (row.qualityTier) out.push(String(row.qualityTier));
      if (row.quality) out.push(String(row.quality));
      return out;
    }
    if (key === 'audioLangs') {
      const list = Array.isArray(row.audioLangs) ? row.audioLangs : [];
      return list.length ? list : ['none'];
    }
    if (key === 'subtitles') {
      const list = Array.isArray(row.subtitles) ? row.subtitles : [];
      return list.length ? list : ['none'];
    }
    if (key === 'analysis') {
      const list = Array.isArray(row.analysis) ? row.analysis : [];
      return list.length ? ['analyzed', ...list] : ['unanalyzed'];
    }
    if (key === 'tags') {
      return Array.isArray(row.tags) ? row.tags.filter(Boolean) : [];
    }
    return [];
  }

  function rowMatchesFilter(row: WorkspaceRow, key: FilterKey, rawQuery: string): boolean {
    const q = rawQuery.trim().toLowerCase();
    if (!q) return true;
    const tokens = rowTokens(row, key);
    if (tokens.some((t) => t.toLowerCase().includes(q))) return true;
    // Also allow typing a title inside Creator/Media if user just starts typing
    if (key === 'creator' && String(row.title ?? '').toLowerCase().includes(q)) return true;
    return false;
  }

  // Faceted option lists for each dropdown (computed from rows matching all OTHER filters)
  function dropdownOptions(key: FilterKey): Array<{ value: string; count: number }> {
    const counts = new Map<string, number>();
    const q = filters[key].trim().toLowerCase();

    for (const row of rows) {
      let ok = true;
      for (const f of FILTER_FIELDS) {
        if (f.key === key) continue;
        if (!rowMatchesFilter(row, f.key, filters[f.key])) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (const tok of new Set(rowTokens(row, key))) {
        if (!tok) continue;
        if (q && !tok.toLowerCase().includes(q)) continue;
        counts.set(tok, (counts.get(tok) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, undefined, { numeric: true }))
      .slice(0, 60);
  }

  const hasActiveFilters = $derived(FILTER_FIELDS.some((f) => filters[f.key].trim().length > 0));

  const filteredRows = $derived.by(() =>
    rows.filter((row) => FILTER_FIELDS.every((f) => rowMatchesFilter(row, f.key, filters[f.key])))
  );

  const sortedRows = $derived.by(() => {
    if (!sortColumn) return filteredRows;
    const col = sortColumn;
    return [...filteredRows].sort((left, right) => {
      const a = left[col];
      const b = right[col];
      let cmp: number;
      if (col === 'audioLangs' || col === 'subtitles' || col === 'analysis' || col === 'tags') {
        const al = Array.isArray(a) ? a.length : 0;
        const bl = Array.isArray(b) ? b.length : 0;
        if (al !== bl && (al === 0 || bl === 0)) cmp = bl - al;
        else cmp = display(left, col).localeCompare(display(right, col), undefined, { numeric: true });
      } else if (typeof a === 'number' && typeof b === 'number') {
        cmp = a - b;
      } else {
        cmp = display(left, col).localeCompare(display(right, col), undefined, { numeric: true });
      }
      return cmp * sortDirection;
    });
  });

  const groups = $derived.by(() => {
    const map = new SvelteMap<string, { key: string; label: string; rows: WorkspaceRow[] }>();
    for (const row of sortedRows) {
      const key = row.albumGroupKey ?? row.id;
      const entry = map.get(key);
      if (entry) entry.rows.push(row);
      else map.set(key, { key, label: row.albumGroupLabel ?? row.title, rows: [row] });
    }
    return [...map.values()].sort((left, right) => left.label.localeCompare(right.label, undefined, { numeric: true }));
  });

  const allVisibleSelected = $derived(
    filteredRows.length > 0 && filteredRows.every((row) => selectedIds.includes(row.id))
  );

  function clearAllFilters() {
    filters = { media: '', creator: '', quality: '', audioLangs: '', subtitles: '', analysis: '', tags: '' };
    openDropdown = null;
  }

  function toggleSort(column: string) {
    if (sortColumn === column) {
      if (sortDirection === 1) sortDirection = -1;
      else { sortColumn = null; sortDirection = 1; }
    } else {
      sortColumn = column;
      sortDirection = 1;
    }
  }

  function toggleGroup(key: string) {
    if (expandedGroups.has(key)) expandedGroups.delete(key);
    else expandedGroups.add(key);
  }

  function toggleGroupSelection(group: { key: string; rows: WorkspaceRow[] }) {
    const groupIds = group.rows.map((row) => row.id);
    const allSelected = groupIds.every((id) => selectedIds.includes(id));
    selectedIds = allSelected
      ? selectedIds.filter((id) => !groupIds.includes(id))
      : [...new Set([...selectedIds, ...groupIds])];
  }

  function formatBytes(value: number) {
    if (!value) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let amount = value;
    let unit = 0;
    while (amount >= 1000 && unit < units.length - 1) { amount /= 1000; unit += 1; }
    return `${amount.toFixed(unit ? 1 : 0)} ${units[unit]}`;
  }

  function formatDuration(value: number) {
    if (!value) return '—';
    const total = Math.round(value / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`;
  }

  function display(row: WorkspaceRow, column: string): string {
    if (column === 'cover') return row.hasCover ? 'Has cover' : 'Missing cover';
    const value = row[column];
    if (column === 'sizeBytes') return formatBytes(Number(value));
    if (column === 'durationMs') return formatDuration(Number(value));
    if (column === 'audioLangs' || column === 'subtitles' || column === 'analysis' || column === 'tags') {
      return Array.isArray(value) && value.length ? value.join(' · ') : '—';
    }
    return value === null || value === undefined || value === '' ? '—' : String(value);
  }

  async function loadWorkspace() {
    loading = true;
    try {
      const response = await fetch('/api/workspace');
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Workspace could not be loaded');
      rows = body.rows ?? [];
      columns = body.columns ?? [...DEFAULT_COLUMNS];
      if (!visibleColumns.length) visibleColumns = [...DEFAULT_COLUMNS];
    } catch (error) {
      message = error instanceof Error ? error.message : 'Workspace could not be loaded';
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void loadWorkspace();
    const closeOnOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('.combo')) openDropdown = null;
    };
    window.addEventListener('click', closeOnOutside);
    return () => window.removeEventListener('click', closeOnOutside);
  });

  function toggleColumn(column: string) {
    visibleColumns = visibleColumns.includes(column)
      ? visibleColumns.filter((value) => value !== column)
      : [...visibleColumns, column];
  }

  function toggleRow(id: string) {
    selectedIds = selectedIds.includes(id)
      ? selectedIds.filter((value) => value !== id)
      : [...selectedIds, id];
  }

  function toggleAll() {
    if (allVisibleSelected) {
      selectedIds = selectedIds.filter((id) => !filteredRows.some((row) => row.id === id));
    } else {
      selectedIds = [...new Set([...selectedIds, ...filteredRows.map((row) => row.id)])];
    }
  }

  function isPlayableAudio(row: WorkspaceRow): boolean {
    return row.type === 'track' && row.media === 'audio';
  }

  async function playWorkspaceRow(row: WorkspaceRow) {
    if (isPlayableAudio(row)) {
      const audio = document.querySelector<HTMLAudioElement>('.persistent-player-audio');
      if ($currentPlayback?.assetId === row.id && audio) {
        window.dispatchEvent(new Event('aby:toggle-playback'));
        return;
      }
      try {
        const albumId = typeof row.albumGroupKey === 'string' && !row.albumGroupKey.startsWith('work:')
          ? row.albumGroupKey
          : undefined;
        await loadPlayback(row.id, row.title, row.creator || row.work || 'Aby', albumId ? { albumId } : undefined);
        message = '';
      } catch (error) {
        message = error instanceof Error ? error.message : 'Playback failed';
      }
    } else if (row.destination?.startsWith('/')) {
      void goto(row.destination);
    }
  }

  async function applyBulk() {
    if (!selectedIds.length || !bulkValue.trim()) {
      message = 'Select rows and add a value.';
      return;
    }
    const response = await fetch('/api/workspace', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: selectedIds, field: bulkField, value: bulkValue }),
    });
    const body = await response.json();
    if (!response.ok) {
      message = body.error?.message ?? 'Bulk edit failed';
      return;
    }
    message = `${body.updated} updated${body.skipped ? ` · ${body.skipped} skipped` : ''}`;
    bulkValue = '';
    await loadWorkspace();
  }
</script>

<svelte:head>
  <title>Workspace · Aby</title>
</svelte:head>

<main class="ws">
  <section class="ws-bar">
    <div class="combos">
      {#each FILTER_FIELDS as field (field.key)}
        {@const opts = openDropdown === field.key ? dropdownOptions(field.key) : []}
        <div class="combo" class:filled={Boolean(filters[field.key].trim())}>
          <input
            type="text"
            bind:value={filters[field.key]}
            placeholder={field.label}
            aria-label={field.label}
            onfocus={() => (openDropdown = field.key)}
            oninput={() => (openDropdown = field.key)}
            onkeydown={(e) => {
              if (e.key === 'Escape') openDropdown = null;
              if (e.key === 'Enter' && opts.length > 0) {
                filters[field.key] = opts[0].value;
                openDropdown = null;
              }
            }}
          />
          {#if filters[field.key]}
            <button
              type="button"
              class="combo-clear"
              onclick={() => { filters[field.key] = ''; openDropdown = null; }}
              aria-label={`Clear ${field.label}`}
            >×</button>
          {:else}
            <button
              type="button"
              class="combo-caret"
              onclick={() => (openDropdown = openDropdown === field.key ? null : field.key)}
              aria-label={`Open ${field.label} options`}
            >▾</button>
          {/if}

          {#if openDropdown === field.key}
            <div class="combo-menu">
              {#if opts.length === 0}
                <div class="combo-empty">No matches</div>
              {:else}
                {#each opts as opt (opt.value)}
                  <button
                    type="button"
                    class="combo-opt"
                    class:active={filters[field.key].toLowerCase() === opt.value.toLowerCase()}
                    onclick={() => { filters[field.key] = opt.value; openDropdown = null; }}
                  >
                    <span class="truncate">{opt.value}</span>
                    <small>{opt.count}</small>
                  </button>
                {/each}
              {/if}
            </div>
          {/if}
        </div>
      {/each}

      {#if hasActiveFilters}
        <button type="button" class="pill-btn" onclick={clearAllFilters}>Reset</button>
      {/if}
    </div>

    <div class="ws-right">
      <span class="ws-count">{filteredRows.length}<small>/{rows.length}</small></span>
      <button
        type="button"
        class="pill-btn"
        class:active={groupedMode}
        onclick={() => (groupedMode = !groupedMode)}
        title="Toggle flat / album-grouped view"
      >
        {groupedMode ? 'Grouped' : 'Flat'}
      </button>
      <div class="cols-wrap">
        <button
          type="button"
          class="pill-btn"
          class:active={showColumns}
          onclick={() => (showColumns = !showColumns)}
        >
          Cols
        </button>
        {#if showColumns}
          <div class="cols-pop">
            {#each columns as column (column)}
              <label>
                <input
                  type="checkbox"
                  checked={visibleColumns.includes(column)}
                  onchange={() => toggleColumn(column)}
                />
                <span>{LABELS[column] ?? column}</span>
              </label>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  </section>

  {#if selectedIds.length > 0}
    <section class="bulk-bar">
      <span>{selectedIds.length} selected</span>
      <select bind:value={bulkField} aria-label="Bulk edit field">
        <option value="tags">Tags</option>
        <option value="creator">Creator</option>
        <option value="title">Title</option>
      </select>
      <input
        bind:value={bulkValue}
        placeholder={bulkField === 'tags' ? 'comma, separated, tags' : 'New value'}
      />
      <button type="button" class="accent" onclick={applyBulk}>Apply</button>
      <button type="button" onclick={() => (selectedIds = [])}>Clear</button>
    </section>
  {/if}

  {#if message}
    <p class="ws-msg">{message}</p>
  {/if}

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th class="sel">
            <input type="checkbox" checked={allVisibleSelected} onchange={toggleAll} aria-label="Select all visible" />
          </th>
          {#each visibleColumns as column (column)}
            <th class="sortable" class:sorted={sortColumn === column} onclick={() => toggleSort(column)}>
              {LABELS[column] ?? column}
              {#if sortColumn === column}
                <span class="arrow">{sortDirection === 1 ? '▲' : '▼'}</span>
              {/if}
            </th>
          {/each}
          <th class="act"></th>
        </tr>
      </thead>
      <tbody>
        {#if loading}
          <tr><td colspan={visibleColumns.length + 2} class="empty-row">Loading…</td></tr>
        {:else if sortedRows.length === 0}
          <tr><td colspan={visibleColumns.length + 2} class="empty-row">No matching items.</td></tr>
        {:else if !groupedMode}
          {#each sortedRows as row (row.id)}
            <tr class:selected={selectedIds.includes(row.id)}>
              <td class="sel">
                <input type="checkbox" checked={selectedIds.includes(row.id)} onchange={() => toggleRow(row.id)} aria-label={`Select ${row.title}`} />
              </td>
              {#each visibleColumns as column (column)}
                <td class:cover-col={column === 'cover'} class:title-col={column === 'title'} class:mono={['year', 'quality', 'durationMs', 'sizeBytes', 'source'].includes(column)} title={display(row, column)}>
                  {#if column === 'cover'}
                    {#if row.coverUrl}
                      <img class="ws-thumb" src={`${row.coverUrl}${row.coverUrl.includes('?') ? '&' : '?'}w=64`} alt="" loading="lazy" decoding="async" />
                    {:else}
                      <span class="ws-thumb-missing" title="Missing cover">·</span>
                    {/if}
                  {:else if column === 'title' && isPlayableAudio(row)}
                    <button
                      type="button"
                      class="ws-play-title"
                      class:is-playing={$currentPlayback?.assetId === row.id}
                      onclick={() => playWorkspaceRow(row)}
                      title={`Play ${row.title}`}
                    >
                      <span class="play-glyph" aria-hidden="true">{$currentPlayback?.assetId === row.id && $playbackIsPlaying ? '❚❚' : '▶'}</span>
                      <span>{display(row, column)}</span>
                    </button>
                  {:else if column === 'media'}
                    <span class={`badge media-${row.media}`}>{row.media}</span>
                  {:else if column === 'quality' && row.quality}
                    <span class={`badge qual-${row.qualityTier || 'lossy'}`}>{row.quality}</span>
                  {:else if column === 'audioLangs' && Array.isArray(row.audioLangs) && row.audioLangs.length}
                    <span class="chips">{#each row.audioLangs as l}<span>{l}</span>{/each}</span>
                  {:else if column === 'subtitles' && Array.isArray(row.subtitles) && row.subtitles.length}
                    <span class="chips subs">{#each row.subtitles as s}<span>{s}</span>{/each}</span>
                  {:else if column === 'analysis' && Array.isArray(row.analysis) && row.analysis.length}
                    <span class="chips an">{#each row.analysis as t}<span>{t}</span>{/each}</span>
                  {:else}
                    {display(row, column)}
                  {/if}
                </td>
              {/each}
              <td class="act">
                {#if row.destination?.startsWith('/')}
                  <a href={row.destination}>↗</a>
                {/if}
              </td>
            </tr>
          {/each}
        {:else}
          {#each groups as group (group.key)}
            {@const groupCover = group.rows.find((r) => r.coverUrl)?.coverUrl ?? ''}
            <tr class="group-row" onclick={() => toggleGroup(group.key)}>
              <td class="sel">
                <input
                  type="checkbox"
                  checked={group.rows.every((row) => selectedIds.includes(row.id))}
                  onclick={(e) => e.stopPropagation()}
                  onchange={() => toggleGroupSelection(group)}
                  aria-label={`Select ${group.label}`}
                />
              </td>
              <td colspan={visibleColumns.length + 1} class="group-label">
                <span class="gtog">{expandedGroups.has(group.key) ? '▾' : '▸'}</span>
                {#if groupCover}
                  <img class="ws-thumb group-thumb" src={`${groupCover}${groupCover.includes('?') ? '&' : '?'}w=64`} alt="" loading="lazy" decoding="async" />
                {:else}
                  <span class="ws-thumb-missing group-thumb" title="Missing cover">·</span>
                {/if}
                <strong>{group.label}</strong>
                <small>{group.rows.length}</small>
              </td>
            </tr>
            {#if expandedGroups.has(group.key)}
              {#each group.rows as row (row.id)}
                <tr class:selected={selectedIds.includes(row.id)}>
                  <td class="sel">
                    <input type="checkbox" checked={selectedIds.includes(row.id)} onchange={() => toggleRow(row.id)} aria-label={`Select ${row.title}`} />
                  </td>
                  {#each visibleColumns as column (column)}
                    <td class:cover-col={column === 'cover'} class:title-col={column === 'title'} class:mono={['year', 'quality', 'durationMs', 'sizeBytes', 'source'].includes(column)} title={display(row, column)}>
                      {#if column === 'cover'}
                        {#if row.coverUrl}
                          <img class="ws-thumb" src={`${row.coverUrl}${row.coverUrl.includes('?') ? '&' : '?'}w=64`} alt="" loading="lazy" decoding="async" />
                        {:else}
                          <span class="ws-thumb-missing" title="Missing cover">·</span>
                        {/if}
                      {:else if column === 'title' && isPlayableAudio(row)}
                        <button
                          type="button"
                          class="ws-play-title"
                          class:is-playing={$currentPlayback?.assetId === row.id}
                          onclick={() => playWorkspaceRow(row)}
                          title={`Play ${row.title}`}
                        >
                          <span class="play-glyph" aria-hidden="true">{$currentPlayback?.assetId === row.id && $playbackIsPlaying ? '❚❚' : '▶'}</span>
                          <span>{display(row, column)}</span>
                        </button>
                      {:else if column === 'media'}
                        <span class={`badge media-${row.media}`}>{row.media}</span>
                      {:else if column === 'quality' && row.quality}
                        <span class={`badge qual-${row.qualityTier || 'lossy'}`}>{row.quality}</span>
                      {:else if column === 'audioLangs' && Array.isArray(row.audioLangs) && row.audioLangs.length}
                        <span class="chips">{#each row.audioLangs as l}<span>{l}</span>{/each}</span>
                      {:else if column === 'subtitles' && Array.isArray(row.subtitles) && row.subtitles.length}
                        <span class="chips subs">{#each row.subtitles as s}<span>{s}</span>{/each}</span>
                      {:else if column === 'analysis' && Array.isArray(row.analysis) && row.analysis.length}
                        <span class="chips an">{#each row.analysis as t}<span>{t}</span>{/each}</span>
                      {:else}
                        {display(row, column)}
                      {/if}
                    </td>
                  {/each}
                  <td class="act">
                    {#if row.destination?.startsWith('/')}
                      <a href={row.destination}>↗</a>
                    {/if}
                  </td>
                </tr>
              {/each}
            {/if}
          {/each}
        {/if}
      </tbody>
    </table>
  </div>
</main>

<style>
  .ws {
    width: 100%;
    min-height: calc(100svh - 60px);
    padding: 16px 24px 72px;
    background: #0b0c0b;
    color: #e4e6e0;
    font-size: 13.5px;
  }

  .ws-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding-bottom: 14px;
    flex-wrap: wrap;
  }

  .combos {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    flex: 1;
    min-width: 0;
  }

  .combo {
    position: relative;
    display: flex;
    align-items: center;
    width: 146px;
    height: 36px;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.045);
    transition: background 0.12s ease;
  }

  .combo:focus-within,
  .combo.filled {
    background: rgba(255, 255, 255, 0.09);
  }

  .combo input {
    width: 100%;
    height: 100%;
    padding: 0 26px 0 11px;
    border: 0;
    background: transparent;
    color: #f2f3ef;
    font-size: 13px;
    outline: none;
  }

  .combo input::placeholder {
    color: #848880;
  }

  .combo-caret,
  .combo-clear {
    position: absolute;
    right: 4px;
    width: 22px;
    height: 22px;
    border: 0;
    background: transparent;
    color: #8a8e86;
    font-size: 13px;
    cursor: pointer;
    display: grid;
    place-items: center;
  }

  .combo-clear:hover,
  .combo-caret:hover {
    color: #fff;
  }

  .combo-menu {
    position: absolute;
    top: calc(100% + 5px);
    left: 0;
    min-width: 196px;
    max-width: 260px;
    max-height: 280px;
    overflow-y: auto;
    padding: 5px;
    border-radius: 8px;
    background: #141614;
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.08);
    z-index: 40;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .combo-opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 10px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: #e4e6e0;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }

  .combo-opt:hover,
  .combo-opt.active {
    background: rgba(255, 255, 255, 0.1);
  }

  .combo-opt small {
    font: 11px ui-monospace, monospace;
    color: #878b83;
    flex-shrink: 0;
  }

  .combo-empty {
    padding: 8px 10px;
    font-size: 12px;
    color: #7c8079;
  }

  .ws-right {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .ws-count {
    font: 12px ui-monospace, monospace;
    color: #d0d3cc;
    margin-right: 4px;
  }
  .ws-count small {
    color: #757971;
  }

  .pill-btn {
    height: 34px;
    padding: 0 12px;
    border: 0;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.05);
    color: #c7cac2;
    font: 12px ui-monospace, monospace;
    cursor: pointer;
  }

  .pill-btn:hover,
  .pill-btn.active {
    background: rgba(255, 255, 255, 0.13);
    color: #fff;
  }

  .cols-wrap {
    position: relative;
  }

  .cols-pop {
    position: absolute;
    top: calc(100% + 5px);
    right: 0;
    width: 170px;
    padding: 8px 10px;
    border-radius: 8px;
    background: #141614;
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.08);
    display: flex;
    flex-direction: column;
    gap: 6px;
    z-index: 40;
  }

  .cols-pop label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    color: #d5d8d0;
    cursor: pointer;
  }

  .bulk-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    margin-bottom: 12px;
    border-radius: 8px;
    background: rgba(198, 255, 82, 0.07);
    font-size: 13px;
  }

  .bulk-bar select,
  .bulk-bar input {
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 6px;
    background: rgba(0, 0, 0, 0.45);
    color: #f2f3ef;
    font-size: 13px;
  }

  .bulk-bar button {
    height: 32px;
    padding: 0 12px;
    border: 0;
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.08);
    color: #e4e6e0;
    font: 12px ui-monospace, monospace;
    cursor: pointer;
  }

  .bulk-bar button.accent {
    background: var(--signal, #c6ff52);
    color: #0a0b0a;
    font-weight: 600;
  }

  .ws-msg {
    margin: 0 0 12px;
    font: 12px ui-monospace, monospace;
    color: var(--signal, #c6ff52);
  }

  .table-wrap {
    width: 100%;
    overflow: auto;
    max-height: calc(100svh - 140px);
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13.5px;
  }

  th {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 10px 12px;
    background: #0b0c0b;
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    color: #8b8f87;
    text-align: left;
    font: 500 11px ui-monospace, monospace;
    text-transform: uppercase;
    letter-spacing: 0.07em;
    white-space: nowrap;
  }

  th.sortable {
    cursor: pointer;
    user-select: none;
  }

  th.sortable:hover,
  th.sorted {
    color: #f2f3ef;
  }

  .arrow {
    margin-left: 5px;
    color: var(--signal, #c6ff52);
  }

  td {
    max-width: 340px;
    padding: 11px 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #d6d9d2;
  }

  tbody tr:hover td {
    background: rgba(255, 255, 255, 0.03);
  }

  tr.selected td {
    background: rgba(198, 255, 82, 0.06);
  }

  td.title-col {
    color: #f5f6f2;
    font-weight: 500;
  }

  td.mono {
    font: 12px ui-monospace, monospace;
    color: #a6aaa1;
  }

  .sel {
    width: 32px;
    text-align: center;
    padding-left: 6px;
    padding-right: 6px;
  }

  .act {
    width: 36px;
    text-align: right;
  }

  .act a {
    color: #9aa095;
    text-decoration: none;
    font-size: 14px;
  }

  .act a:hover {
    color: var(--signal, #c6ff52);
  }

  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font: 11px ui-monospace, monospace;
    text-transform: lowercase;
    background: rgba(255, 255, 255, 0.07);
    color: #cfd2cb;
  }

  .badge.media-movie {
    background: rgba(255, 214, 102, 0.14);
    color: #ffd666;
  }

  .badge.media-audio {
    background: rgba(126, 232, 250, 0.12);
    color: #8ee8f8;
  }

  .badge.media-capture {
    background: rgba(198, 255, 82, 0.12);
    color: #c6ff52;
  }

  .badge.qual-lossless {
    text-transform: uppercase;
    background: rgba(198, 255, 82, 0.14);
    border: 1px solid rgba(198, 255, 82, 0.35);
    color: #c6ff52;
    font-size: 10px;
  }

  .badge.qual-lossy {
    text-transform: uppercase;
    background: rgba(255, 255, 255, 0.06);
    color: #a9ada4;
    font-size: 10px;
  }

  .badge.qual-video {
    text-transform: uppercase;
    background: rgba(255, 214, 102, 0.1);
    color: #e6c66d;
    font-size: 10px;
  }

  .chips {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .chips span {
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.06);
    font: 11px ui-monospace, monospace;
    color: #d4d7d0;
  }

  .chips.subs span {
    background: rgba(255, 214, 102, 0.1);
    color: #f3d277;
  }

  .chips.an span {
    background: rgba(198, 255, 82, 0.12);
    color: #c6ff52;
  }

  .group-row {
    cursor: pointer;
  }

  .group-row td {
    background: rgba(255, 255, 255, 0.025);
  }

  .gtog {
    display: inline-block;
    width: 16px;
    color: var(--signal, #c6ff52);
  }

  .group-label strong {
    color: #f2f3ef;
    font-weight: 500;
    margin-right: 8px;
  }

  .group-label small {
    font: 11px ui-monospace, monospace;
    color: #82867e;
  }

  .empty-row {
    padding: 36px 12px;
    text-align: center;
    color: #80847c;
  }

  .truncate {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ws-play-title {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
  }

  .ws-play-title span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ws-play-title .play-glyph {
    flex: 0 0 auto;
    font-size: 9px;
    color: var(--signal, #c6ff52);
    opacity: 0.28;
    transition: opacity 0.14s ease;
  }

  .ws-play-title:hover,
  .ws-play-title.is-playing {
    color: var(--signal, #c6ff52);
  }

  .ws-play-title:hover .play-glyph,
  .ws-play-title.is-playing .play-glyph {
    opacity: 1;
  }

  .cover-col {
    width: 34px;
    padding: 4px 6px !important;
  }

  .ws-thumb,
  .ws-thumb-missing {
    width: 24px;
    height: 24px;
    border-radius: 3px;
    display: grid;
    place-items: center;
  }

  .ws-thumb {
    object-fit: cover;
    background: #171916;
    border: 1px solid rgba(255, 255, 255, 0.12);
  }

  .ws-thumb-missing {
    border: 1px dashed rgba(255, 142, 120, 0.42);
    background: rgba(255, 142, 120, 0.06);
    color: #ff8e78;
    font: 12px/1 ui-monospace, monospace;
  }

  .group-thumb {
    display: inline-grid;
    vertical-align: middle;
    margin-right: 8px;
  }

  @media (max-width: 720px) {
    .ws {
      padding: 12px 12px 60px;
    }
    .combo {
      width: calc(50% - 4px);
    }
    .table-wrap {
      max-height: none;
    }
  }
</style>
