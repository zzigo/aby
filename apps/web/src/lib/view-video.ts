import { writable } from 'svelte/store';

export interface ViewVideoState {
  element: HTMLVideoElement;
  title: string;
  subtitle: string;
}

/** The video currently open in the VIEW theater, so the bottom bar can control it. */
export const viewVideo = writable<ViewVideoState | null>(null);
