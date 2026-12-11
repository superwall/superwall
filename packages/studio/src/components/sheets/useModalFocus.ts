import * as React from "react";

const locks = new WeakMap<Element, number>();

const lock = (frame: Element) => {
  locks.set(frame, (locks.get(frame) ?? 0) + 1);
  frame.setAttribute("inert", "");
};

const unlock = (frame: Element) => {
  const left = (locks.get(frame) ?? 1) - 1;
  if (left > 0) {
    locks.set(frame, left);
    return;
  }
  locks.delete(frame);
  frame.removeAttribute("inert");
};

export const useModalFocus = (root: React.RefObject<HTMLElement | null>) => {
  React.useEffect(() => {
    const node = root.current;
    if (!node) return undefined;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let scope = node.parentElement;
    while (scope && scope.querySelectorAll("iframe").length === 0) scope = scope.parentElement;
    const frames = Array.from(scope?.querySelectorAll("iframe") ?? []);
    for (const frame of frames) lock(frame);
    node.focus({ preventScroll: true });
    return () => {
      for (const frame of frames) unlock(frame);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [root]);
};
