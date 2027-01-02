// Remembers the last interface state so Aby reopens where the user left it.
// Fresh installs (no saved state) default to the Gallery view grouped by folder.

export type SavedRoute = '/player' | '/view' | '/analysis' | '/workspace' | '/gallery' | '/storage' | '/inspect';
export type SavedCatalogView = 'list' | 'gallery';
export type SavedCatalogMode = 'album' | 'work' | 'creator' | 'folder' | 'tag';
export type SavedDrawerMode = 'minimized' | 'strip' | 'half' | 'full';

export interface InterfaceState {
  route?: SavedRoute;
  catalogView?: SavedCatalogView;
  catalogMode?: SavedCatalogMode;
  drawerMode?: SavedDrawerMode;
  activeFolder?: string | null;
  filterOpen?: boolean;
  folderTreeOpen?: boolean;
  viewIndex?: number;
}

export const INTERFACE_STATE_KEY = 'aby.interface-state';
export const LAUNCH_PARAM = 'launch';

const ROUTES: SavedRoute[] = ['/player', '/view', '/analysis', '/workspace', '/gallery', '/storage', '/inspect'];
const VIEWS: SavedCatalogView[] = ['list', 'gallery'];
const MODES: SavedCatalogMode[] = ['album', 'work', 'creator', 'folder', 'tag'];
const DRAWERS: SavedDrawerMode[] = ['minimized', 'strip', 'half', 'full'];

export const DEFAULT_INTERFACE_STATE: Required<Pick<InterfaceState, 'route' | 'catalogView' | 'catalogMode' | 'drawerMode'>> = {
  route: '/player',
  catalogView: 'gallery',
  catalogMode: 'folder',
  drawerMode: 'full'
};

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

/** Returns the validated saved state, or null when nothing usable is stored. */
export function readInterfaceState(): InterfaceState | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(INTERFACE_STATE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const src = parsed as Record<string, unknown>;
    const state: InterfaceState = {};
    const route = pick(src.route, ROUTES);
    if (route) state.route = route;
    const view = pick(src.catalogView, VIEWS);
    if (view) state.catalogView = view;
    const mode = pick(src.catalogMode, MODES);
    if (mode) state.catalogMode = mode;
    const drawer = pick(src.drawerMode, DRAWERS);
    if (drawer) state.drawerMode = drawer;
    if (src.activeFolder === null) state.activeFolder = null;
    else if (typeof src.activeFolder === 'string' && src.activeFolder.length <= 1000) state.activeFolder = src.activeFolder;
    if (typeof src.filterOpen === 'boolean') state.filterOpen = src.filterOpen;
    if (typeof src.folderTreeOpen === 'boolean') state.folderTreeOpen = src.folderTreeOpen;
    if (typeof src.viewIndex === 'number' && Number.isInteger(src.viewIndex) && src.viewIndex >= 0 && src.viewIndex <= 2) {
      state.viewIndex = src.viewIndex;
    }
    return state;
  } catch {
    return null;
  }
}

export function saveInterfaceState(patch: InterfaceState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const current = readInterfaceState() ?? {};
    localStorage.setItem(INTERFACE_STATE_KEY, JSON.stringify({ ...current, ...patch }));
  } catch {
    // Persistence is optional (private mode, quota).
  }
}

export function savableRoute(pathname: string): SavedRoute | null {
  const hit = ROUTES.find((route) => pathname === route || pathname.startsWith(route + '/'));
  return hit ?? null;
}
