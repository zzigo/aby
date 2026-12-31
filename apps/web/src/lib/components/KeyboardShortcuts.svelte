<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { ANALYSIS_LAYERS } from '$lib/analysis/layers';

  let dialog: HTMLDialogElement;
  let message = $state('');
  const groups = [
    {
      title: 'Navigation (everywhere)',
      shortcuts: [
        ['G', 'Listen · Full-window Gallery'],
        ['L', 'Listen · Catalog List'],
        ['V', 'View · Cinema Gallery'],
        ['W', 'Workspace'],
        ['A', 'Analysis'],
        ['F', 'Focus Filter / Search'],
        ['⌘ + P', 'Global Smart Find'],
        ['Shift + F', 'Toggle fullscreen'],
        ['?', 'Toggle keyboard help']
      ]
    },
    {
      title: 'Listen · Playback & Stage',
      shortcuts: [
        ['Space', 'Play / pause'],
        ['← / →', 'Previous / next track'],
        ['Shift + ← / →', 'Previous / next album'],
        ['T', 'Toggle Tracklist sidebar'],
        ['I', 'Flip cover ↔ Info / Booklet'],
        ['Shift + C', 'Cycle cover finish (Editorial / Vivid / Archive / Raw)'],
        ['C', 'Capture the previous 5 seconds'],
        ['E', 'Edit the selected album'],
        ['Esc', 'Close tracklist / catalog / info']
      ]
    },
    {
      title: 'Catalog & Gallery · Group / Sort / Size',
      shortcuts: [
        ['0 / 1 / 2 / 3 / 4', 'Group by All / Year / Composer / Folder / Tag'],
        ['Shift + 1..7', 'Sort by Recent / Title / Artist / Year / Composer / Collection / Set'],
        ['Shift + R', 'Reverse sort direction (Asc / Desc)'],
        ['Shift + S / M / L / H', 'Gallery tile size Small / Medium / Large / Huge (batea)'],
        ['[ / ]', 'Step Gallery tile size down / up']
      ]
    },
    {
      title: 'View · Cinema Player',
      shortcuts: [
        ['Space', 'Play / pause film'],
        ['0–9', 'Jump to 0%–90% of video duration (YouTube-style)'],
        ['← / →', 'Seek −10 s / +10 s (Shift: ±60 s)'],
        ['F / I / C / S / A', 'Fullscreen / Info / Captions / Subtitles / Audio']
      ]
    },
    {
      title: 'Analysis',
      shortcuts: [
        ['Space', 'Play / pause the selected capture'],
        ['R', 'Start / stop recording'],
        ...ANALYSIS_LAYERS.map((layer) => [layer.hotkey, layer.title]),
        ['0', 'Toggle all layers']
      ]
    }
  ];

  function toggleHelp() {
    if (dialog.open) dialog.close(); else dialog.showModal();
  }

  async function toggleFullscreen() {
    try {
      message = '';
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.fullscreenEnabled) await document.documentElement.requestFullscreen();
      else message = 'Fullscreen is unavailable in this browser.';
    } catch {
      message = 'The browser could not switch fullscreen. Try again.';
    }
  }

  function focusPageFilter() {
    if (page.url.pathname.startsWith('/player')) {
      window.dispatchEvent(new CustomEvent('aby:player-action', { detail: { type: 'filter' } }));
      return;
    }
    const input = document.querySelector<HTMLInputElement>(
      'input[type="search"]:not([disabled]), input[placeholder*="Filter" i]:not([disabled]), input[placeholder*="Search" i]:not([disabled])'
    );
    if (input) {
      input.focus();
      input.select();
    }
  }

  onMount(() => {
    const onKeydown = (event: KeyboardEvent) => {
      if (dialog.open) {
        // Keep page shortcuts inactive while the modal owns keyboard focus.
        event.stopImmediatePropagation();
        if (event.key === 'Escape' || event.key === '?') {
          event.preventDefault();
          dialog.close();
        }
        return;
      }
      const target = event.target;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey
        || (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], dialog[open]')))) return;

      const lower = event.key.toLowerCase();
      if (event.key === '?' || (event.shiftKey && event.code === 'Slash')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        toggleHelp();
        return;
      }
      if (event.shiftKey && lower === 'f') {
        event.preventDefault();
        event.stopImmediatePropagation();
        void toggleFullscreen();
        return;
      }
      if (event.shiftKey) return;

      const inActiveCinema = page.url.pathname.startsWith('/view') && Boolean(document.querySelector('video'));
      if (inActiveCinema) return;

      if (lower === 'g') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (page.url.pathname.startsWith('/player')) {
          window.dispatchEvent(new CustomEvent('aby:player-action', { detail: { type: 'gallery-full' } }));
        } else {
          void goto(`${resolve('/player')}?catalog=gallery&expand=1`);
        }
      } else if (lower === 'l') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (page.url.pathname.startsWith('/player')) {
          window.dispatchEvent(new CustomEvent('aby:player-action', { detail: { type: 'list' } }));
        } else {
          void goto(`${resolve('/player')}?catalog=list`);
        }
      } else if (lower === 'v') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!page.url.pathname.startsWith('/view')) void goto(resolve('/view'));
      } else if (lower === 'w') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!page.url.pathname.startsWith('/workspace')) void goto(resolve('/workspace'));
      } else if (lower === 'a') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!page.url.pathname.startsWith('/analysis')) void goto(resolve('/analysis'));
      } else if (lower === 'f') {
        event.preventDefault();
        event.stopImmediatePropagation();
        focusPageFilter();
      }
    };
    window.addEventListener('keydown', onKeydown, true);
    return () => window.removeEventListener('keydown', onKeydown, true);
  });
