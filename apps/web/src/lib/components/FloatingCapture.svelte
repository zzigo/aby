<script lang="ts">
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import type { Capture } from '@zztt/aby-domain';

  let { capture, busy, oncapture, onlabel, oncopy }: {
    capture: Capture | null;
    busy: boolean;
    oncapture: () => Promise<void>;
    onlabel: (label: string) => Promise<void>;
    oncopy: () => Promise<void>;
  } = $props();
  let position = $state<{ x: number; y: number } | null>(null);
  let dragging = $state(false);
  let editorOpen = $state(false);
  let label = $state('');
  let saving = $state(false);
  let feedback = $state('');
  let button: HTMLButtonElement;
  let holdTimer: ReturnType<typeof setTimeout>;
  let gesture: { id: number; x: number; y: number; left: number; top: number; held: boolean; moved: boolean } | null = null;

  $effect(() => {
    if (capture?.id) {
      label = capture.label ?? '';
      editorOpen = true;
      feedback = '';
    } else editorOpen = false;
  });

  function clampPosition(x: number, y: number) {
    return {
      x: Math.max(12, Math.min(window.innerWidth - 84, x)),
      y: Math.max(76, Math.min(window.innerHeight - 224, y))
    };
  }

  function start(event: PointerEvent) {
    if (event.button !== 0 || busy) return;
    const rect = button.getBoundingClientRect();
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, held: false, moved: false };
    button.setPointerCapture(event.pointerId);
    holdTimer = setTimeout(() => {
      if (!gesture) return;
      gesture.held = true;
      dragging = true;
      navigator.vibrate?.(10);
    }, 280);
  }

  function move(event: PointerEvent) {
    if (!gesture || gesture.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (Math.hypot(dx, dy) > 8) {
      gesture.moved = true;
      gesture.held = true;
      dragging = true;
      clearTimeout(holdTimer);
    }
    if (gesture.held && gesture.moved) position = clampPosition(gesture.left + dx, gesture.top + dy);
  }

  function finish(event: PointerEvent, cancelled = false) {
    if (!gesture || gesture.id !== event.pointerId) return;
    clearTimeout(holdTimer);
    const shouldCapture = !cancelled && !gesture.held && !gesture.moved;
    gesture = null;
    dragging = false;
    if (button.hasPointerCapture(event.pointerId)) button.releasePointerCapture(event.pointerId);
    if (position) {
      try { localStorage.setItem('aby.capture-position', JSON.stringify({ x: position.x / window.innerWidth, y: position.y / window.innerHeight })); } catch { /* Position persistence is optional. */ }
    }
    if (shouldCapture) void oncapture();
  }

  async function saveLabel(event: SubmitEvent) {
    event.preventDefault();
    saving = true;
    feedback = '';
    try {
      await onlabel(label);
      editorOpen = false;
    } catch (error) {
      feedback = error instanceof Error ? error.message : 'Label could not be saved';
    } finally { saving = false; }
  }

  onMount(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('aby.capture-position') ?? 'null');
      if (stored && Number.isFinite(stored.x) && Number.isFinite(stored.y)) position = clampPosition(stored.x * window.innerWidth, stored.y * window.innerHeight);
    } catch { /* Use the default position. */ }
    const resize = () => { if (position) position = clampPosition(position.x, position.y); };
    window.addEventListener('resize', resize);
    return () => { clearTimeout(holdTimer); window.removeEventListener('resize', resize); };
  });
</script>

<button
  bind:this={button}
  class="capture-button"
  class:dragging
  style={position ? `left:${position.x}px;top:${position.y}px;right:auto;bottom:auto` : ''}
  disabled={busy}
  onpointerdown={start}
  onpointermove={move}
  onpointerup={(event) => finish(event)}
  onpointercancel={(event) => finish(event, true)}
  onlostpointercapture={(event) => finish(event, true)}
  onclick={(event) => { if (event.detail === 0) void oncapture(); }}
  oncontextmenu={(event) => event.preventDefault()}
  ontouchstart={(event) => event.stopPropagation()}
  ontouchend={(event) => event.stopPropagation()}
  aria-label="Capture the last five seconds"
  title="Click to capture · Press and hold to drag"
>{busy ? 'SAVE' : dragging ? 'MOVE' : 'CAPTURE'}</button>

{#if capture && editorOpen}
  <section class="capture-editor" aria-label="Saved capture" ontouchstart={(event) => event.stopPropagation()} ontouchend={(event) => event.stopPropagation()}>
    <header><span>CAPTURE SAVED</span><button onclick={() => editorOpen = false} aria-label="Close capture details">×</button></header>
    <form onsubmit={saveLabel}>
      <label for="capture-label">Label <small>optional</small></label>
      <input id="capture-label" bind:value={label} maxlength="500" placeholder="Add a label…" />
      <div class="actions"><button type="submit" disabled={saving}>{saving ? 'SAVING…' : 'SAVE LABEL'}</button><button type="button" onclick={() => editorOpen = false}>DONE</button></div>
    </form>
    <nav aria-label="Audio capture share actions"><a href={resolve('/share/[token]', { token: capture.shareToken })} target="_blank" rel="noreferrer">OPEN URL ↗</a><button onclick={oncopy}>COPY URL</button></nav>
    {#if feedback}<p role="alert">{feedback}</p>{/if}
  </section>
{/if}

<style>
  .capture-button{position:fixed;z-index:21;right:24px;bottom:calc(150px + env(safe-area-inset-bottom));width:72px;height:72px;padding:0;display:grid;place-items:center;border:2px solid var(--line);border-radius:50%;background:#171817e6;color:var(--signal);box-shadow:0 8px 32px #0007;backdrop-filter:blur(8px);font:700 11px/1 ui-monospace,monospace;cursor:grab;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:none;transition:background .15s,border-color .15s}
  .capture-button:hover{transform:none}.capture-button.dragging{border-color:var(--signal);background:var(--signal);color:#101110;cursor:grabbing}.capture-button:disabled{cursor:wait}
  .capture-editor{position:fixed;z-index:22;right:14px;bottom:calc(232px + env(safe-area-inset-bottom));width:min(280px,calc(100vw - 28px));padding:14px;border:1px solid var(--line);background:#141613f5;box-shadow:0 8px 32px #0008;backdrop-filter:blur(12px);font:10px ui-monospace,monospace}
  header{display:flex;align-items:center;justify-content:space-between;color:var(--signal);margin-bottom:12px}header button{padding:0;width:30px;height:30px;font-size:20px}
  button{border:1px solid var(--line);background:transparent;color:var(--signal);font:inherit;min-height:36px;padding:0 9px}label{font:10px ui-monospace,monospace;margin:0}small{color:var(--muted);text-transform:none}input{margin:8px 0 10px;width:100%;font:12px ui-monospace,monospace}.actions{display:flex;gap:6px}
  nav{display:flex;gap:12px;align-items:center;margin-top:12px;font:9px ui-monospace,monospace}nav a{color:var(--signal)}p{color:#ff8e78}
  @media(max-width:600px){.capture-button{right:14px}}
</style>
