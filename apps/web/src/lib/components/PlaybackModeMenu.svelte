<script lang="ts">
  import { onMount } from 'svelte';
  import { playbackMode, type PlaybackMode } from '$lib/player';

  const modes: { value: PlaybackMode; label: string; icon: string }[] = [
    { value: 'continuous', label: 'Continuous album', icon: 'M4 6h12M4 12h9M4 18h6m7-6 4 4-4 4m-4-4h8' },
    { value: 'loop-track', label: 'Loop track', icon: 'M19 8a8 8 0 1 0 1 7M19 3v5h-5M11 9h1v7' },
    { value: 'random', label: 'Random catalog', icon: 'M3 6h3l12 12h3m-4-4 4 4-4 4M3 18h3L18 6h3m-4-4 4 4-4 4' }
  ];
  const current = $derived(modes.find((mode) => mode.value === $playbackMode) ?? modes[0]!);
  let menu: HTMLElement;

  function select(mode: PlaybackMode) {
    playbackMode.set(mode);
    try { localStorage.setItem('aby.playback-mode', mode); } catch { /* Keep the selected mode for this session. */ }
    menu.hidePopover();
  }

  onMount(() => {
    try {
      const stored = localStorage.getItem('aby.playback-mode');
      if (modes.some((mode) => mode.value === stored)) playbackMode.set(stored as PlaybackMode);
    } catch { /* Storage can be disabled. */ }
  });
</script>

<button class="mode-toggle" popovertarget="playback-mode-menu" aria-label={`Playback mode: ${current.label}`} title={`Playback mode: ${current.label}`}>
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d={current.icon} /></svg>
</button>
<div bind:this={menu} id="playback-mode-menu" popover="auto" role="group" aria-label="Playback mode" class="mode-menu">
  {#each modes as mode (mode.value)}
    <button onclick={() => select(mode.value)} aria-pressed={$playbackMode === mode.value}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={mode.icon} /></svg><span>{mode.label}</span>
    </button>
  {/each}
</div>

<style>
  .mode-toggle{padding:0;width:24px;height:24px;flex-shrink:0;display:grid;place-items:center;border:1px solid var(--line);background:transparent;color:var(--signal)}
  svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
  .mode-menu{position:fixed;inset:56px 4vw auto auto;margin:0;padding:6px;min-width:200px;border:1px solid var(--line);background:var(--surface);color:#e9e9e4;box-shadow:0 12px 40px #0008}
  .mode-menu button{width:100%;min-height:44px;display:flex;align-items:center;gap:12px;padding:8px 12px;border:0;background:transparent;color:var(--muted);text-transform:none;letter-spacing:normal;font:11px ui-monospace,monospace;text-align:left}
  .mode-menu button[aria-pressed="true"]{color:var(--signal);background:#c6ff520a}.mode-menu button:hover{background:#ffffff08;transform:none}
</style>
