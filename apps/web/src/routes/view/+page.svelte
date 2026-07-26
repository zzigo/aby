<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import type { AvCatalogItem, Capture } from '@zztt/aby-domain';

  type TileSize = 'small'|'medium'|'large';
  type Sort = 'title'|'year'|'recent';
  type AudioTrack = {index:number;codec?:string;language?:string;title?:string;channels?:number};
  type SubtitleTrack = {index:number;codec?:string;language?:string;title?:string;forced?:boolean;hearingImpaired?:boolean};
  type SubtitleChoice = {key:string;source:'embedded'|'sidecar'|'opensubtitles';language:string;title:string;forced?:boolean;hearingImpaired?:boolean;stream?:number;sidecar?:number;fileId?:number};
  type VideoProxyState = {state:'missing'|'running'|'ready'|'failed';progress:number;speed?:string;error?:string;objectKey?:string};
  let items = $state<AvCatalogItem[]>([]); let selected = $state<AvCatalogItem|null>(null); let video = $state<HTMLVideoElement|null>(null); let proxyAudio=$state<HTMLAudioElement|null>(null); let videoUrl=$state(''); let proxyAudioUrl=$state('');
  let loading=$state(true); let message=$state(''); let search=$state(''); let kind=$state('all'); let decade=$state('all'); let country=$state('all'); let sort=$state<Sort>('title');
  let settingsOpen=$state(false); let tileSize=$state<TileSize>('medium'); let showTitle=$state(true); let showYear=$state(true); let showDirector=$state(true); let showKind=$state(false); let showCountry=$state(false); let showLanguages=$state(false); let showState=$state(false);
  let speed=$state(1); let audioTracks=$state<AudioTrack[]>([]); let selectedAudio=$state<string|null>(null); let audioProxyStates=$state<Record<number,string>>({}); let subtitleChoices=$state<SubtitleChoice[]>([]); let externalSubtitleLoading=$state(false); let subtitlesOn=$state(true); let doubleSubtitles=$state(false); let primarySubtitle=$state<string|null>(null); let secondarySubtitle=$state<string|null>(null); let subtitleSize=$state(100);
  let captureIn=$state<number|null>(null); let captureOut=$state<number|null>(null); let captureLabel=$state(''); let lastCapture=$state<Capture|null>(null);
  let libraryWidth=$state(44); let priorLibraryWidth=$state(44);
  let videoProxy=$state<VideoProxyState>({state:'missing',progress:0}); let videoDeliveryKind=$state<'original'|'web-proxy'>('original'); let videoProxyTimer:ReturnType<typeof setInterval>|undefined;

  let sidebarOpen = $state(true);
  let activePartIndex = $state(0);
  let consoleHeight = $state(220);
  type DebugLog = { time: string; text: string; type: 'info' | 'warn' | 'error' | 'success' };
  let debugLogs = $state<DebugLog[]>([]);

  function logDebug(text: string, type: DebugLog['type'] = 'info') {
    const time = new Date().toLocaleTimeString();
    debugLogs = [...debugLogs, { time, text, type }];
  }

  function handleKeyDown(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === '\\' || e.key === '|')) {
      e.preventDefault();
      sidebarOpen = !sidebarOpen;
    }
  }

  function startConsoleResize(event: PointerEvent) {
    event.preventDefault();
    const initialY = event.clientY;
    const initialHeight = consoleHeight;
    const move = (next: PointerEvent) => {
      consoleHeight = Math.min(500, Math.max(100, initialHeight + (initialY - next.clientY)));
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }

  function handleVideoError() {
    const err = video?.error;
    if (!err) return;
    let details = 'Unknown playback error';
    if (err.code === 1) details = 'MEDIA_ERR_ABORTED: Playback aborted by user/browser.';
    else if (err.code === 2) details = 'MEDIA_ERR_NETWORK: A network error caused the media download to fail.';
    else if (err.code === 3) details = 'MEDIA_ERR_DECODE: An error occurred while decoding the media (corrupt file or unsupported codec).';
    else if (err.code === 4) details = 'MEDIA_ERR_SRC_NOT_SUPPORTED: The media format or codec is not supported by your browser.';
    logDebug(`Error code ${err.code}: ${details}`, 'error');
  }

  const proposals = $derived.by(() => {
    const list: Array<{ label: string; action: () => void; description: string; primary?: boolean }> = [];
    if (!selected) return list;

    const ext = selected.sourceObjectKey.split('.').at(-1)?.toLowerCase() ?? '';
    const isNonWeb = ['mkv', 'avi', 'mov', 'vob', 'mpg', 'mpeg', 'wmv'].includes(ext) ||
                     (selected.technicalMetadata.videoCodec && !['h264', 'h265', 'h264_hvc', 'vp9', 'av1', 'hevc'].includes(selected.technicalMetadata.videoCodec.toLowerCase()));
    
    if (isNonWeb && videoDeliveryKind !== 'web-proxy' && videoProxy.state !== 'ready') {
      list.push({
        label: 'CONVERT TO MP4',
        action: () => {
          void buildVideoProxy();
        },
        description: `Source video (${ext.toUpperCase()} / ${selected.technicalMetadata.videoCodec ?? 'unknown'}) is not natively supported by all browsers.`,
        primary: true
      });
    }

    const has6ch = audioTracks.some((track) => track.channels && track.channels >= 6);
    if (has6ch) {
      const activeStream = selectedAudio ? Number(selectedAudio.split(':')[1]) : null;
      const isProxyReady = activeStream !== null && audioProxyStates[activeStream] === 'ready';
      const isProxyRunning = activeStream !== null && audioProxyStates[activeStream] === 'running';

      if (!isProxyReady && !isProxyRunning) {
        list.push({
          label: 'BUILD STEREO DOWNMIX',
          action: () => {
            void buildAudioProxy();
          },
          description: '6-channel audio (5.1 surround) detected. Downmix to stereo OGG for browser playback compatibility.',
          primary: true
        });
      }
    }

    if (videoProxy.state === 'failed') {
      list.push({
        label: 'INSPECT WORKSPACE',
        action: () => { window.location.href = resolve('/inspect') + '?media=av'; },
        description: 'Video proxy conversion failed. Inspect files in Wasabi S3 workspace.'
      });
    }

    return list;
  });

  const decades = $derived([...new Set(items.map((item)=>item.year?`${Math.floor(item.year/10)*10}s`:null).filter(Boolean) as string[])].sort());
  const countries = $derived([...new Set(items.flatMap((item)=>item.countries?.length?item.countries:(item.country??'').split(',').map((value)=>value.trim()).filter(Boolean)))].sort());
  const filtered = $derived.by(() => items.filter((item) => {
    const itemCountries=item.countries?.length?item.countries:(item.country??'').split(',').map((value)=>value.trim()).filter(Boolean);
    const haystack=[item.title,item.originalTitle,item.director,item.composer,item.entity,item.saga,...itemCountries,...item.languages,...item.tags].filter(Boolean).join(' ').toLocaleLowerCase();
    if(search.trim()&&!haystack.includes(search.trim().toLocaleLowerCase())) return false;
    if(kind!=='all'&&item.kind!==kind) return false;
    if(decade!=='all'&&(!item.year||`${Math.floor(item.year/10)*10}s`!==decade)) return false;
    if(country!=='all'&&!itemCountries.includes(country)) return false;
    return true;
  }).sort((left,right)=>sort==='year'?(left.year??9999)-(right.year??9999):sort==='recent'?right.createdAt.localeCompare(left.createdAt):left.title.localeCompare(right.title)));

  onMount(async()=>{
    window.addEventListener('keydown', handleKeyDown);
    try {
      const response=await fetch('/api/av/items'); const body=await response.json(); if(!response.ok) throw new Error(body.error?.message??'VIEW could not load the AV catalog'); items=body.items??[];
      restoreSettings(); const requested=page.url.searchParams.get('item'); const item=items.find((candidate)=>candidate.id===requested); if(item) await selectItem(item);
    } catch(error){message=error instanceof Error?error.message:'VIEW could not be loaded';} finally{loading=false;}
  });
  onMount(()=>()=>{
    stopVideoProxyPoll();
    window.removeEventListener('keydown', handleKeyDown);
  });

  function restoreSettings(){const stored=localStorage.getItem('aby.view-gallery-settings');if(!stored)return;try{const value=JSON.parse(stored);tileSize=['small','medium','large'].includes(value.tileSize)?value.tileSize:'medium';showTitle=value.showTitle!==false;showYear=value.showYear!==false;showDirector=value.showDirector!==false;showKind=value.showKind===true;showCountry=value.showCountry===true;showLanguages=value.showLanguages===true;showState=value.showState===true;}catch{/* defaults remain */}}
  function persist(){localStorage.setItem('aby.view-gallery-settings',JSON.stringify({tileSize,showTitle,showYear,showDirector,showKind,showCountry,showLanguages,showState}));}
  function formatTime(ms:number){const seconds=Math.max(0,Math.floor(ms/1000));return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;}
  async function selectItem(item:AvCatalogItem){
    stopVideoProxyPoll();selected=item;captureIn=null;captureOut=null;lastCapture=null;audioTracks=[];audioProxyStates={};proxyAudioUrl='';subtitleChoices=[];selectedAudio=null;primarySubtitle=null;secondarySubtitle=null;videoProxy={state:'missing',progress:0};videoDeliveryKind='original';
    activePartIndex = 0;
    
    debugLogs = [];
    logDebug(`Initializing playback for: "${item.title}" (${item.year ?? 'No year'})`, 'info');
    logDebug(`Source path: ${item.sourceObjectKey}`, 'info');

    const response=await fetch(`/api/av/items/${item.id}/playback`);const body=await response.json();if(!response.ok){
      message=body.error?.message??'Playback unavailable';
      logDebug(`Playback resolution failed: ${message}`, 'error');
      return;
    }if(selected?.id!==item.id)return;
    videoUrl=body.url;videoProxy=body.videoProxy??videoProxy;videoDeliveryKind=body.deliveryKind??'original';audioTracks=body.audioTracks??[];
    
    logDebug(`Playback URL resolved via ${body.deliveryKind === 'web-proxy' ? 'MP4 Web Proxy' : 'Original Source'}`, 'success');
    logDebug(`Video URL: ${body.url.split('?')[0]}`, 'info');

    audioTracks.forEach(track => {
      logDebug(`Audio track [${track.index}]: ${track.codec ?? 'unknown'} (${track.channels ?? 2}ch) - ${track.language ?? 'und'}`, 'info');
    });

    const embedded:SubtitleChoice[]=(body.subtitleTracks??[]).map((track:SubtitleTrack)=>({key:`embedded:${track.index}`,source:'embedded',stream:track.index,language:track.language??'und',title:track.title??track.codec??`track ${track.index}`,forced:track.forced,hearingImpaired:track.hearingImpaired}));
    const sidecars:SubtitleChoice[]=(body.sidecarSubtitles??[]).map((track:any,index:number)=>({key:`sidecar:${index}`,source:'sidecar',sidecar:index,language:track.language??'und',title:track.title??track.sourceObjectKey.split('/').at(-1)??`sidecar ${index+1}`,forced:track.forced,hearingImpaired:track.hearingImpaired}));
    subtitleChoices=[...embedded,...sidecars];selectedAudio=audioTracks[0]?`native:${audioTracks[0].index}`:null;primarySubtitle=subtitleChoices.find((choice)=>!choice.forced)?.key??subtitleChoices[0]?.key??null;message=videoDeliveryKind==='web-proxy'?'Using the web MP4 proxy; the archival source is unchanged.':'';void loadExternalSubtitles(item);void loadAudioProxies(item);
    
    subtitleChoices.forEach(choice => {
      logDebug(`Subtitle track [${choice.key}]: ${choice.language} (${choice.source}) - ${choice.title}`, 'info');
    });

    if(videoProxy.state==='running') {
      logDebug('Web MP4 proxy conversion is currently running...', 'warn');
      startVideoProxyPoll(item);
    } else if (videoProxy.state === 'ready') {
      logDebug('Web MP4 proxy is ready and in use.', 'success');
    }
  }

  async function loadPart(index: number) {
    if (!selected) return;
    activePartIndex = index;
    stopVideoProxyPoll();
    videoUrl = '';
    message = `Resolving part ${index + 1} playback...`;
    
    const response = await fetch(`/api/av/items/${selected.id}/playback?part=${index + 1}`);
    const body = await response.json();
    if (!response.ok || !selected) {
      message = body.error?.message ?? 'Playback unavailable';
      logDebug(`Part ${index + 1} resolution failed: ${message}`, 'error');
      return;
    }
    
    videoUrl = body.url;
    videoProxy = body.videoProxy ?? { state: 'missing', progress: 0 };
    videoDeliveryKind = body.deliveryKind ?? 'original';
    audioTracks = body.audioTracks ?? [];
    
    logDebug(`Part ${index + 1} playback URL resolved via ${body.deliveryKind === 'web-proxy' ? 'MP4 Web Proxy' : 'Original Source'}`, 'success');
    
    const embedded: SubtitleChoice[] = (body.subtitleTracks ?? []).map((track: SubtitleTrack) => ({
      key: `embedded:${track.index}`, source: 'embedded', stream: track.index,
      language: track.language ?? 'und', title: track.title ?? track.codec ?? `track ${track.index}`,
      forced: track.forced, hearingImpaired: track.hearingImpaired
    }));
    const sidecars: SubtitleChoice[] = (body.sidecarSubtitles ?? []).map((track: any, idx: number) => ({
      key: `sidecar:${idx}`, source: 'sidecar', sidecar: idx,
      language: track.language ?? 'und', title: track.title ?? track.sourceObjectKey.split('/').at(-1) ?? `sidecar ${idx+1}`,
      forced: track.forced, hearingImpaired: track.hearingImpaired
    }));
    subtitleChoices = [...embedded, ...sidecars];
    selectedAudio = audioTracks[0] ? `native:${audioTracks[0].index}` : null;
    primarySubtitle = subtitleChoices.find((choice) => !choice.forced)?.key ?? subtitleChoices[0]?.key ?? null;
    
    await updateAudio();
    void loadAudioProxies();
    
    if (videoProxy.state === 'running') {
      logDebug(`Part ${index + 1} Web MP4 proxy conversion is running...`, 'warn');
      startVideoProxyPoll(selected);
    }
  }

  function closePlayer(){stopVideoProxyPoll();selected=null;videoUrl='';proxyAudioUrl='';captureIn=null;captureOut=null;lastCapture=null;audioTracks=[];subtitleChoices=[];videoProxy={state:'missing',progress:0};}
  function updateSpeed(){if(video)video.playbackRate=speed;if(proxyAudio)proxyAudio.playbackRate=speed;}
  async function updateAudio(){if(!video||selectedAudio===null)return;const [mode,indexText]=selectedAudio.split(':');const stream=Number(indexText);if(mode==='proxy'){video.muted=true;const response=await fetch(`/api/av/items/${selected?.id}/audio-proxies/${stream}/playback`);const body=await response.json();if(!response.ok){message=body.error?.message??'Stereo proxy unavailable';return;}proxyAudioUrl=body.url;message='Using synchronized OGG stereo proxy.';return;}proxyAudioUrl='';video.muted=false;const nativeTracks=(video as HTMLVideoElement&{audioTracks?:ArrayLike<{enabled:boolean}>}).audioTracks;if(!nativeTracks){message='Native track switching is unavailable here. Build the independent OGG stereo proxy.';return;}audioTracks.forEach((track,position)=>{const native=nativeTracks[position];if(native)native.enabled=track.index===stream;});message='';}
  async function loadAudioProxies(item=selected){if(!item)return;const response=await fetch(`/api/av/items/${item.id}/audio-proxies`);const body=await response.json();if(!response.ok||selected?.id!==item.id)return;audioProxyStates=Object.fromEntries((body.proxies??[]).map((proxy:any)=>[proxy.stream,proxy.state]));}
  async function buildAudioProxy(){
    if(!selected||!selectedAudio)return;
    const stream=Number(selectedAudio.split(':')[1]);
    logDebug(`Starting OGG stereo proxy generation for audio stream ${stream}...`, 'warn');
    const response=await fetch(`/api/av/items/${selected.id}/audio-proxies/${stream}`,{method:'POST'});
    const body=await response.json();
    if(!response.ok){
      message=body.error?.message??'Audio proxy could not start';
      logDebug(`Failed to start OGG proxy: ${message}`, 'error');
      return;
    }
    audioProxyStates={...audioProxyStates,[stream]:body.proxy.state};
    message='Building OGG stereo proxy independently from MOVE TO ABY…';
    const timer=setInterval(async()=>{
      await loadAudioProxies();
      if(audioProxyStates[stream]!=='running'){
        clearInterval(timer);
        if(audioProxyStates[stream]==='ready'){
          logDebug(`OGG stereo proxy for stream ${stream} generated successfully!`, 'success');
          selectedAudio=`proxy:${stream}`;
          await updateAudio();
        }else{
          message='Stereo proxy generation failed.';
          logDebug('OGG stereo proxy generation failed on server.', 'error');
        }
      }
    },2000);
  }
  function stopVideoProxyPoll(){if(videoProxyTimer){clearInterval(videoProxyTimer);videoProxyTimer=undefined;}}
  function startVideoProxyPoll(item:AvCatalogItem){stopVideoProxyPoll();videoProxyTimer=setInterval(()=>void loadVideoProxy(item,true),2000);}
  async function loadVideoProxy(item=selected,switchWhenReady=false){
    if(!item)return;
    const response=await fetch(`/api/av/items/${item.id}/video-proxy?part=${activePartIndex + 1}`);
    const body=await response.json();
    if(!response.ok||selected?.id!==item.id)return;
    const oldState = videoProxy.state;
    videoProxy=body.proxy;
    if(videoProxy.state==='ready'){
      stopVideoProxyPoll();
      logDebug(`Video proxy conversion for part ${activePartIndex + 1} completed successfully!`, 'success');
      if(switchWhenReady){
        const playback=await fetch(`/api/av/items/${item.id}/video-proxy/playback?part=${activePartIndex + 1}`);
        const delivery=await playback.json();
        if(playback.ok&&selected?.id===item.id){
          videoUrl=delivery.url;
          videoDeliveryKind='web-proxy';
          message=`MP4 ready and selected for part ${activePartIndex + 1}.`;
        }
      }
    }else if(videoProxy.state==='failed'){
      stopVideoProxyPoll();
      message=videoProxy.error??'MP4 conversion failed.';
      logDebug(`Video proxy conversion failed: ${message}`, 'error');
    }else if(videoProxy.state==='running' && oldState!=='running'){
      logDebug(`Video conversion job for part ${activePartIndex + 1} in progress...`, 'info');
    }
  }
  async function buildVideoProxy(){
    if(!selected||videoProxy.state==='running'||videoProxy.state==='ready')return;
    const item=selected;
    logDebug(`Starting video conversion to MP4 for part ${activePartIndex + 1}...`, 'warn');
    const response=await fetch(`/api/av/items/${item.id}/video-proxy?part=${activePartIndex + 1}`,{method:'POST'});
    const body=await response.json();
    if(!response.ok){
      message=body.error?.message??'MP4 conversion could not start';
      logDebug(`Failed to start video conversion: ${message}`, 'error');
      return;
    }
    videoProxy=body.proxy;
    message=`Converting part ${activePartIndex + 1} to web MP4.`;
    startVideoProxyPoll(item);
  }
  function sourceVideoFormat(item:AvCatalogItem){const extension=item.sourceObjectKey.split('.').at(-1)?.toLocaleUpperCase()??'VIDEO';return [extension,item.technicalMetadata.videoCodec?.toLocaleUpperCase()].filter(Boolean).join(' · ');}
  function syncProxy(){if(!video||!proxyAudio||!proxyAudioUrl)return;if(Math.abs(proxyAudio.currentTime-video.currentTime)>.25)proxyAudio.currentTime=video.currentTime;proxyAudio.playbackRate=video.playbackRate;if(video.paused)proxyAudio.pause();else void proxyAudio.play();}
  function subtitleLabel(track:SubtitleChoice){return [track.language,track.title,track.source==='sidecar'?'SRT':track.source==='opensubtitles'?'OPEN SUBTITLES':'',track.forced?'forced':'',track.hearingImpaired?'SDH':''].filter(Boolean).join(' · ');}
  function subtitleUrl(choiceKey:string|null){const choice=subtitleChoices.find((candidate)=>candidate.key===choiceKey);if(!selected||!choice)return '';if(choice.source==='embedded')return `/api/av/items/${selected.id}/subtitles/${choice.stream}`;if(choice.source==='sidecar')return `/api/av/items/${selected.id}/sidecar-subtitles/${choice.sidecar}`;return `/api/av/items/${selected.id}/external-subtitles/${choice.fileId}`;}
  async function loadExternalSubtitles(item=selected){if(!item||externalSubtitleLoading)return;externalSubtitleLoading=true;message='Searching configured OpenSubtitles languages…';try{const response=await fetch(`/api/av/items/${item.id}/external-subtitles`);const body=await response.json();if(!response.ok)throw new Error(body.error?.message??'OpenSubtitles search failed');if(selected?.id!==item.id)return;const external:SubtitleChoice[]=(body.candidates??[]).map((candidate:any)=>({key:candidate.key,source:'opensubtitles',fileId:candidate.fileId,language:candidate.language??'und',title:candidate.release??candidate.fileName,hearingImpaired:candidate.hearingImpaired}));subtitleChoices=[...subtitleChoices.filter((choice)=>choice.source!=='opensubtitles'),...external];const current=subtitleChoices.find((choice)=>choice.key===primarySubtitle);if(external.length&&(!current||current.forced))primarySubtitle=external[0].key;message=external.length?`${external.length} OpenSubtitles options · ${(body.settings?.languages??[]).join(' · ')}`:'No OpenSubtitles matches in the configured languages.';}catch(error){message=error instanceof Error?error.message:'OpenSubtitles search failed';}finally{externalSubtitleLoading=false;}}
  function togglePlayerFocus(){if(libraryWidth===0) libraryWidth=priorLibraryWidth; else {priorLibraryWidth=libraryWidth;libraryWidth=0;}}
  function startResize(event:PointerEvent){if(libraryWidth===0)return;const move=(next:PointerEvent)=>libraryWidth=Math.min(68,Math.max(18,next.clientX/window.innerWidth*100));const stop=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',stop);};window.addEventListener('pointermove',move);window.addEventListener('pointerup',stop);event.preventDefault();}
  function setCapturePoint(kind:'in'|'out'){const value=Math.round((video?.currentTime??0)*1000);if(kind==='in')captureIn=value;else captureOut=value;}
  async function saveCapture(){if(!selected||captureIn===null||captureOut===null||captureOut<=captureIn){message='Set an IN and an OUT after it.';return;}const response=await fetch('/api/captures',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mediaKind:'video',avItemId:selected.id,startTimeMs:captureIn,endTimeMs:captureOut,...(captureLabel.trim()?{label:captureLabel.trim()}:{}),annotations:[]})});const body=await response.json();if(!response.ok){message=body.error?.message??'Capture could not be saved';return;}lastCapture=body.capture;message='Capture saved to WORKSPACE.';}
  async function copyCaptureUrl(){if(!lastCapture)return;const url=new URL(resolve('/share/[token]',{token:lastCapture.shareToken}),window.location.origin).href;await navigator.clipboard.writeText(url);message='Closed capture URL copied.';}
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -->

