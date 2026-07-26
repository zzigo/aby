<script lang="ts">
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import { SvelteURLSearchParams } from 'svelte/reactivity';
  import type { AvCatalogItem, AvCredit, AvMetadataCandidate, AvTreeStrategy, StorageOperation } from '@zztt/aby-domain';

  type SharedPageData = { user: { id: string; name?: string | null; email?: string | null } | null };
  type Source = { objectKey: string; mediaKind: 'mov'; workTitle: string; creatorDisplay: string };
  type Inspection = {
    id: string; sourceObjectKey: string; originalFilename: string; playbackUrl: string; probeState: 'ok' | 'partial'; inspectedAt: string;
    technicalMetadata: { sizeBytes: number; contentType?: string; durationMs?: number; videoCodec?: string; audioCodec?: string; width?: number; height?: number };
    sidecarSubtitles: Array<{sourceObjectKey:string;language?:string;title?:string;forced?:boolean;hearingImpaired?:boolean;sizeBytes:number}>;
    embeddedMetadata: { title: string; originalTitle?: string; year?: number; director?: string; country?: string; languages: string[]; summary?: string; tags: Record<string,string> };
  };
  type Service = 'tmdb' | 'wikidata' | 'internet-archive';
  const services: Array<{ id: Service; label: string }> = [
    { id: 'tmdb', label: 'TMDB' }, { id: 'wikidata', label: 'WIKIDATA' }, { id: 'internet-archive', label: 'INTERNET ARCHIVE' }
  ];
  const creditRoles = ['Director','Composer','Screenplay','Cinematography','Editing','Producer','Production Design','Art Direction','Costume Design','Sound','Animation','Visual Effects','Cast','Narrator','Other'];
  let { data }: { data: SharedPageData } = $props();
  const canInspect = $derived(Boolean(data.user) || import.meta.env.DEV);
  let activeStep = $state(1);
  let surfViewMode = $state<'files' | 'folders'>('folders');
  let transcodeVideo = $state(false);
  let downmixAudio = $state(false);
  let selectedSidecars = $state<string[]>([]);
  let sources = $state<any[]>([]);
  let sourceTotal = $state(0);
  let sourceQuery = $state('');
  let sourcesOpen = $state(false);
  let inspection = $state<Inspection | null>(null);
  let operations = $state<StorageOperation[]>([]);
  let operationDestinations = $state<Record<string, string>>({});
  let committed = $state<AvCatalogItem | null>(null);
  let candidates = $state<Record<Service, AvMetadataCandidate[]>>({ tmdb: [], wikidata: [], 'internet-archive': [] });
  let serviceState = $state<Record<Service, string>>({ tmdb: 'READY', wikidata: 'READY', 'internet-archive': 'READY' });
  let title = $state(''); let originalTitle = $state(''); let year = $state<number | undefined>();
  let kind = $state<'film'|'episode'|'video'|'personal'|'archive'>('film');
  let director = $state(''); let entity = $state(''); let saga = $state(''); let country = $state('');
  let composer = $state(''); let countriesText = $state(''); let languagesText = $state(''); let tagsText = $state('');
  let summary = $state(''); let editionNotes = $state(''); let posterUrl = $state(''); let credits = $state<AvCredit[]>([]);
  let referenceUrl = $state('');
  let imdbId = $state(''); let tmdbId = $state(''); let wikidataId = $state(''); let internetArchiveId = $state('');
  let authorityQuery = $state<Record<Service,string>>({ tmdb:'', wikidata:'', 'internet-archive':'' });
  let subtitleProviders = $state<Array<{id:string;label:string;state:string;detail:string}>>([]);
  let subtitleLanguagesText = $state('en, es'); let includeHearingImpaired = $state(true);
  let metadataSources = $state<Array<{ authority: string; externalId: string; canonicalUrl: string; fetchedAt: string }>>([]);
  let treeStrategy = $state<AvTreeStrategy>('author'); let treeValue = $state('');
  let busy = $state(false); let status = $state('Choose an audiovisual source. No bytes move during inspection or commit.');
  let searchTimer: ReturnType<typeof setTimeout> | undefined; let operationTimer: ReturnType<typeof setInterval> | undefined;

  function clientSlug(val: string): string {
    return val.normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  const proposedPath = $derived.by(() => {
    if (!inspection) return '';
    const extension = inspection.sourceObjectKey.slice(inspection.sourceObjectKey.lastIndexOf('.')).toLowerCase();
    const finalExt = transcodeVideo ? '.mp4' : extension;
    const cleanTitle = title.normalize('NFC').replace(/\p{Cc}/gu, '').replaceAll('/', '／').trim();
    const filename = year ? `${year}-${cleanTitle}${finalExt}` : `${cleanTitle}${finalExt}`;
    const decade = year ? `${Math.floor(year / 10) * 10}s` : 'undated';
    
    if (treeStrategy === 'author') {
      const parts = (director || '').trim().split(/\s+/).filter(Boolean);
      const surname = parts.at(-1) ? clientSlug(parts.at(-1)!) : 'unknown';
      return `aby/mov/${decade}/${surname}/${filename}`;
    } else if (treeStrategy === 'decade') {
      return `aby/mov/${decade}/${filename}`;
    } else {
      const val = clientSlug(treeValue || 'general');
      return `aby/mov/${val}/${filename}`;
    }
  });

  onMount(() => {
    if (canInspect) { void loadOperations(); void loadSubtitleProviders(); void loadSubtitleSettings(); }
    operationTimer = setInterval(() => { if (operations.some((operation) => operation.state === 'running')) void loadOperations(); }, 2_000);
    return () => clearInterval(operationTimer);
  });

  function formatBytes(value: number) { const units=['B','KB','MB','GB','TB']; let amount=value; let unit=0; while(amount>=1000&&unit<units.length-1){amount/=1000;unit+=1;} return `${amount.toLocaleString(undefined,{maximumFractionDigits:unit?1:0})} ${units[unit]}`; }
  function formatDuration(ms?: number) { if (!ms) return '—'; const seconds=Math.floor(ms/1000); return `${Math.floor(seconds/3600)}:${String(Math.floor(seconds%3600/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`; }
  function splitValues(value:string) { return [...new Set(value.split(',').map((entry)=>entry.trim()).filter(Boolean))]; }
  function operationProgress(operation: StorageOperation) { return operation.sizeBytes ? Math.min(100, operation.transferredBytes / operation.sizeBytes * 100) : 0; }

  async function jsonRequest(path: string, init?: Parameters<typeof fetch>[1]) {
    const response = await fetch(path, init); const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message ?? 'Request failed'); return body;
  }

  async function loadSources(query = sourceQuery) {
    const params = new SvelteURLSearchParams({ mode: 'surf', media: 'mov', limit: '150' });
    if (query.trim()) params.set('q', query.trim());
    if (surfViewMode === 'folders') params.set('view', 'folders');
    const body = await jsonRequest(`/api/ingest/sources?${params}`);
    sources = body.sources ?? []; sourceTotal = body.total ?? 0;
  }

  async function loadSubtitleSettings() { try { const body=await jsonRequest('/api/av/subtitle-settings'); subtitleLanguagesText=(body.settings?.languages??['en','es']).join(', '); includeHearingImpaired=body.settings?.includeHearingImpaired!==false; } catch {/* defaults remain */} }
  async function saveSubtitleSettings() { try { const languages=splitValues(subtitleLanguagesText).map((value)=>value.toLocaleLowerCase()); const body=await jsonRequest('/api/av/subtitle-settings',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({languages,includeHearingImpaired})}); subtitleLanguagesText=body.settings.languages.join(', '); status=`OpenSubtitles languages saved: ${body.settings.languages.join(' · ')}`; } catch(error){status=error instanceof Error?error.message:'Subtitle settings could not be saved';} }

  function queueSearch() { clearTimeout(searchTimer); searchTimer = setTimeout(() => void loadSources(), 250); }
  async function toggleSources() { sourcesOpen = !sourcesOpen; if (sourcesOpen && sources.length === 0) await loadSources(); }

  function applyInspection(next: Inspection) {
    inspection = next; committed = null;
    title = next.embeddedMetadata.title; originalTitle = next.embeddedMetadata.originalTitle ?? ''; year = next.embeddedMetadata.year;
    director = next.embeddedMetadata.director ?? ''; composer = ''; country = next.embeddedMetadata.country ?? ''; countriesText = country;
    languagesText = next.embeddedMetadata.languages.join(', '); tagsText = ''; summary = next.embeddedMetadata.summary ?? ''; editionNotes = ''; posterUrl = ''; referenceUrl = ''; credits = [];
    entity = ''; saga = ''; imdbId = ''; tmdbId = ''; wikidataId = ''; internetArchiveId = ''; metadataSources = [];
    treeStrategy = director ? 'author' : 'custom'; treeValue = director || next.embeddedMetadata.title;
    authorityQuery = { tmdb:title, wikidata:title, 'internet-archive':title };
    candidates = { tmdb: [], wikidata: [], 'internet-archive': [] };
    status = next.probeState === 'ok' ? 'Container metadata extracted. Review canonical fields and query each authority.' : 'Source identified; container probe was partial. Canonical metadata can still be completed manually or from authorities.';

    // Auto-detect optimization needs
    const ext = next.sourceObjectKey.slice(next.sourceObjectKey.lastIndexOf('.')).toLowerCase();
    transcodeVideo = !['.mp4', '.webm'].includes(ext);
    const isMultiChannel = next.technicalMetadata.audioTracks?.some((t: any) => t.channels > 2) || next.technicalMetadata.audioCodec?.includes('5.1') || false;
    downmixAudio = isMultiChannel;
    selectedSidecars = next.sidecarSubtitles.map((s) => s.sourceObjectKey);
  }

  async function inspectSource(source: { objectKey: string }) {
    busy = true; sourcesOpen = false; status = `Inspecting ${source.objectKey}…`;
    try {
      const body = await jsonRequest('/api/av/inspect', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({sourceObjectKey:source.objectKey}) });
      applyInspection(body.inspection);
      activeStep = 2; // Advance to Step 2!
      await Promise.allSettled(services.map((service) => reloadService(service.id)));
    }
    catch (error) { status = error instanceof Error ? error.message : 'AV inspection failed'; }
    finally { busy = false; }
  }

  async function surpriseMe() {
    busy = true; status = 'Choosing one untracked video from mov/…';
    try { const body = await jsonRequest('/api/ingest/sources?mode=random&media=mov'); const source = body.sources?.[0]; if (!source) { status='No AV sources found in mov/.'; return; } await inspectSource(source); }
    catch (error) { status = error instanceof Error ? error.message : 'Surprise discovery failed'; }
    finally { busy = false; }
  }

  async function reloadService(service: Service) {
    const query = authorityQuery[service].trim() || title.trim();
    if (!query) { status = 'Enter a search query or canonical ID.'; return; }
    serviceState[service] = 'LOADING'; status = `Rechecking ${service}…`;
    try {
      const id = service === 'tmdb' ? tmdbId.trim() : service === 'wikidata' ? wikidataId.trim() : internetArchiveId.trim();
      const params = new SvelteURLSearchParams({ service });
      const validId = service === 'tmdb' ? /^\d+$/.test(id) : service === 'wikidata' ? /^Q\d+$/i.test(id) : Boolean(id && !/\s/.test(id));
      if (validId) params.set('id', id); else params.set('q', query);
      if (year) params.set('year',String(year));
      const body = await jsonRequest(`/api/av/metadata?${params}`);
      candidates[service] = body.candidates ?? []; serviceState[service] = String(Object.values(body.services ?? {})[0] ?? 'ok');
      status = candidates[service].length ? `${candidates[service].length} ${service} candidates. Canonical fields are unchanged until USE.` : `${service} returned no candidates for ${validId ? id : query}.`;
    } catch (error) { serviceState[service] = 'ERROR'; status = error instanceof Error ? error.message : `${service} failed`; }
  }

  function setCredits(next: AvCredit[]) { credits = next.map((credit) => ({...credit,externalIds:credit.externalIds??{}})); }
  function addCredit() { credits = [...credits,{name:'',role:'Other',externalIds:{}}]; }
  function removeCredit(index:number) { credits = credits.filter((_,position)=>position!==index); }
  function canonicalCredits() {
    const rows = credits.filter((credit)=>credit.name.trim()&&credit.role.trim()).map((credit)=>({...credit,name:credit.name.trim(),role:credit.role.trim()}));
    for (const [name,role] of [[director,'Director'],[composer,'Composer']] as const) if(name.trim()&&!rows.some((credit)=>credit.name.toLocaleLowerCase()===name.trim().toLocaleLowerCase()&&credit.role===role)) rows.unshift({name:name.trim(),role,externalIds:{}});
    return rows;
  }

  async function useCandidate(candidate: AvMetadataCandidate) {
    title = candidate.title; originalTitle = candidate.originalTitle ?? originalTitle; year = candidate.year ?? year;
    summary = candidate.summary ?? summary; posterUrl = candidate.posterUrl ?? posterUrl;
    tmdbId = candidate.externalIds.tmdb ?? tmdbId; wikidataId = candidate.externalIds.wikidata ?? wikidataId;
    internetArchiveId = candidate.externalIds.internetArchive ?? internetArchiveId;
    metadataSources = [...metadataSources.filter((source) => source.authority !== candidate.authority), { authority:candidate.authority, externalId:candidate.externalId, canonicalUrl:candidate.canonicalUrl, fetchedAt:new Date().toISOString() }];
    if (candidate.authority === 'tmdb') {
      tmdbId = candidate.externalId;
      const body = await jsonRequest(`/api/av/metadata?tmdbId=${encodeURIComponent(candidate.externalId)}`);
      if (body.details) { director = body.details.director || director; composer = body.details.composer || composer; countriesText = (body.details.countries ?? []).join(', ') || countriesText; country = body.details.country || country; languagesText = (body.details.languages ?? []).join(', ') || languagesText; tagsText = (body.details.tags ?? []).join(', ') || tagsText; imdbId = body.details.externalIds?.imdb ?? imdbId; wikidataId = body.details.externalIds?.wikidata ?? wikidataId; setCredits(body.details.credits ?? []); }
    }
    if (candidate.authority === 'wikidata') wikidataId = candidate.externalId;
    if (candidate.authority === 'internet-archive') internetArchiveId = candidate.externalId;
    if (treeStrategy === 'author') treeValue = director || treeValue;
    status = `${candidate.authority} candidate copied into CANONICAL METADATA. Every field remains editable.`;
  }

  function strategyValue() { if(treeStrategy==='author') return director||treeValue; if(treeStrategy==='entity') return entity||treeValue; if(treeStrategy==='saga') return saga||treeValue; if(treeStrategy==='decade') return year?`${Math.floor(year/10)*10}s`:treeValue; return treeValue; }

  async function commitToCatalog() {
    if (!inspection || !title.trim() || !strategyValue().trim()) { status='Inspect a source and complete title plus tree value.'; return; }
    busy = true; status = 'Committing canonical metadata and creating a pending storage operation. No copy is running…';
    try {
      const countries = splitValues(countriesText);
      const externalIds = Object.fromEntries(Object.entries({ imdb:imdbId, tmdb:tmdbId, wikidata:wikidataId, internetArchive:internetArchiveId }).filter(([,value]) => value.trim()));
      const body = await jsonRequest('/api/av/items', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({
        inspectionId:inspection.id, sourceObjectKey:inspection.sourceObjectKey, title:title.trim(), ...(originalTitle.trim()?{originalTitle:originalTitle.trim()}:{}), kind,
        ...(year?{year}:{}), ...(director.trim()?{director:director.trim()}:{}), ...(composer.trim()?{composer:composer.trim()}:{}), ...(entity.trim()?{entity:entity.trim()}:{}), ...(saga.trim()?{saga:saga.trim()}:{}),
        ...(countries[0]?{country:countries[0]}:{}), countries, languages:splitValues(languagesText), tags:splitValues(tagsText), ...(summary.trim()?{summary:summary.trim()}:{}),
        ...(editionNotes.trim()?{editionNotes:editionNotes.trim()}:{}), ...(posterUrl.trim()?{posterUrl:posterUrl.trim()}:{}), credits:canonicalCredits(), externalIds, metadataSources, treeStrategy, treeValue:strategyValue().trim(), destinationObjectKey:'server-proposed',
        selectedSubtitleKeys: selectedSidecars
      }) });
      committed = body.item; status = 'Committed to catalog. It is now visible in VIEW; storage remains pending until EXECUTE.'; await loadOperations();

      if (transcodeVideo) {
        try {
          await jsonRequest(`/api/av/items/${committed.id}/video-proxy`, { method: 'POST' });
          status += ' Web MP4 proxy transcode started.';
        } catch (err) {
          status += ' (Proxy transcode trigger error: ' + (err instanceof Error ? err.message : String(err)) + ')';
        }
      }
      if (downmixAudio) {
        try {
          await jsonRequest(`/api/av/items/${committed.id}/audio-proxies/0`, { method: 'POST' });
          status += ' Stereo audio downmix proxy started.';
        } catch (err) {
          status += ' (Audio downmix trigger error: ' + (err instanceof Error ? err.message : String(err)) + ')';
        }
      }
    } catch (error) { status = error instanceof Error ? error.message : 'Commit failed'; }
    finally { busy = false; }
  }

  async function loadOperations() {
    try {
      const body = await jsonRequest('/api/av/operations');
      operations = body.operations ?? [];
      const liveIds = new Set(operations.map((operation) => operation.id));
      operationDestinations = Object.fromEntries(operations.map((operation) => [
        operation.id,
        operationDestinations[operation.id] && liveIds.has(operation.id)
          ? operationDestinations[operation.id]
          : operation.destinationObjectKey
      ]));
    } catch {/* status belongs to the active editor action */}
  }
  async function saveOperationDestination(operation: StorageOperation) {
    const destinationObjectKey = operationDestinations[operation.id]?.trim();
    if (!destinationObjectKey || destinationObjectKey === operation.destinationObjectKey) return;
    busy = true;
    status = 'Validating the final AV destination…';
    try {
      const body = await jsonRequest(`/api/av/operations/${operation.id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ destinationObjectKey })
      });
      operations = operations.map((candidate) => candidate.id === operation.id ? body.operation : candidate);
      operationDestinations[operation.id] = body.operation.destinationObjectKey;
      if (committed?.id === body.item.id) committed = body.item;
      status = `Final destination saved: ${body.operation.destinationObjectKey}`;
    } catch (error) {
      status = error instanceof Error ? error.message : 'Destination could not be saved';
    } finally { busy = false; }
  }
  async function importReference() {
    if(!referenceUrl.trim()) return;
    busy=true; status='Importing bounded metadata from the reference page…';
    try { const body=await jsonRequest(`/api/av/reference?url=${encodeURIComponent(referenceUrl.trim())}`); posterUrl=body.posterUrl||posterUrl; editionNotes=body.editionNotes||editionNotes; metadataSources=[...metadataSources.filter((source)=>source.authority!=='dvdbeaver'),body.source]; status='DVDBeaver reference imported into editable poster and edition notes.'; }
    catch(error){status=error instanceof Error?error.message:'Reference import failed';} finally{busy=false;}
  }
  async function loadSubtitleProviders() { try { const body=await jsonRequest('/api/av/subtitle-providers'); subtitleProviders=body.providers??[]; } catch { subtitleProviders=[]; } }
  async function execute(operation: StorageOperation) { try { await jsonRequest(`/api/av/operations/${operation.id}/execute`,{method:'POST'}); status='EXECUTE accepted. The process beacon now follows rclone.'; await loadOperations(); } catch(error){ status=error instanceof Error?error.message:'Operation could not start'; } }
</script>
<svelte:head><title>INSPECT AV · Aby</title><meta name="description" content="Preview-before-write audiovisual catalog adoption." /></svelte:head>

<main class="av-inspect">
  <header class="av-intro"><div><span>AV ADOPTION · PREVIEW BEFORE WRITE</span><h1>Inspect the file.<br />Commit the metadata.</h1></div><p>Selection and extraction happen here. VIEW remains a gallery-player for catalogued films. Commit never starts the copy.</p></header>
  {#if !canInspect}<section class="signin"><p>Sign in to inspect private Wasabi sources.</p><form method="POST" action="?/signIn"><button>CONTINUE WITH LOGTO</button></form></section>{:else}
    <!-- Wizard step progress indicator -->
    <div class="wizard-steps" aria-label="Ingestion Progress">
      <button class="step-tab" class:active={activeStep === 1} onclick={() => activeStep = 1}>
        <span>01</span> Choose Source
      </button>
      <button class="step-tab" class:active={activeStep === 2} disabled={!inspection} onclick={() => activeStep = 2}>
        <span>02</span> Metadata Match
      </button>
      <button class="step-tab" class:active={activeStep === 3} disabled={!inspection} onclick={() => activeStep = 3}>
        <span>03</span> Optimization
      </button>
      <button class="step-tab" class:active={activeStep === 4} disabled={!inspection} onclick={() => activeStep = 4}>
        <span>04</span> Commit & Dispatch
      </button>
    </div>

    <div class="status"><i class:working={busy}></i>{status}</div>

    {#if activeStep === 1}
      <section class="source-step">
        <header><span>01</span><h2>Choose source</h2><small>MKV · MOV · VOB · MP4 · M4V · AVI · WEBM</small></header>
        <div class="source-actions">
          <button class="primary" onclick={surpriseMe} disabled={busy}>SURPRISE ME · AV</button>
          <button onclick={toggleSources} disabled={busy}>SURF mov/</button>
        </div>
        {#if inspection}
          <div class="selected-source-box">
            <span>CURRENTLY SELECTED SOURCE:</span>
            <strong>{inspection.sourceObjectKey}</strong>
            <button onclick={() => activeStep = 2} class="continue-button">Continue to Step 2 →</button>
          </div>
        {/if}

        {#if sourcesOpen}
          <div class="surf-modal-overlay" onclick={() => sourcesOpen = false} role="presentation">
            <div class="surf-modal" onclick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="surf-modal-title">
              <header class="modal-header">
                <h3 id="surf-modal-title">SURF mov/ Directory</h3>
                <button class="close-btn" onclick={() => sourcesOpen = false}>✕</button>
              </header>
              <div class="modal-search-bar">
                <input bind:value={sourceQuery} oninput={queueSearch} placeholder="Search mov/…" />
                <button onclick={() => loadSources()} aria-label="Refresh list">↻</button>
              </div>
              <div class="view-toggle">
                <button class:active={surfViewMode === 'folders'} onclick={() => { surfViewMode = 'folders'; void loadSources(); }}>📁 FOLDERS VIEW</button>
                <button class:active={surfViewMode === 'files'} onclick={() => { surfViewMode = 'files'; void loadSources(); }}>📄 FILES VIEW</button>
              </div>
              <div class="source-browser">
                <small>{sourceTotal} sources found</small>
                {#if surfViewMode === 'folders'}
                  {#each sources as source (source.folderKey)}
                    <div class="folder-row">
                      <div class="folder-info">
                        <strong>📁 {source.folderKey.split('/').at(-1) || source.folderKey}</strong>
                        <span>{source.folderKey} ({source.trackCount} files)</span>
                      </div>
                      <div class="folder-actions">
                        <button onclick={() => inspectSource(source)} class="action-btn choose-btn">CHOOSE FOLDER</button>
                        <button onclick={() => { sourceQuery = source.folderKey; surfViewMode = 'files'; void loadSources(); }} class="action-btn view-files-btn">VIEW FILES</button>
                      </div>
                    </div>
                  {/each}
                {:else}
                  {#each sources as source (source.objectKey)}
                    <button onclick={() => inspectSource(source)} class="file-row-btn">
                      <strong>📄 {source.workTitle}</strong>
                      <span>{source.objectKey}</span>
                    </button>
                  {/each}
                {/if}
              </div>
            </div>
          </div>
        {/if}
      </section>
    {/if}

    {#if activeStep === 2}
      {#if inspection}
        <section class="inspect-grid">
          <article class="source-preview">
            <header><span>02A</span><h2>Source Playback & Specs</h2></header>
            <!-- svelte-ignore a11y_media_has_caption -->
            {#if ['.mp4', '.webm'].includes(inspection.sourceObjectKey.slice(inspection.sourceObjectKey.lastIndexOf('.')).toLowerCase())}
              <video src={inspection.playbackUrl} controls preload="metadata"></video>
            {:else}
              <div class="non-web-warning">
                <p>⚠️ <strong>Non-Web Format:</strong> <span>{inspection.sourceObjectKey.split('.').pop()?.toUpperCase()} container / {inspection.technicalMetadata.videoCodec ?? 'Unknown'} video</span></p>
                <small>Native browser playback is not supported for this container. A web-optimized H.264/AAC MP4 conversion is recommended and will be set up in Step 3.</small>
              </div>
            {/if}
            <dl>
              <div><dt>SOURCE</dt><dd>{inspection.sourceObjectKey}</dd></div>
              <div><dt>PROBE</dt><dd>{inspection.probeState}</dd></div>
              <div><dt>SIZE</dt><dd>{formatBytes(inspection.technicalMetadata.sizeBytes)}</dd></div>
              <div><dt>DURATION</dt><dd>{formatDuration(inspection.technicalMetadata.durationMs)}</dd></div>
              <div><dt>VIDEO</dt><dd>{inspection.technicalMetadata.videoCodec ?? '—'} · {inspection.technicalMetadata.width ?? '—'}×{inspection.technicalMetadata.height ?? '—'}</dd></div>
              <div><dt>AUDIO</dt><dd>{inspection.technicalMetadata.audioCodec ?? '—'}</dd></div>
              <div><dt>SIDECAR .SRT</dt><dd>{inspection.sidecarSubtitles.length ? inspection.sidecarSubtitles.map((subtitle)=>subtitle.language??subtitle.title).join(' · ') : 'NONE'}</dd></div>
            </dl>
            {#if Object.keys(inspection.embeddedMetadata.tags).length}
              <details class="embedded-tags-details">
                <summary>EMBEDDED TAGS · {Object.keys(inspection.embeddedMetadata.tags).length}</summary>
                <pre>{JSON.stringify(inspection.embeddedMetadata.tags,null,2)}</pre>
              </details>
            {/if}
          </article>

          <article class="authority-panel">
            <header><span>02B</span><h2>Metadata Authorities</h2></header>
            {#each services as service (service.id)}
              <section class="authority">
                <header><strong>{service.label}</strong><span>{serviceState[service.id]}</span><button onclick={() => reloadService(service.id)} disabled={busy}>↻ RELOAD</button></header>
                <div class="authority-id">
                  <label>SEARCH QUERY<input bind:value={authorityQuery[service.id]} placeholder="Title query" /></label>
                  {#if service.id === 'tmdb'}<label>TMDB ID<input bind:value={tmdbId} placeholder="Numeric" /></label>
                  {:else if service.id === 'wikidata'}<label>WIKIDATA ID<input bind:value={wikidataId} placeholder="Qxxxx" /></label>
                  {:else}<label>INTERNET ARCHIVE ID<input bind:value={internetArchiveId} placeholder="Archive ID" /></label>{/if}
                </div>
                {#if candidates[service.id].length}
                  <div class="candidates-list">
                    {#each candidates[service.id] as candidate (`${candidate.authority}:${candidate.externalId}`)}
                      <article class="candidate-card">
                        <span>{candidate.year ?? '—'}</span>
                        <strong>{candidate.title}</strong>
                        <p>{candidate.summary ?? ''}</p>
                        <footer>
                          <a href={candidate.canonicalUrl} target="_blank" rel="noreferrer">SOURCE ↗</a>
                          <button onclick={() => useCandidate(candidate)}>USE</button>
                        </footer>
                      </article>
                    {/each}
                  </div>
                {:else}
                  <p class="empty-candidates">No candidates loaded.</p>
                {/if}
              </section>
            {/each}
          </article>
        </section>

        <section class="canonical-editor">
          <header><div><span>02C</span><h2>Canonical Metadata Editor</h2></div></header>
          <div class="editor-body">
            <div class="poster-column">
              <label>POSTER URL<input bind:value={posterUrl} /></label>
              <div class="poster">
                {#if posterUrl}<img src={posterUrl} alt="Poster preview" />{:else}<span>{title.slice(0,1)||'V'}</span>{/if}
              </div>
            </div>
            <div class="fields">
              <div class="wide"><label>TITLE<input bind:value={title} /></label><label>ORIGINAL TITLE<input bind:value={originalTitle} /></label></div>
              <div class="quad"><label>KIND<select bind:value={kind}><option value="film">FILM</option><option value="episode">EPISODE</option><option value="video">VIDEO</option><option value="archive">ARCHIVE</option><option value="personal">PERSONAL</option></select></label><label>YEAR<input bind:value={year} type="number" min="1800" max="2200" /></label><label>DIRECTOR(S)<input bind:value={director} placeholder="Comma separated" /></label><label>COMPOSER(S)<input bind:value={composer} placeholder="Comma separated" /></label></div>
              <div class="wide"><label>COUNTRIES · COMMA SEPARATED<input bind:value={countriesText} /></label><label>SAGA / COLLECTION<input bind:value={saga} /></label></div>
              <div class="wide"><label>LANGUAGES · COMMA SEPARATED<input bind:value={languagesText} /></label><label>TAGS · GENRES + STYLES<input bind:value={tagsText} placeholder="science fiction, cyberpunk, anime" /></label></div>
              <label>SUMMARY<textarea bind:value={summary} rows="4"></textarea></label>
              <div class="reference-import"><label>REFERENCE PAGE · DVDBeaver<input bind:value={referenceUrl} type="url" placeholder="http://www.dvdbeaver.com/…" /></label><button onclick={importReference} disabled={busy||!referenceUrl.trim()}>IMPORT PAGE</button></div>
              <label>EDITION / SOURCE NOTES<textarea bind:value={editionNotes} rows="3" placeholder="Disc edition, transfer, bitrate, codec..."></textarea></label>
              <div class="ids"><label>IMDb ID<input bind:value={imdbId} /></label></div>
              
              <section class="credit-editor">
                <header><strong>CREDITS / ROLES</strong><button onclick={addCredit}>＋ ADD</button></header>
                {#each credits as credit,index (index)}
                  <div>
                    <input bind:value={credit.name} placeholder="Person / entity" aria-label={`Credit ${index+1} name`} />
                    <select bind:value={credit.role} aria-label={`Credit ${index+1} role`}>
                      {#each creditRoles as role (role)}<option value={role}>{role}</option>{/each}
                    </select>
                    <input bind:value={credit.character} placeholder="Character / detail" aria-label={`Credit ${index+1} detail`} />
                    <button onclick={()=>removeCredit(index)} aria-label={`Remove credit ${index+1}`}>−</button>
                  </div>
                {/each}
              </section>

              <div class="wizard-nav-row">
                <button class="back-btn" onclick={() => activeStep = 1}>← Source Selection</button>
                <button class="continue-btn" onclick={() => activeStep = 3}>Proceed to Optimization (Step 3) →</button>
              </div>
            </div>
          </div>
        </section>
      {:else}
        <p class="empty">Please select a source in Step 1 first.</p>
      {/if}
    {/if}

    {#if activeStep === 3}
      {#if inspection}
        <section class="optimization-step">
          <header><span>03</span><h2>Web Optimization & Subtitles</h2></header>
          <div class="optimization-grid">
            <div class="opt-card">
              <label class="opt-label">
                <input type="checkbox" bind:checked={transcodeVideo} />
                <div class="opt-details">
                  <strong>Convert Video to Web MP4 (H.264/AAC)</strong>
                  <p>Re-encodes the primary video stream to H.264/AAC inside a faststart MP4 container for smooth scrubbing and universal browser/mobile playback.</p>
                </div>
              </label>
            </div>

            <div class="opt-card">
              <label class="opt-label">
                <input type="checkbox" bind:checked={downmixAudio} />
                <div class="opt-details">
                  <strong>Generate Stereo Audio Downmix</strong>
                  <p>Converts multi-channel audio tracks (like 5.1 AC3/DTS) to a high-quality stereo OGG stream for standard stereo outputs.</p>
                </div>
              </label>
            </div>

            <div class="subtitle-selection-card">
              <h3>Select Subtitles to Import</h3>
              {#if inspection.sidecarSubtitles.length === 0}
                <p class="no-subtitles-msg">No sidecar subtitles discovered alongside the video file.</p>
              {:else}
                <div class="subtitle-checkbox-list">
                  {#each inspection.sidecarSubtitles as srt}
                    <label class="subtitle-checkbox-row">
                      <input type="checkbox" value={srt.sourceObjectKey} checked={selectedSidecars.includes(srt.sourceObjectKey)} 
                             onchange={(e) => {
                               if (e.currentTarget.checked) {
                                 selectedSidecars = [...selectedSidecars, srt.sourceObjectKey];
                               } else {
                                 selectedSidecars = selectedSidecars.filter(key => key !== srt.sourceObjectKey);
                               }
                             }} />
                      <span class="srt-title">{srt.title} ({formatBytes(srt.sizeBytes)})</span>
                    </label>
                  {/each}
                </div>
              {/if}
            </div>
          </div>

          <div class="wizard-nav-row">
            <button class="back-btn" onclick={() => activeStep = 2}>← Back to Metadata</button>
            <button class="continue-btn" onclick={() => activeStep = 4}>Proceed to Commit (Step 4) →</button>
          </div>
        </section>
      {:else}
        <p class="empty">Please select a source in Step 1 first.</p>
      {/if}
    {/if}

    {#if activeStep === 4}
      {#if inspection}
        <section class="commit-step">
          <header><span>04</span><h2>Commit & Dispatch</h2></header>
          <div class="commit-summary">
            <h3>Pipeline Summary</h3>
            <dl class="summary-list">
              <div><dt>Source Video</dt><dd>{inspection.sourceObjectKey}</dd></div>
              <div><dt>Canonical Title</dt><dd>{title} ({year ?? 'N/A'})</dd></div>
              <div><dt>Video Codec Proposal</dt><dd>{transcodeVideo ? 'Transcode to H.264 Web MP4' : 'Copy Original stream'}</dd></div>
              <div><dt>Audio Proposal</dt><dd>{downmixAudio ? 'Create Stereo OGG Downmix' : 'Copy Original stream'}</dd></div>
              <div><dt>Subtitles to Copy</dt><dd>{selectedSidecars.length} file(s)</dd></div>
            </dl>

            <div class="strategy-selector">
              <h3>Cataloging Strategy</h3>
              <div class="strategy-options">
                <label class="strategy-card" class:selected={treeStrategy === 'decade'}>
                  <div class="radio-wrapper">
                    <input type="radio" name="strategy" value="decade" bind:group={treeStrategy} />
                  </div>
                  <div class="strategy-details">
                    <strong>By Decade</strong>
                    <p>Organize under decade folders (e.g. <code>{year ? `${Math.floor(year/10)*10}s` : 'undated'}</code>)</p>
                  </div>
                </label>

                <label class="strategy-card" class:selected={treeStrategy === 'author'}>
                  <div class="radio-wrapper">
                    <input type="radio" name="strategy" value="author" bind:group={treeStrategy} />
                  </div>
                  <div class="strategy-details">
                    <strong>By Author / Director</strong>
                    <p>Organize under director's surname folder (e.g. <code>{director ? clientSlug(director.split(/\s+/).filter(Boolean).at(-1) || '') : 'unknown'}</code>)</p>
                  </div>
                </label>

                <label class="strategy-card" class:selected={treeStrategy === 'custom'}>
                  <div class="radio-wrapper">
                    <input type="radio" name="strategy" value="custom" bind:group={treeStrategy} />
                  </div>
                  <div class="strategy-details">
                    <strong>Thematic / Free Folder</strong>
                    <p>Organize under a custom folder of your choice</p>
                  </div>
                </label>
              </div>
            </div>

            {#if treeStrategy === 'custom'}
              <div class="destination-field-group">
                <label>THEME / CUSTOM FOLDER NAME:
                  <input bind:value={treeValue} placeholder="e.g. sci-fi, classics, experimental" />
                </label>
              </div>
            {/if}

            <div class="destination-field-group">
              <label>FINAL CANONICAL STORAGE DESTINATION (Inside `aby/mov/`):
                <input value={proposedPath} disabled style="background: #111310; border-color: #282b26; opacity: 0.85;" />
              </label>
              <small>This is the server-proposed target key where your film will be stored canonically under Wasabi.</small>
            </div>

            <div class="commit-action-row">
              <button class="back-btn" onclick={() => activeStep = 3}>← Back to Optimization</button>
              <button class="commit-btn" onclick={commitToCatalog} disabled={busy || Boolean(committed)}>
                {committed ? 'COMMITTED SUCCESSFULLY' : 'COMMIT TO CATALOG & DISPATCH PIPELINE'}
              </button>
            </div>

            {#if committed}
              <div class="commit-success-banner">
                <p>🎉 <strong>Metadata Committed!</strong> Video has been added to the catalog and storage/transcoding jobs dispatched.</p>
                <a class="view-link-btn" href={resolve('/view') + `?item=${committed.id}`}>OPEN IN VIEW PLAYER ↗</a>
              </div>
            {/if}
          </div>
        </section>
      {:else}
        <p class="empty">Please select a source in Step 1 first.</p>
      {/if}
    {/if}

    <section class="subtitle-config"><header><div><span>TEXT</span><h2>Subtitle providers</h2></div><small>VIEW combines embedded tracks, neighboring .srt files and OpenSubtitles.</small></header><div>{#each subtitleProviders as provider (provider.id)}<article><strong>{provider.label}</strong><span class:ready={provider.state==='READY'}>{provider.state}</span><p>{provider.detail}</p></article>{/each}</div><form onsubmit={(event)=>{event.preventDefault();void saveSubtitleSettings();}}><label>OPENSUBTITLES LANGUAGES · ISO CODES<input bind:value={subtitleLanguagesText} type="text" placeholder="en, es, fr, de" /></label><label class="check"><input type="checkbox" bind:checked={includeHearingImpaired}/> INCLUDE SDH / HEARING IMPAIRED</label><button type="submit">SAVE LANGUAGE FILTER</button></form></section>

    <section class="operation-thread"><header><div><span>STORAGE</span><h2>Deferred operation thread</h2></div><small>origin · editable destination · state · size · progress · speed · ETA</small></header>{#if operations.length===0}<p class="empty">No AV storage operations.</p>{/if}{#each operations as operation (operation.id)}<article><div><strong>{operation.sourceObjectKey}</strong>{#if operation.state==='pending'}<label>FINAL DESTINATION<input bind:value={operationDestinations[operation.id]} spellcheck="false" /><button onclick={() => saveOperationDestination(operation)} disabled={busy || !operationDestinations[operation.id]?.trim() || operationDestinations[operation.id]?.trim()===operation.destinationObjectKey}>SAVE DESTINATION</button></label>{:else}<span>→ {operation.destinationObjectKey}</span>{/if}</div><div class="metrics"><span>{operation.state}</span><span>{formatBytes(operation.sizeBytes)}</span><span>{operationProgress(operation).toFixed(1)}%</span><span>{formatBytes(operation.speedBytesPerSecond)}/s</span><span>ETA {operation.etaSeconds ?? '—'}</span></div><i><b style={`width:${operationProgress(operation)}%`}></b></i><footer><small>{operation.beaconAt ? `beacon ${new Date(operation.beaconAt).toLocaleTimeString()}` : 'not started'}</small><button onclick={() => execute(operation)} disabled={busy||operation.state==='running'||operation.state==='succeeded'||operationDestinations[operation.id]?.trim()!==operation.destinationObjectKey}>EXECUTE</button></footer></article>{/each}</section>
  {/if}
</main>

<style>
  /* Strategy Cards */
  .strategy-selector { margin-top: 16px; display: grid; gap: 8px; }
  .strategy-selector h3 { margin: 0; font-size: 13.8px; font-weight: bold; }
  .strategy-options { display: grid; gap: 10px; }
  .strategy-card { padding: 14px; border: 1px solid #20231d; background: #10120f; border-radius: 4px; display: flex; gap: 12px; align-items: flex-start; cursor: pointer; transition: border-color 0.2s, background 0.2s; }
  .strategy-card:hover { border-color: #2c3029; }
  .strategy-card.selected { border-color: var(--signal); background: #151813; }
  .strategy-card input[type="radio"] { margin-top: 3px; accent-color: var(--signal); }
  .strategy-details { display: grid; gap: 4px; }
  .strategy-details strong { font-size: 12.65px; color: #fff; }
  .strategy-details p { margin: 0; color: var(--muted); font-size: 10.35px; line-height: 1.4; }
  .strategy-details code { background: #000; padding: 2px 4px; border-radius: 2px; color: var(--signal); font-family: ui-monospace, monospace; }

  /* Wizard Progress Steps */
  .wizard-steps { display: flex; gap: 4px; margin-bottom: 24px; background: #151714; border: 1px solid var(--line); border-radius: 4px; overflow: hidden; }
  .step-tab { flex: 1; min-height: 48px; border: 0; background: transparent; color: var(--muted); font: 11.5px ui-monospace, monospace; text-align: left; padding: 12px 18px; cursor: pointer; display: flex; align-items: center; gap: 8px; transition: background 0.2s, color 0.2s; }
  .step-tab span { color: var(--signal); opacity: 0.5; font-weight: bold; }
  .step-tab.active { background: #20231d; color: #fff; border-bottom: 2px solid var(--signal); }
  .step-tab.active span { opacity: 1; }
  .step-tab:disabled { opacity: 0.4; cursor: not-allowed; }

  /* Selected Source Box */
  .selected-source-box { padding: 18px; margin: 16px; border: 1px solid #282b26; background: #10120f; border-radius: 4px; display: grid; gap: 6px; }
  .selected-source-box span { color: var(--muted); font: 9.2px ui-monospace, monospace; }
  .selected-source-box strong { color: var(--signal); font-size: 13.8px; overflow-wrap: anywhere; }
  .continue-button { justify-self: start; margin-top: 8px; padding: 8px 14px; background: var(--signal); color: #0c0d0c; border: 0; border-radius: 2px; font: 10.35px ui-monospace, monospace; font-weight: bold; cursor: pointer; }

  /* Surf Modal Overlay & Modal */
  .surf-modal-overlay { position: fixed; z-index: 1000; inset: 0; background: rgba(0, 0, 0, 0.85); backdrop-filter: blur(8px); display: grid; place-items: center; padding: 16px; }
  .surf-modal { width: 100%; max-width: 650px; background: #0c0d0c; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; display: flex; flex-direction: column; max-height: 85vh; box-shadow: 0 20px 50px rgba(0,0,0,0.5); }
  .modal-header { padding: 16px; border-bottom: 1px solid var(--line); display: flex; justify-content: space-between; align-items: center; }
  .modal-header h3 { margin: 0; font-size: 17.25px; font-weight: 500; letter-spacing: -0.02em; }
  .close-btn { background: transparent; border: 0; color: var(--muted); font-size: 18px; cursor: pointer; }
  .modal-search-bar { padding: 12px 16px; display: grid; grid-template-columns: 1fr auto; gap: 8px; border-bottom: 1px solid var(--line); background: #10120f; }
  .modal-search-bar input { padding: 10px; border: 1px solid var(--line); background: #090a09; color: #fff; font-size: 12.65px; }
  .modal-search-bar button { padding: 0 14px; background: #171916; border: 1px solid var(--line); color: var(--signal); cursor: pointer; }
  .view-toggle { display: flex; border-bottom: 1px solid var(--line); background: #141613; }
  .view-toggle button { flex: 1; min-height: 38px; border: 0; background: transparent; color: var(--muted); font: 9.2px ui-monospace, monospace; cursor: pointer; }
  .view-toggle button.active { background: #20231d; color: var(--signal); border-bottom: 2px solid var(--signal); }
  .source-browser { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 8px; }
  .folder-row { padding: 12px; border: 1px solid #1a1d18; border-radius: 4px; background: #111310; display: grid; gap: 10px; }
  .folder-info { display: grid; gap: 4px; }
  .folder-info strong { font-size: 13px; color: #fff; }
  .folder-info span { color: var(--muted); font: 9.2px ui-monospace, monospace; overflow-wrap: anywhere; }
  .folder-actions { display: flex; gap: 8px; }
  .action-btn { flex: 1; min-height: 34px; font: 9.2px ui-monospace, monospace; font-weight: bold; border-radius: 2px; cursor: pointer; }
  .choose-btn { background: var(--signal); border: 0; color: #0c0d0c; }
  .view-files-btn { background: transparent; border: 1px solid var(--line); color: #fff; }
  .file-row-btn { text-align: left; padding: 12px; border: 1px solid #1a1d18; border-radius: 4px; background: #111310; color: #fff; display: grid; gap: 4px; width: 100%; cursor: pointer; }
  .file-row-btn strong { font-size: 12.65px; }
  .file-row-btn span { color: var(--muted); font: 9.2px ui-monospace, monospace; overflow-wrap: anywhere; }

  /* Non-Web Warning */
  .non-web-warning { padding: 24px; border: 1px dashed var(--line); background: #14110d; text-align: center; border-radius: 4px; margin-bottom: 12px; }
  .non-web-warning p { color: #ffb000; margin: 0 0 8px; font-size: 13.8px; }
  .non-web-warning small { color: var(--muted); line-height: 1.5; font-size: 11.5px; display: block; max-width: 450px; margin: 0 auto; }

  /* Optimization Steps */
  .optimization-step, .commit-step { border: 1px solid var(--line); background: var(--surface); padding: 24px; border-radius: 4px; }
  .optimization-step h2, .commit-step h2 { margin-bottom: 16px; }
  .optimization-grid { display: grid; gap: 16px; margin: 20px 0; }
  .opt-card { padding: 18px; border: 1px solid #20231d; background: #10120f; border-radius: 4px; transition: border-color 0.2s; }
  .opt-card:hover { border-color: #2c3029; }
  .opt-label { display: flex; gap: 14px; align-items: flex-start; cursor: pointer; }
  .opt-label input[type="checkbox"] { margin-top: 4px; width: 18px; height: 18px; accent-color: var(--signal); }
  .opt-details { display: grid; gap: 4px; }
  .opt-details strong { font-size: 13.8px; color: #fff; }
  .opt-details p { margin: 0; color: var(--muted); font-size: 11.5px; line-height: 1.5; }
  .subtitle-selection-card { padding: 18px; border: 1px solid #20231d; background: #10120f; border-radius: 4px; display: grid; gap: 12px; }
  .subtitle-selection-card h3 { margin: 0; font-size: 13.8px; font-weight: bold; }
  .subtitle-checkbox-list { display: grid; gap: 8px; }
  .subtitle-checkbox-row { display: flex; gap: 10px; align-items: center; font: 11.5px ui-monospace, monospace; cursor: pointer; }
  .subtitle-checkbox-row input { accent-color: var(--signal); }
  .no-subtitles-msg { color: var(--muted); font-size: 11.5px; margin: 0; }

  /* Navigation Rows */
  .wizard-nav-row { display: flex; justify-content: space-between; margin-top: 24px; gap: 12px; border-top: 1px solid var(--line); padding-top: 18px; }
  .back-btn { padding: 10px 18px; border: 1px solid var(--line); background: transparent; color: #fff; font: 10.35px ui-monospace, monospace; font-weight: bold; cursor: pointer; }
  .continue-btn { padding: 10px 18px; border: 0; background: var(--signal); color: #0c0d0c; font: 10.35px ui-monospace, monospace; font-weight: bold; cursor: pointer; }

  /* Commit summary */
  .commit-summary { display: grid; gap: 20px; }
  .summary-list { margin: 0; display: grid; gap: 1px; background: var(--line); border: 1px solid var(--line); }
  .summary-list div { display: grid; grid-template-columns: 200px 1fr; gap: 12px; background: var(--surface); padding: 12px; }
  .summary-list dt { font-weight: bold; color: var(--muted); font: 10.35px ui-monospace, monospace; }
  .summary-list dd { font: 11.5px ui-monospace, monospace; margin: 0; }
  .destination-field-group { display: grid; gap: 8px; }
  .destination-field-group label { display: grid; gap: 6px; font: 10.35px ui-monospace, monospace; color: var(--muted); }
  .destination-field-group input { width: 100%; padding: 10px; border: 1px solid var(--line); background: #090a09; color: #fff; font: 12.65px ui-monospace, monospace; }
  .destination-field-group small { color: var(--muted); font-size: 10.35px; line-height: 1.4; }
  .commit-action-row { display: flex; justify-content: space-between; align-items: center; margin-top: 12px; }
  .commit-btn { padding: 12px 24px; border: 1px solid var(--signal); background: transparent; color: var(--signal); font: 11.5px ui-monospace, monospace; font-weight: bold; cursor: pointer; }
  .commit-btn:disabled { opacity: 0.4; cursor: not-allowed; }
  .commit-success-banner { padding: 18px; border: 1px solid var(--signal); background: #111a12; border-radius: 4px; display: grid; gap: 10px; }
  .commit-success-banner p { margin: 0; font-size: 12.65px; }
  .view-link-btn { justify-self: start; padding: 10px 16px; background: var(--signal); color: #0c0d0c; text-decoration: none; font: 10.35px ui-monospace, monospace; font-weight: bold; border-radius: 2px; }

  /* Mobile Responsive Updates */
  @media(max-width: 768px) {
    .wizard-steps { flex-direction: column; }
    .step-tab { width: 100%; border-bottom: 0; border-left: 2px solid transparent; }
    .step-tab.active { border-left-color: var(--signal); border-bottom: 0; }
    .summary-list div { grid-template-columns: 1fr; gap: 4px; }
    .commit-action-row { flex-direction: column-reverse; gap: 12px; width: 100%; }
    .commit-action-row button { width: 100%; }
    .wizard-nav-row { flex-direction: column-reverse; gap: 12px; }
    .wizard-nav-row button { width: 100%; }
  }

  .av-inspect{max-width:1500px;margin:0 auto;padding:64px 0 140px}.av-intro{display:grid;grid-template-columns:1fr minmax(280px,500px);gap:40px;align-items:end;margin-bottom:54px}.av-intro span,.source-step header span,.inspect-grid>article>header span,.canonical-editor>header span,.operation-thread>header span{color:var(--signal);font:10.35px ui-monospace,monospace;letter-spacing:.12em}.av-intro h1{margin:8px 0 0;font:400 clamp(48px,8vw,108px)/.9 Georgia,serif;letter-spacing:-.055em}.av-intro p{color:var(--muted);line-height:1.6}.source-step,.source-preview,.authority-panel,.canonical-editor,.operation-thread,.signin{border:1px solid var(--line);background:var(--surface)}.source-step>header,.inspect-grid>article>header{padding:15px 18px;display:flex;align-items:baseline;gap:14px;border-bottom:1px solid var(--line)}h2{margin:0;font-size:19.55px;font-weight:500}.source-step header small,.inspect-grid header small{margin-left:auto;color:var(--muted);font:10.35px ui-monospace,monospace}.source-actions{padding:16px;display:flex;gap:8px}.source-actions button,.signin button{min-height:40px;padding:0 18px;border:1px solid var(--line);background:transparent;color:#fff;font:11.5px ui-monospace,monospace}.source-actions .primary,.signin button{border-color:var(--signal);color:var(--signal)}.source-browser{max-height:360px;margin:0 16px 16px;border:1px solid var(--line);overflow:auto}.source-browser>div{position:sticky;top:0;display:grid;grid-template-columns:1fr auto;background:#10120f}.source-browser input{padding:10px;border:0;background:#090a09;color:#fff}.source-browser>div button{border:0;background:#171916;color:var(--signal)}.source-browser>small{display:block;padding:7px 10px;color:var(--muted);font:9.2px ui-monospace,monospace}.source-browser>button{width:100%;padding:9px 10px;display:grid;gap:3px;border:0;border-top:1px solid var(--line);background:transparent;color:#fff;text-align:left}.source-browser>button strong{font-size:11.5px}.source-browser>button span{color:var(--muted);font:9.2px ui-monospace,monospace;overflow-wrap:anywhere}.inspect-grid{margin-top:18px;display:grid;grid-template-columns:minmax(0,1fr) minmax(390px,.8fr);gap:18px}.source-preview video{width:100%;max-height:440px;background:#000}.source-preview dl{margin:0;display:grid;grid-template-columns:repeat(2,1fr)}.source-preview dl div{padding:10px 13px;border-top:1px solid var(--line)}dt{color:var(--muted);font:9.2px ui-monospace,monospace}dd{margin:4px 0 0;overflow-wrap:anywhere;font:11.5px ui-monospace,monospace}.source-preview details{border-top:1px solid var(--line)}.source-preview summary{padding:12px;color:var(--signal);font:10.35px ui-monospace,monospace}.source-preview pre{max-height:240px;margin:0;padding:12px;overflow:auto;color:var(--muted);font:10.35px ui-monospace,monospace}.authority{border-top:1px solid var(--line)}.authority>header{padding:10px 12px;display:grid;grid-template-columns:1fr auto auto;gap:8px;align-items:center}.authority>header strong{font:10.35px ui-monospace,monospace}.authority>header span{color:var(--muted);font:9.2px ui-monospace,monospace}.authority button{border:1px solid var(--line);background:transparent;color:var(--signal);padding:7px;font:9.2px ui-monospace,monospace}.authority>p{padding:0 12px 10px;color:var(--muted);font:10.35px ui-monospace,monospace}.authority>div{max-height:220px;overflow:auto}.authority article{padding:10px 12px;border-top:1px solid #282b26}.authority article>span{float:right;color:var(--signal);font:9.2px ui-monospace,monospace}.authority article strong{font-size:12.65px}.authority article p{max-height:34px;margin:4px 0;color:var(--muted);overflow:hidden;font-size:10.35px;line-height:1.4}.authority article footer{display:flex;justify-content:space-between;align-items:center}.authority article a{color:var(--muted);font:9.2px ui-monospace,monospace}.canonical-editor{margin-top:18px}.canonical-editor>header,.operation-thread>header{padding:18px;display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid var(--line)}.canonical-editor>header>div,.operation-thread>header>div{display:flex;gap:14px;align-items:baseline}.canonical-editor>header p{max-width:560px;margin:0;color:var(--muted);font-size:12.65px}.editor-body{display:grid;grid-template-columns:240px 1fr}.poster-column{padding:18px;border-right:1px solid var(--line)}.poster{aspect-ratio:2/3;margin-top:12px;display:grid;place-items:center;overflow:hidden;background:#20231d;color:var(--signal);font:60px Georgia,serif}.poster img{width:100%;height:100%;object-fit:cover}.fields{padding:18px;display:grid;gap:12px}.fields label,.poster-column label{display:grid;gap:5px;color:var(--muted);font:9.2px ui-monospace,monospace}.fields input,.fields textarea,.fields select,.poster-column input{width:100%;box-sizing:border-box;padding:9px;border:1px solid var(--line);background:#090a09;color:#fff;font:12.65px ui-monospace,monospace}.wide,.quad,.ids,.tree{display:grid;gap:10px}.wide{grid-template-columns:1fr 1fr}.quad,.ids{grid-template-columns:repeat(4,1fr)}.tree{grid-template-columns:180px 1fr}.provenance{display:flex;flex-wrap:wrap;gap:5px}.provenance span{padding:5px 7px;background:#1b1d19;color:var(--muted);font:9.2px ui-monospace,monospace}.commit{min-height:44px;border:1px solid var(--signal);background:transparent;color:var(--signal);font:11.5px ui-monospace,monospace}.commit:disabled{opacity:.35}.view-link{justify-self:start;color:var(--signal);font:11.5px ui-monospace,monospace}.operation-thread{margin-top:18px}.operation-thread>header small{color:var(--muted);font:9.2px ui-monospace,monospace}.operation-thread>article{padding:13px 18px;border-bottom:1px solid var(--line)}.operation-thread>article>div:first-child{display:grid;gap:3px}.operation-thread article strong,.operation-thread article span,.operation-thread article small{overflow-wrap:anywhere;font:10.35px ui-monospace,monospace}.operation-thread article span,.operation-thread article small{color:var(--muted)}.metrics{margin:9px 0;display:grid;grid-template-columns:repeat(5,1fr)}.operation-thread article>i{display:block;height:2px;background:#2c2f29}.operation-thread article>i b{display:block;height:100%;background:var(--signal)}.operation-thread article footer{margin-top:8px;display:flex;justify-content:space-between;align-items:center}.operation-thread article footer button{padding:7px 11px;border:1px solid var(--signal);background:transparent;color:var(--signal);font:10.35px ui-monospace,monospace}.empty{padding:24px;color:var(--muted);line-height:1.5}.status{position:sticky;z-index:9;top:120px;margin:8px 0;padding:10px 13px;display:flex;gap:9px;align-items:center;background:#111310f2;border:1px solid var(--line);font:11.5px ui-monospace,monospace}.status i{width:7px;height:7px;border-radius:50%;background:var(--signal)}.status i.working{animation:pulse .8s infinite alternate}.signin{padding:28px}.signin button{margin-top:10px}@keyframes pulse{to{opacity:.2}}
  @media(max-width:900px){.av-inspect{padding:38px 14px 120px}.av-intro,.inspect-grid{grid-template-columns:1fr}.editor-body{grid-template-columns:1fr}.poster-column{border-right:0;border-bottom:1px solid var(--line)}.poster{max-width:220px}.quad,.ids{grid-template-columns:1fr 1fr}.canonical-editor>header{display:grid;gap:8px}.source-step header small{display:none}}@media(max-width:560px){.wide,.quad,.ids,.tree{grid-template-columns:1fr}.source-actions{display:grid}.metrics{grid-template-columns:1fr 1fr}.av-intro h1{font-size:42px}}
  .authority-id{padding:0 12px 12px;border-top:1px solid #282b26}.authority-id label{margin:10px 0 5px;display:grid;gap:5px;color:var(--muted);font:9.2px ui-monospace,monospace}.authority-id input{width:100%;box-sizing:border-box;margin:0;padding:9px;border:1px solid var(--line);background:#090a09;color:#fff;font:11.5px ui-monospace,monospace}.authority-id small{color:var(--muted);font:9.2px ui-monospace,monospace}.ids{grid-template-columns:minmax(180px,320px) 1fr;align-items:end}.ids p{margin:0;padding:8px 0;color:var(--muted);font:10.35px/1.45 ui-monospace,monospace}
  .credit-editor{border:1px solid var(--line)}.credit-editor>header{padding:8px 10px;display:flex;justify-content:space-between;align-items:center;background:#111310}.credit-editor>header strong{color:var(--muted);font:9.2px ui-monospace,monospace}.credit-editor button{border:1px solid var(--line);background:transparent;color:var(--signal)}.credit-editor>div{padding:6px;display:grid;grid-template-columns:1.2fr .8fr 1fr 32px;gap:6px;border-top:1px solid var(--line)}.credit-editor>div input,.credit-editor>div select{padding:8px}.subtitle-config{margin-top:18px;background:var(--surface)}.subtitle-config>header{padding:18px;display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid var(--line)}.subtitle-config>header>div{display:flex;gap:14px;align-items:baseline}.subtitle-config>header small{color:var(--muted);font:9.2px ui-monospace,monospace}.subtitle-config>div{display:grid;grid-template-columns:repeat(3,1fr)}.subtitle-config article{padding:14px;border-right:1px solid var(--line)}.subtitle-config article span{float:right;color:var(--muted);font:9.2px ui-monospace,monospace}.subtitle-config article span.ready{color:var(--signal)}.subtitle-config article p{margin:8px 0 0;color:var(--muted);font:10.35px/1.4 ui-monospace,monospace}@media(max-width:700px){.credit-editor>div,.subtitle-config>div{grid-template-columns:1fr}.credit-editor>div button{min-height:34px}}
  .reference-import{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end}.reference-import button{min-height:36px;border:1px solid var(--signal);background:transparent;color:var(--signal);font:9.2px ui-monospace,monospace}
  .subtitle-config>form{padding:14px;display:grid;grid-template-columns:minmax(260px,1fr) auto auto;gap:12px;align-items:end;border-top:1px solid var(--line)}.subtitle-config>form label{display:grid;gap:6px;color:var(--muted);font:9.2px ui-monospace,monospace}.subtitle-config>form input[type="text"]{min-height:38px;padding:0 10px;border:1px solid var(--line);background:#090a09;color:#fff}.subtitle-config>form .check{display:flex;min-height:38px;align-items:center;gap:8px}.subtitle-config>form button{min-height:38px;padding:0 14px;border:1px solid var(--signal);background:transparent;color:var(--signal);font:9.2px ui-monospace,monospace}@media(max-width:700px){.subtitle-config>form{grid-template-columns:1fr}}
  .operation-thread article label{margin-top:7px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px;color:var(--muted);font:9.2px ui-monospace,monospace}.operation-thread article label input{min-width:0;padding:9px;border:1px solid var(--line);background:#090a09;color:#fff;font:10.35px ui-monospace,monospace}.operation-thread article label button{padding:0 11px;border:1px solid var(--signal);background:transparent;color:var(--signal);font:9.2px ui-monospace,monospace}.operation-thread button:disabled{opacity:.35}
</style>
