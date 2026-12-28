import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

const assignStylesLikeBrowsers = () => {
  const proto = window.CSSStyleDeclaration.prototype;
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(proto))) {
    const property = key
      .replace(/^webkit(?=[A-Z])/, "-webkit")
      .replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    if (!descriptor.enumerable || !descriptor.set || !(property in proto)) continue;
    Object.defineProperty(proto, key, {
      ...descriptor,
      set(this: CSSStyleDeclaration, value: string | null) {
        this.setProperty(property, value);
      },
    });
  }
};

if (typeof window !== "undefined") assignStylesLikeBrowsers();

afterEach(() => {
  if (typeof window === "undefined") return;
  cleanup();
  window.history.replaceState({}, "", "/");
});