</script>

<button class="help-button" onclick={toggleHelp} aria-label="Keyboard shortcuts" aria-haspopup="dialog" title="Keyboard shortcuts · ?">?</button>
<span class="fullscreen-message" role="status">{message}</span>
<dialog bind:this={dialog} aria-labelledby="shortcuts-title">
  <header>
    <div><small>ABY · KEYBOARD</small><h2 id="shortcuts-title">Keyboard shortcuts</h2></div>
    <button class="close" onclick={() => dialog.close()} aria-label="Close keyboard shortcuts">×</button>
  </header>
  <p>Shortcuts apply in the indicated view. Letter shortcuts are inactive while typing. Press ? or Esc to close this help.</p>
  <div class="groups">
    {#each groups as group (group.title)}
      <section>
        <h3>{group.title}</h3>
        <dl>{#each group.shortcuts as [key, description] (key)}<div><dt><kbd>{key}</kbd></dt><dd>{description}</dd></div>{/each}</dl>
      </section>
    {/each}
  </div>
  <p>Press a layer key to run a missing analysis. ⌘ means Command on Mac. Tab / Shift + Tab moves between controls; Enter / Space activates buttons.</p>
</dialog>

<style>
  .help-button{padding:0;width:24px;height:24px;flex-shrink:0;border:1px solid var(--line);background:transparent;color:var(--muted);font:12px ui-monospace,monospace}
  .help-button:hover,.help-button:focus-visible{color:var(--signal);border-color:var(--signal)}
  .fullscreen-message:empty{display:none}.fullscreen-message{position:fixed;bottom:100px;right:20px;padding:12px;background:var(--surface);color:var(--signal);font:12px ui-monospace,monospace}
  dialog{width:min(720px,calc(100vw - 32px));max-height:85dvh;padding:24px;color:#e9e9e4;background:var(--surface);border:1px solid var(--line);box-shadow:0 24px 100px #0009}
  dialog::backdrop{background:#000b;backdrop-filter:blur(6px)}
  header{display:flex;align-items:center;justify-content:space-between;gap:16px}
  small{color:var(--signal);font:10px ui-monospace,monospace;letter-spacing:.12em}
  h2{margin:8px 0;font:28px Georgia,serif}.close{background:transparent;color:var(--muted);font-size:24px;padding:0 10px}
  p{color:var(--muted);font:11px/1.6 ui-monospace,monospace;letter-spacing:normal;text-transform:none}
  .groups{display:grid;grid-template-columns:1fr 1fr;gap:20px 28px}
  h3{margin:10px 0;color:var(--signal);font:10px ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase}
  dl{margin:0}dl div{display:flex;align-items:baseline;gap:12px;padding:7px 0;border:0;border-bottom:1px solid var(--line)}
  dt{flex-shrink:0;font:11px ui-monospace,monospace}dd{margin:0;font:11px/1.5 ui-monospace,monospace}kbd{color:#fff;font:inherit}
  @media(max-width:600px){.groups{grid-template-columns:1fr}dialog{padding:18px}}
</style>
