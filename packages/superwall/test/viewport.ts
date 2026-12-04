import { vi } from "vitest";

export type Viewport = { width: number; height: number };

export const PORTRAIT_PHONE: Viewport = { width: 402, height: 874 };
export const LANDSCAPE_PHONE: Viewport = { width: 874, height: 402 };
export const SHORT_PORTRAIT_DRAWER: Viewport = { width: 402, height: 393 };

const FEATURE = /^\((orientation|min-width):\s*([a-z]+|\d+px)\)$/;

export const matchesMedia = (mediaText: string, { width, height }: Viewport): boolean =>
  mediaText.split(/\s+and\s+/).every((condition) => {
    const [, feature, value] = FEATURE.exec(condition.trim()) ?? [];
    if (feature === "orientation") return value === (width > height ? "landscape" : "portrait");
    if (feature === "min-width") return width >= Number.parseFloat(value!);
    return false;
  });

export const stubViewport = (initial: Viewport) => {
  let viewport = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    get matches() {
      return matchesMedia(query, viewport);
    },
    addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    listeners,
    resize: (next: Viewport) => {
      viewport = next;
      for (const listener of listeners) listener();
    },
  };
};
