export const TRANSITION_MS = 350;

export const TRANSITION_CAP = 5000;

export const stillness = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const FROZEN = ["--sw-from-transform", "--sw-from-filter", "--sw-from-opacity"] as const;

const children = (container: HTMLElement | null): HTMLElement[] =>
  [...(container?.children ?? [])].filter((child): child is HTMLElement =>
    Boolean(child instanceof HTMLElement),
  );

const remainingMs = (animation: Animation): number => {
  const end = Number(animation.effect?.getComputedTiming().endTime ?? 0);
  const elapsed = Number(animation.currentTime ?? 0);
  return Math.max(0, end - elapsed);
};

export const remainingAnimationMs = (container: HTMLElement | null): number | undefined => {
  const animations = children(container).flatMap((child) =>
    typeof child.getAnimations === "function" ? child.getAnimations() : [],
  );
  if (animations.length === 0) return undefined;
  return Math.max(...animations.map(remainingMs));
};

const DIM = ["--sw-dim-from-transform", "--sw-dim-from-opacity"] as const;

const freezeDim = (container: HTMLElement): void => {
  const overlay = getComputedStyle(container, "::before");
  if (!overlay.content || overlay.content === "none") {
    for (const property of DIM) container.style.removeProperty(property);
    return;
  }
  container.style.setProperty("--sw-dim-from-transform", overlay.transform);
  container.style.setProperty("--sw-dim-from-opacity", overlay.opacity);
};

export const freeze = (container: HTMLElement | null): void => {
  let moving = false;
  for (const child of children(container)) {
    if (typeof child.getAnimations !== "function" || child.getAnimations().length === 0) {
      for (const property of FROZEN) child.style.removeProperty(property);
      continue;
    }
    moving = true;
    const style = getComputedStyle(child);
    child.style.setProperty("--sw-from-transform", style.transform);
    child.style.setProperty("--sw-from-filter", style.filter);
    child.style.setProperty("--sw-from-opacity", style.opacity);
  }
  if (!container) return;
  if (moving) freezeDim(container);
  else for (const property of DIM) container.style.removeProperty(property);
};

export const thaw = (container: HTMLElement | null): void => {
  for (const property of DIM) container?.style.removeProperty(property);
  for (const child of children(container)) {
    for (const property of FROZEN) child.style.removeProperty(property);
  }
};
