<script lang="ts">
  import '../app.css';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import PersistentPlayer from '$lib/components/PersistentPlayer.svelte';
  import KeyboardShortcuts from '$lib/components/KeyboardShortcuts.svelte';
  import PlaybackModeMenu from '$lib/components/PlaybackModeMenu.svelte';
  import SmartFindModal from '$lib/components/SmartFindModal.svelte';
  import { afterNavigate, goto } from '$app/navigation';
  import { readInterfaceState, saveInterfaceState, savableRoute, LAUNCH_PARAM } from '$lib/interface-state';

  let { data, children } = $props();
  let userMenuOpen = $state(false);

  const initials = $derived.by(() => {
    const src = (data?.user?.name || data?.user?.email || '').trim();
    if (!src) return '';
    const parts = src.split(/[\s@._-]+/).filter(Boolean);
    return (parts.length >= 2 ? parts[0][0] + parts[1][0] : src.slice(0, 2)).toUpperCase();
  });

  // Remember the last route, and on app launch (start_url "/") reopen the last route.
  afterNavigate(({ to }) => {
    if (!to) return;
    const route = savableRoute(to.url.pathname);
    if (!route) return;
    if (route === '/player' && to.url.searchParams.get(LAUNCH_PARAM) === '1') {
      const saved = readInterfaceState();
      const target = saved?.route;
      if (target && target !== '/player') {
        void goto(target, { replaceState: true });
        return;
      }
      const clean = new URL(to.url);
      clean.searchParams.delete(LAUNCH_PARAM);
      void goto(clean.pathname + clean.search + clean.hash, { replaceState: true, noScroll: true, keepFocus: true });
    }
    saveInterfaceState({ route });
  });

  function closeOnWindowClick(event: MouseEvent) {
    if (!userMenuOpen) return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest('.avatar-wrap')) userMenuOpen = false;
  }
</script>

<svelte:window onclick={closeOnWindowClick} />

{#if !page.url.pathname.startsWith('/share/')}
  <header class="site-header">
    <a class="wordmark" href={resolve('/player')} aria-label="Aby home"><span class="brand-mark" aria-hidden="true">𓏌</span>Aby</a>
    <span>Temporal media intelligence</span>
    <nav aria-label="Primary navigation">
      <a class:active={page.url.pathname.startsWith('/player')} href={resolve('/player')}>Listen</a>
      <a class:active={page.url.pathname.startsWith('/view')} href={resolve('/view')}>View</a>
      <a class:active={page.url.pathname.startsWith('/analysis')} href={resolve('/analysis')}>Analysis</a>
      <a class:active={page.url.pathname.startsWith('/workspace')} href={resolve('/workspace')}>Workspace</a>
    </nav>
    <div class="header-tools">
      <button
        type="button"
        class="smart-find-trigger"
        onclick={() => window.dispatchEvent(new Event('aby:open-smart-find'))}
        aria-label="Global smart find (Command+P)"
        title="Smart find (⌘P)"
      >
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <kbd>⌘P</kbd>
      </button>
      <PlaybackModeMenu />
      <KeyboardShortcuts />
      <div class="avatar-wrap">
        {#if data?.user}
          <button
            type="button"
            class="avatar-btn is-signed-in"
            onclick={() => (userMenuOpen = !userMenuOpen)}
            aria-label={data.user.name || data.user.email || 'Account'}
            title={data.user.name || data.user.email || 'Account'}
          >
            {#if data.user.picture}
              <img src={data.user.picture} alt="" />
            {:else}
              <span>{initials || '●'}</span>
            {/if}
          </button>
          {#if userMenuOpen}
            <div class="avatar-menu">
              <div class="avatar-info">
                <strong>{data.user.name || 'Signed in'}</strong>
                {#if data.user.email}<small>{data.user.email}</small>{/if}
              </div>
              <form method="POST" action="/?/signOut">
                <button type="submit" class="avatar-action">Sign out</button>
              </form>
            </div>
          {/if}
        {:else}
          <form method="POST" action="/?/signIn">
            <button type="submit" class="avatar-btn" aria-label="Sign in" title="Sign in">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="8" r="4" />
                <path d="M5 20a7 7 0 0 1 14 0" />
              </svg>
            </button>
          </form>
        {/if}
      </div>
    </div>
  </header>
{/if}

{@render children()}

{#if !page.url.pathname.startsWith('/share/')}<PersistentPlayer /><SmartFindModal />{/if}

<style>
  .avatar-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  .smart-find-trigger {
    height: 28px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(255, 255, 255, 0.04);
    color: var(--muted, #8c8f88);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    font: 10px ui-monospace, monospace;
    transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
  }

  .smart-find-trigger:hover {
    border-color: var(--signal, #c6ff52);
    color: #fff;
    background: rgba(255, 255, 255, 0.08);
  }

  .smart-find-trigger kbd {
    font: 9px ui-monospace, monospace;
    letter-spacing: 0.04em;
  }

  .avatar-btn {
    width: 28px;
    height: 28px;
    padding: 0;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.2);
    background: rgba(255, 255, 255, 0.06);
    color: var(--ink, #e8e6e1);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font: 600 10px/1 ui-monospace, monospace;
    letter-spacing: 0.04em;
    overflow: hidden;
    cursor: pointer;
    transition: border-color 0.15s ease, background 0.15s ease;
  }

  .avatar-btn.is-signed-in {
    border-color: rgba(255, 255, 255, 0.34);
    background: rgba(255, 255, 255, 0.12);
  }

  .avatar-btn:hover {
    border-color: rgba(255, 255, 255, 0.6);
    background: rgba(255, 255, 255, 0.18);
  }

  .avatar-btn img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .avatar-menu {
    position: absolute;
    top: 36px;
    right: 0;
    min-width: 190px;
    padding: 10px;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(14, 15, 14, 0.96);
    backdrop-filter: blur(12px);
    display: flex;
    flex-direction: column;
    gap: 10px;
    z-index: 80;
  }

  .avatar-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .avatar-info strong {
    font-size: 12px;
    font-weight: 500;
    color: #f0eee9;
  }

  .avatar-info small {
    font-size: 11px;
    color: #8c8f88;
    word-break: break-all;
  }

  .avatar-action {
    width: 100%;
    height: 28px;
    border-radius: 5px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: transparent;
    color: #e8e6e1;
    font: 11px ui-monospace, monospace;
    cursor: pointer;
  }

  .avatar-action:hover {
    background: rgba(255, 255, 255, 0.1);
  }
</style>