<svelte:head><title>VIEW · Aby</title><meta name="description" content="Audiovisual mosaic and temporal player." /></svelte:head>

<main class="view" class:playing={Boolean(selected)} class:focus={libraryWidth===0} style={`width:100%;max-width:none;margin:0;padding:0;--library-width:${libraryWidth}vw`}>
  <section class="library">
    <header class="view-toolbar"><div><span>VIEW</span><strong>{filtered.length} / {items.length} FILMS</strong></div><input type="search" bind:value={search} placeholder="SEARCH TITLE · DIRECTOR · COUNTRY · LANGUAGE" aria-label="Search AV catalog" /><select bind:value={kind} aria-label="Kind filter"><option value="all">ALL TYPES</option><option value="film">FILM</option><option value="episode">EPISODE</option><option value="video">VIDEO</option><option value="archive">ARCHIVE</option><option value="personal">PERSONAL</option></select><select bind:value={decade} aria-label="Decade filter"><option value="all">ALL DECADES</option>{#each decades as value (value)}<option value={value}>{value}</option>{/each}</select><select bind:value={country} aria-label="Country filter"><option value="all">ALL COUNTRIES</option>{#each countries as value (value)}<option value={value}>{value}</option>{/each}</select><select bind:value={sort} aria-label="Sort catalog"><option value="title">TITLE</option><option value="year">YEAR</option><option value="recent">RECENT</option></select><button class:active={settingsOpen} onclick={()=>settingsOpen=!settingsOpen} aria-label="Display properties">DISPLAY</button></header>
    {#if settingsOpen}<aside class="display-panel"><header><span>PROPERTIES</span><button onclick={()=>settingsOpen=false}>×</button></header><label><input type="checkbox" bind:checked={showTitle} onchange={persist}/> TITLE</label><label><input type="checkbox" bind:checked={showYear} onchange={persist}/> YEAR</label><label><input type="checkbox" bind:checked={showDirector} onchange={persist}/> DIRECTOR</label><label><input type="checkbox" bind:checked={showKind} onchange={persist}/> TYPE</label><label><input type="checkbox" bind:checked={showCountry} onchange={persist}/> COUNTRY</label><label><input type="checkbox" bind:checked={showLanguages} onchange={persist}/> LANGUAGES</label><label><input type="checkbox" bind:checked={showState} onchange={persist}/> STORAGE STATE</label><h2>SIZE</h2><div>{#each ['small','medium','large'] as size (size)}<button class:active={tileSize===size} onclick={()=>{tileSize=size as TileSize;persist();}}>{size.slice(0,1).toUpperCase()}</button>{/each}</div></aside>{/if}
    {#if loading}<p class="state">…</p>{:else if items.length===0}<div class="empty"><h1>No films committed yet.</h1><p>Source selection and metadata editing now live in INSPECT.</p><a href={resolve('/inspect') + '?media=av'}>OPEN INSPECT · AV</a></div>{:else if filtered.length===0}<p class="state">No films match the current filters.</p>{:else}<div class="mosaic" class:small={tileSize==='small'} class:large={tileSize==='large'}>{#each filtered as item (item.id)}<button class="film" class:active={selected?.id===item.id} onclick={()=>selectItem(item)}><span class="cover">{#if item.posterUrl}<img src={item.posterUrl} alt=""/>{:else}<i>{item.title.slice(0,1)}</i>{/if}<em>{item.kind}</em></span>{#if showTitle||showYear||showDirector||showKind||showCountry||showLanguages||showState}<span class="meta">{#if showTitle}<strong>{item.title}</strong>{/if}{#if showDirector}<small>{item.director??item.treeValue}</small>{/if}{#if showYear}<small>{item.year??'—'}</small>{/if}{#if showKind}<small>{item.kind}</small>{/if}{#if showCountry}<small>{(item.countries?.length?item.countries:[item.country]).filter(Boolean).join(' · ')||'—'}</small>{/if}{#if showLanguages}<small>{item.languages.join(' · ')||'—'}</small>{/if}{#if showState}<small>{item.state}</small>{/if}</span>{/if}</button>{/each}</div>{/if}
  </section>

  {#if selected}
    <div class="divider" role="separator" aria-orientation="vertical" aria-label="Resize mosaic and player" onpointerdown={startResize}></div>
    <section class="player-panel">
      <header>
        <button onclick={closePlayer}>← MOSAIC</button>
        <div><span>{selected.year??'—'} · {selected.kind} · {selected.state}</span><strong>{selected.title}</strong><small>{selected.director??selected.treeValue}</small></div>
        <button onclick={()=>sidebarOpen=!sidebarOpen} class="sidebar-toggle-btn">{sidebarOpen?'HIDE SETTINGS':'SHOW SETTINGS'}</button>
        <button onclick={togglePlayerFocus}>{libraryWidth===0?'SHOW MOSAIC':'PLAYER FOCUS'}</button>
        <a href={resolve('/inspect') + '?media=av'}>INSPECT AV ↗</a>
      </header>
      
      <div class="player-viewport">
        <div class="player-main">
          <div class="screen" style={`--subtitle-size:${subtitleSize}%`}>
            <!-- svelte-ignore a11y_media_has_caption -->
            <video bind:this={video} src={videoUrl} poster={selected.posterUrl} controls playsinline onloadedmetadata={updateAudio} onplay={syncProxy} onpause={syncProxy} onseeking={syncProxy} onratechange={()=>{speed=video?.playbackRate??1;syncProxy();}} onerror={handleVideoError}>
              {#if subtitlesOn&&primarySubtitle!==null}
                {@const primary=subtitleChoices.find((choice)=>choice.key===primarySubtitle)}
                {#if primary}<track kind="subtitles" src={subtitleUrl(primarySubtitle)} srclang={primary.language} label={subtitleLabel(primary)} default />{/if}
              {/if}
              {#if subtitlesOn&&doubleSubtitles&&secondarySubtitle!==null&&secondarySubtitle!==primarySubtitle}
                {@const secondary=subtitleChoices.find((choice)=>choice.key===secondarySubtitle)}
                {#if secondary}<track kind="subtitles" src={subtitleUrl(secondarySubtitle)} srclang={secondary.language} label={subtitleLabel(secondary)} default />{/if}
              {/if}
            </video>
            {#if proxyAudioUrl}<audio bind:this={proxyAudio} src={proxyAudioUrl} oncanplay={syncProxy}></audio>{/if}
          </div>
          <div class="film-info">
            {#if selected.originalTitle}<p><span>ORIGINAL</span>{selected.originalTitle}</p>{/if}
            {#if selected.summary}<p class="summary">{selected.summary}</p>{/if}
            <dl>
              <div><dt>COUNTRIES</dt><dd>{(selected.countries?.length?selected.countries:[selected.country]).filter(Boolean).join(' · ')||'—'}</dd></div>
              <div><dt>LANGUAGES</dt><dd>{selected.languages.join(' · ')||'—'}</dd></div>
              <div><dt>COMPOSER</dt><dd>{selected.composer??'—'}</dd></div>
              <div><dt>TAGS</dt><dd>{selected.tags.join(' · ')||'—'}</dd></div>
              <div><dt>IMDb</dt><dd>{selected.externalIds.imdb??'—'}</dd></div>
              <div><dt>TMDB</dt><dd>{selected.externalIds.tmdb??'—'}</dd></div>
            </dl>
            {#if selected.credits.length}
              <details>
                <summary>CREDITS · {selected.credits.length}</summary>
                <div class="credits">
                  {#each selected.credits as credit (`${credit.role}:${credit.name}:${credit.character??''}`)}
                    <p><strong>{credit.name}</strong><span>{credit.role}{credit.character?` · ${credit.character}`:''}</span></p>
                  {/each}
                </div>
              </details>
            {/if}
          </div>
        </div>

        {#if sidebarOpen}
          <aside class="sidebar-panel">
            <div class="sidebar-controls">
              {#if selected.technicalMetadata.vobParts && selected.technicalMetadata.vobParts.length > 1}
                <div class="vob-parts-picker">
                  <strong>PARTS / SEGMENTS</strong>
                  <div class="parts-grid">
                    {#each selected.technicalMetadata.vobParts as part, index}
                      <button class="part-btn" class:active={activePartIndex === index} onclick={() => loadPart(index)}>
                        Part {index + 1}
                      </button>
                    {/each}
                  </div>
                </div>
              {/if}

              <div class="video-convert">
                <strong>VIDEO</strong>
                <span>{videoDeliveryKind==='web-proxy'?'MP4 · H.264/AAC':sourceVideoFormat(selected)}</span>
                <button class:signal={videoProxy.state==='missing'||videoProxy.state==='failed'} onclick={buildVideoProxy} disabled={videoProxy.state==='running'||videoProxy.state==='ready'}>
                  {videoProxy.state==='ready'?'MP4 READY':videoProxy.state==='running'?`CONVERTING ${Math.round(videoProxy.progress)}%`:'CONVERT MP4'}
                </button>
                {#if videoProxy.speed}<small>{videoProxy.speed}</small>{/if}
              </div>
              
              <div>
                <strong>AUDIO</strong>
                <select bind:value={selectedAudio} onchange={updateAudio} disabled={!audioTracks.length}>
                  {#if !audioTracks.length}<option value={null}>NO TRACK DATA</option>{/if}
                  {#each audioTracks as track (track.index)}
                    <option value={`native:${track.index}`}>{track.language??'und'} · {track.title??track.codec??`track ${track.index}`}{track.channels?` · ${track.channels}ch`:''} · NATIVE</option>
                    {#if audioProxyStates[track.index]==='ready'}
                      <option value={`proxy:${track.index}`}>{track.language??'und'} · OGG STEREO PROXY</option>
                    {/if}
                  {/each}
                </select>
                {#if selectedAudio}
                  <button onclick={buildAudioProxy} disabled={audioProxyStates[Number(selectedAudio.split(':')[1])]==='running'||selectedAudio.startsWith('proxy:')}>
                    {audioProxyStates[Number(selectedAudio.split(':')[1])]==='running'?'BUILDING…':'BUILD STEREO'}
                  </button>
                {/if}
              </div>

              <div>
                <strong>SUBTITLES</strong>
                <button class:active={subtitlesOn} onclick={()=>subtitlesOn=!subtitlesOn}>{subtitlesOn?'ON':'OFF'}</button>
                <select bind:value={primarySubtitle} disabled={!subtitleChoices.length}>
                  <option value={null}>NO TRACK</option>
                  {#each subtitleChoices as track (track.key)}
                    <option value={track.key}>{subtitleLabel(track)}</option>
                  {/each}
                </select>
                <button onclick={()=>loadExternalSubtitles()} disabled={externalSubtitleLoading}>{externalSubtitleLoading?'SEARCHING…':'FIND OTHER'}</button>
              </div>

              <div>
                <strong>DOUBLE</strong>
                <button class:active={doubleSubtitles} onclick={()=>doubleSubtitles=!doubleSubtitles}>{doubleSubtitles?'ON':'OFF'}</button>
                <select bind:value={secondarySubtitle} disabled={!doubleSubtitles||!subtitleChoices.length}>
                  <option value={null}>NO SECOND TRACK</option>
                  {#each subtitleChoices as track (track.key)}
                    <option value={track.key}>{subtitleLabel(track)}</option>
                  {/each}
                </select>
                <label>SIZE <input bind:value={subtitleSize} type="range" min="70" max="180"/></label>
              </div>

              <div>
                <strong>SPEED</strong>
                <select bind:value={speed} onchange={updateSpeed}>
                  {#each [.25,.5,.75,1,1.25,1.5,2] as value (value)}
                    <option value={value}>{value}×</option>
                  {/each}
                </select>
              </div>

              <div class="capture">
                <strong>CAPTURE</strong>
                <button onclick={()=>setCapturePoint('in')}>IN {captureIn===null?'—':formatTime(captureIn)}</button>
                <button onclick={()=>setCapturePoint('out')}>OUT {captureOut===null?'—':formatTime(captureOut)}</button>
                <input bind:value={captureLabel} placeholder="Annotation / label"/>
                <button class="signal" onclick={saveCapture}>SAVE + SHARE</button>
                {#if lastCapture}
                  <a href={resolve('/share/[token]',{token:lastCapture.shareToken})} target="_blank">OPEN URL ↗</a>
                  <button onclick={copyCaptureUrl}>COPY URL</button>
                {/if}
              </div>
            </div>

            <!-- Draggable Amber Console -->
            <div class="debug-console" style={`height:${consoleHeight}px`}>
              <div class="console-resize-bar" onpointerdown={startConsoleResize} role="separator" aria-orientation="horizontal" aria-label="Resize console">
                <span>ABY MONITOR CONSOLE</span>
                <button class="console-clear-btn" onclick={()=>debugLogs=[]}>CLEAR</button>
              </div>
              <div class="console-body">
                <div class="console-logs">
                  {#if debugLogs.length===0}
                    <div class="log-row info"><span class="log-text">Console initialized. No events yet.</span></div>
                  {/if}
                  {#each debugLogs as log, index (index)}
                    <div class={`log-row ${log.type}`}>
                      <span class="log-time">[{log.time}]</span>
                      <span class="log-text">{log.text}</span>
                    </div>
                  {/each}
                </div>
                {#if proposals.length}
                  <div class="console-proposals">
                    <strong>RECOMMENDED ACTIONS:</strong>
                    {#each proposals as proposal (proposal.label)}
                      <div class="proposal-item">
                        <p>{proposal.description}</p>
                        <button class="proposal-action" class:primary={proposal.primary} onclick={proposal.action}>{proposal.label}</button>
                      </div>
                    {/each}
                  </div>
                {/if}
              </div>
            </div>
          </aside>
        {/if}
      </div>
    </section>
  {/if}
  {#if message}<div class="message">{message}</div>{/if}
</main>

<style>
  .view{min-height:calc(100svh - 64px);background:#090a09}.library{position:relative;min-height:calc(100svh - 64px)}.view.playing{display:grid;grid-template-columns:minmax(360px,44vw) minmax(0,1fr)}.playing .library{height:calc(100svh - 64px);overflow:hidden;border-right:1px solid var(--line)}.view-toolbar{position:sticky;z-index:8;top:64px;min-height:58px;padding:8px 12px;display:grid;grid-template-columns:auto minmax(160px,1fr) repeat(5,auto);gap:6px;align-items:center;border-bottom:1px solid var(--line);background:#0d0e0df2;backdrop-filter:blur(16px)}.view-toolbar>div{display:grid;gap:3px;margin-right:8px}.view-toolbar span{color:var(--signal);font:9px ui-monospace,monospace;letter-spacing:.12em}.view-toolbar strong{font:9px ui-monospace,monospace}.view-toolbar input,.view-toolbar select,.view-toolbar button{height:34px;min-width:0;padding:0 9px;border:1px solid #2b2e29;background:#151714;color:#dfe2da;font:8px ui-monospace,monospace}.view-toolbar button.active{border-color:var(--signal);color:var(--signal)}.mosaic{height:calc(100svh - 122px);box-sizing:border-box;padding:2px 2px 150px;display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));align-content:start;gap:2px;overflow:auto}.mosaic.small{grid-template-columns:repeat(auto-fill,minmax(120px,1fr))}.mosaic.large{grid-template-columns:repeat(auto-fill,minmax(290px,1fr))}.film{min-width:0;padding:0;border:0;background:#111210;color:#fff;text-align:left}.film.active{box-shadow:inset 0 0 0 2px var(--signal)}.cover{position:relative;aspect-ratio:2/3;display:grid;place-items:center;overflow:hidden;background:#20231d}.cover img{width:100%;height:100%;object-fit:cover}.cover i{color:var(--signal);font:52px Georgia,serif}.cover em{position:absolute;right:6px;bottom:6px;padding:4px 6px;background:#090a09d9;color:var(--signal);font:7px ui-monospace,monospace;text-transform:uppercase}.meta{min-height:58px;padding:9px;display:grid;align-content:start;gap:3px}.meta strong,.meta small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.meta strong{font-size:11px;font-weight:500}.meta small{color:var(--muted);font:8px ui-monospace,monospace}.display-panel{position:fixed;z-index:20;top:122px;right:0;width:280px;box-sizing:border-box;padding:18px 22px 28px;background:#151714f7;border-left:1px solid var(--line);border-bottom:1px solid var(--line);backdrop-filter:blur(18px)}.playing .display-panel{right:56vw}.display-panel header{display:flex;justify-content:space-between;align-items:center}.display-panel header span,.display-panel h2{color:var(--muted);font:9px ui-monospace,monospace;letter-spacing:.12em}.display-panel header button{border:0;background:transparent;color:#fff;font-size:18px}.display-panel label{min-height:36px;display:flex;align-items:center;gap:10px;border-bottom:1px solid var(--line);font:9px ui-monospace,monospace}.display-panel input{accent-color:var(--signal)}.display-panel h2{margin:24px 0 10px}.display-panel>div{display:grid;grid-template-columns:repeat(3,1fr);gap:2px}.display-panel>div button{height:36px;border:0;background:#20231d;color:var(--muted)}.display-panel>div button.active{background:var(--signal);color:#0b0c0b}.player-panel{position:sticky;top:64px;height:calc(100svh - 64px);display:grid;grid-template-rows:auto minmax(0,1fr);overflow:hidden;background:#050605}.player-panel>header{min-height:66px;padding:8px 14px;display:grid;grid-template-columns:auto 1fr auto;gap:14px;align-items:center;border-bottom:1px solid var(--line);background:#10110f}.player-panel>header button,.player-panel>header a{border:0;background:transparent;color:var(--signal);font:8px ui-monospace,monospace}.player-panel>header>div{display:grid;gap:3px}.player-panel>header span,.player-panel>header small{color:var(--muted);font:8px ui-monospace,monospace}.player-panel>header strong{font:16px Georgia,serif}.screen{min-height:0;display:grid;place-items:center;background:#000}.screen video{width:100%;height:100%;object-fit:contain}.film-info{padding:14px 18px;overflow:auto;background:#0d0e0d}.film-info>p{margin:0 0 10px}.film-info>p span{margin-right:8px;color:var(--signal);font:8px ui-monospace,monospace}.film-info .summary{color:#c3c6bf;font-size:11px;line-height:1.55}.film-info dl{margin:14px 0;display:flex;flex-direction:column;gap:8px}.film-info dl>div{display:grid;grid-template-columns:85px 1fr;align-items:baseline;border-bottom:1px solid #1a1c18;padding-bottom:6px}.film-info dt{color:var(--muted);font:7px ui-monospace,monospace;text-transform:uppercase;letter-spacing:.05em}.film-info dd{margin:0;font:9px ui-monospace,monospace;color:#dfe2da}.film-info details summary{color:var(--signal);font:8px ui-monospace,monospace}.credits{max-height:160px;overflow:auto}.film-info details[open]{flex:1;min-height:0;display:flex;flex-direction:column}.film-info details[open] .credits{flex:1;min-height:0;max-height:none;overflow-y:auto}.credits p{margin:0;padding:6px 0;display:flex;flex-direction:column;gap:2px;border-bottom:1px solid var(--line);font:8px ui-monospace,monospace}.credits p span{color:var(--muted)}.state{padding:24px;color:var(--muted);font:10px ui-monospace,monospace}.empty{min-height:calc(100svh - 122px);display:grid;place-content:center;text-align:center}.empty h1{font:34px Georgia,serif}.empty p{color:var(--muted)}.empty a{color:var(--signal);font:10px ui-monospace,monospace}.message{position:fixed;z-index:30;left:18px;bottom:76px;max-width:min(640px,calc(100vw - 36px));padding:10px 12px;background:#111310f2;border-left:3px solid var(--signal);font:10px ui-monospace,monospace}
  @media(max-width:1100px){.view.playing{grid-template-columns:340px 1fr}.view-toolbar{grid-template-columns:auto 1fr auto}.view-toolbar select:nth-of-type(n+2){display:none}.playing .display-panel{right:calc(100vw - 340px)}}@media(max-width:760px){.view.playing{display:block}.playing .library{display:none}.player-panel{position:relative;top:0;height:calc(100svh - 64px)}.view-toolbar{top:64px;grid-template-columns:auto 1fr auto}.view-toolbar select{display:none}.mosaic{grid-template-columns:repeat(auto-fill,minmax(140px,1fr))}.display-panel,.playing .display-panel{right:0}}
  .view.playing{grid-template-columns:var(--library-width) 6px minmax(0,1fr)}.library{display:grid;grid-template-rows:minmax(0,1fr) auto;min-width:0}.view-toolbar{order:2;position:sticky;top:auto;bottom:0;border-top:1px solid var(--line);border-bottom:0}.mosaic,.state,.empty{order:1;min-height:0}.mosaic{height:auto;padding-bottom:20px}.divider{grid-column:2;position:relative;z-index:12;cursor:col-resize;background:#151714;border-left:1px solid #30332d;border-right:1px solid #30332d}.divider:hover{background:var(--signal)}.player-panel{grid-column:3;height:calc(100dvh - 64px);grid-template-rows:auto minmax(0,1fr)}.view.focus{grid-template-columns:0 0 minmax(0,1fr)}.focus .library,.focus .divider{display:none}.player-panel>header{grid-template-columns:auto minmax(0,1fr) auto auto auto}.player-main{min-width:0;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) clamp(260px,28%,390px);overflow:hidden}.screen{min-width:0;min-height:0;overflow:hidden}.screen video{display:block;max-width:100%;max-height:100%;width:100%;height:100%;object-fit:contain}.film-info{min-width:0;min-height:0;display:flex;flex-direction:column;padding:12px 14px;overflow:auto;border-left:1px solid var(--line)}.film-info dd{line-height:1.35}.video-convert span,.video-convert small{color:var(--muted);font:8px ui-monospace,monospace}.video-convert small{color:var(--signal)}.screen audio{display:none}.screen video::cue{font-size:var(--subtitle-size);background:#000b;color:#fff}
  
  .player-viewport {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    min-height: 0;
    overflow: hidden;
  }
  .sidebar-panel {
    width: 320px;
    border-left: 1px solid var(--line);
    background: #0d0e0d;
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    overflow: hidden;
  }
  .sidebar-controls {
    overflow-y: auto;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .sidebar-controls>div {
    padding-bottom: 16px;
    border-bottom: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: flex-start;
  }
  .sidebar-controls strong {
    width: 100%;
    color: var(--muted);
    font: 8px ui-monospace, monospace;
    letter-spacing: .08em;
    text-transform: uppercase;
  }
  .sidebar-controls button, .sidebar-controls select, .sidebar-controls input {
    height: 28px;
    width: 100%;
    box-sizing: border-box;
    border: 1px solid #343730;
    background: #171916;
    color: #dfe2da;
    font: 8px ui-monospace, monospace;
    padding: 0 8px;
  }
  .sidebar-controls button.active, .sidebar-controls .signal {
    border-color: var(--signal);
    color: var(--signal);
  }
  .sidebar-controls label {
    font: 8px ui-monospace, monospace;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
  }
  .sidebar-controls label input {
    height: auto;
    width: auto;
    accent-color: var(--signal);
  }
  .sidebar-controls .capture {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sidebar-controls .capture button {
    width: 100%;
  }
  .sidebar-controls .capture input {
    width: 100%;
    padding: 0 8px;
    box-sizing: border-box;
  }
  .sidebar-controls .capture a {
    color: var(--signal);
    font: 8px ui-monospace, monospace;
    white-space: nowrap;
  }

  .vob-parts-picker {
    padding-bottom: 16px;
    border-bottom: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }
  .parts-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    width: 100%;
  }
  .parts-grid button {
    height: 28px;
    font: 8px ui-monospace, monospace;
    cursor: pointer;
    border: 1px solid #343730;
    background: #171916;
    color: #dfe2da;
    display: grid;
    place-items: center;
    padding: 0;
  }
  .parts-grid button.active {
    border-color: var(--signal);
    color: var(--signal);
    background: #20231d;
  }

  .debug-console {
    background: #000;
    border-top: 1px solid var(--line);
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    overflow: hidden;
    color: #ffb000;
    font-family: ui-monospace, SFMono-Regular, monospace;
  }
  .console-resize-bar {
    height: 22px;
    padding: 0 10px;
    background: #111;
    border-bottom: 1px solid #222;
    cursor: ns-resize;
    display: flex;
    justify-content: space-between;
    align-items: center;
    user-select: none;
  }
  .console-resize-bar span {
    font: 8px ui-monospace, monospace;
    color: #ffb000;
    letter-spacing: .08em;
  }
  .console-clear-btn {
    height: 14px;
    border: 0;
    background: transparent;
    color: #ff5555;
    font: 7px ui-monospace, monospace;
    cursor: pointer;
    padding: 0;
  }
  .console-clear-btn:hover {
    color: #ff9999;
  }
  .console-body {
    padding: 8px;
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    gap: 8px;
    min-height: 0;
  }
  .console-logs {
    overflow-y: auto;
    font-size: 9px;
    line-height: 1.4;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .log-row {
    word-break: break-all;
  }
  .log-time {
    color: #888;
    margin-right: 6px;
  }
  .log-row.error .log-text {
    color: #ff5555;
  }
  .log-row.warn .log-text {
    color: #ffaa00;
  }
  .log-row.success .log-text {
    color: #c8ff52;
  }
  .console-proposals {
    border-top: 1px solid #222;
    padding-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .console-proposals strong {
    font-size: 8px;
    color: #ffaa00;
    letter-spacing: .08em;
  }
  .proposal-item {
    background: #111;
    border: 1px solid #222;
    padding: 6px 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .proposal-item p {
    margin: 0;
    font-size: 8px;
    line-height: 1.35;
    color: #aaa;
  }
  .proposal-action {
    height: 20px;
    border: 1px solid #ffaa00;
    background: transparent;
    color: #ffaa00;
    font: 8px ui-monospace, monospace;
    cursor: pointer;
    align-self: flex-start;
  }
  .proposal-action:hover {
    background: #ffaa00;
    color: #000;
  }
  .proposal-action.primary {
    border-color: #c8ff52;
    color: #c8ff52;
  }
  .proposal-action.primary:hover {
    background: #c8ff52;
    color: #000;
  }
  .sidebar-toggle-btn {
    border: 1px solid #343730 !important;
    background: #171916 !important;
    color: #dfe2da !important;
  }

  @media(max-width:1250px){.view.playing{grid-template-columns:340px 5px minmax(0,1fr)}.player-main{grid-template-columns:minmax(0,1fr) minmax(240px,34%)}.player-panel>header{grid-template-columns:auto 1fr auto}.player-panel>header a{display:none}}
  @media(max-height:760px) and (min-width:761px){.player-panel{grid-template-rows:auto minmax(0,1fr)}.film-info .summary,.film-info details{display:none}}
  @media(max-width:760px){
    .divider{display:none}
    .player-panel{grid-column:1;height:calc(100dvh - 64px)}
    .library{display:block}
    .view-toolbar{position:sticky;top:64px;bottom:auto}
    .player-main{grid-template-columns:1fr;grid-template-rows:minmax(0,1fr) minmax(80px,20dvh)}
    .film-info{border-left:0;border-top:1px solid var(--line)}
    .player-viewport {
      grid-template-columns: 1fr;
      grid-template-rows: minmax(0, 1fr) auto;
    }
    .sidebar-panel {
      width: 100%;
      border-left: 0;
      border-top: 1px solid var(--line);
      height: auto;
      max-height: 40dvh;
    }
  }
</style>
