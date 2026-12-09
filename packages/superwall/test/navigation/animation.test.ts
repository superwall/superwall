import { afterEach, describe, expect, it, vi } from "vitest";
import { freeze, remainingAnimationMs, stillness, thaw } from "../../src/navigation/animation";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

const styled = (style: Partial<CSSStyleDeclaration>, animations = 1) => {
  const element = document.createElement("div");
  Object.assign(element, {
    getAnimations: () => Array.from({ length: animations }, () => ({})),
  });
  vi.stubGlobal(
    "getComputedStyle",
    () =>
      ({
        animationName: "none",
        animationDuration: "0s",
        animationDelay: "0s",
        transform: "none",
        filter: "none",
        opacity: "1",
        ...style,
      }) as CSSStyleDeclaration,
  );
  return element;
};

const running = (...timings: Array<{ endTime?: number; currentTime?: number | null }>) => {
  const element = document.createElement("div");
  Object.assign(element, {
    getAnimations: () =>
      timings.map(({ endTime, currentTime = 0 }) => ({
        currentTime,
        effect: endTime === undefined ? null : { getComputedTiming: () => ({ endTime }) },
      })),
  });
  return element;
};

describe("remainingAnimationMs", () => {
  it("takes the longest time left across every layer's animations", () => {
    const container = document.createElement("div");
    container.append(running({ endTime: 350, currentTime: 16 }));
    container.append(running({ endTime: 200 }, { endTime: 900, currentTime: 100 }));
    expect(remainingAnimationMs(container)).toBe(800);
  });

  it("counts an animation that has not started yet from its beginning", () => {
    const container = document.createElement("div");
    container.append(running({ endTime: 420, currentTime: null }));
    expect(remainingAnimationMs(container)).toBe(420);
  });

  it("is zero once every animation has run to its end", () => {
    const container = document.createElement("div");
    container.append(running({ endTime: 350, currentTime: 400 }, {}));
    expect(remainingAnimationMs(container)).toBe(0);
  });

  it("is unknown when nothing animates, the API is missing, or there is no container", () => {
    const quiet = document.createElement("div");
    quiet.append(running());
    expect(remainingAnimationMs(quiet)).toBeUndefined();

    const old = document.createElement("div");
    old.append(document.createElement("div"));
    expect(remainingAnimationMs(old)).toBeUndefined();

    expect(remainingAnimationMs(null)).toBeUndefined();
  });
});

describe("freeze and thaw", () => {
  it("records where a running layer sits, then clears it", () => {
    const container = document.createElement("div");
    const child = styled({
      transform: "matrix(1, 0, 0, 1, 40, 0)",
      filter: "blur(2px)",
      opacity: "0.5",
    });
    container.append(child);

    freeze(container);
    expect(child.style.getPropertyValue("--sw-from-transform")).toBe("matrix(1, 0, 0, 1, 40, 0)");
    expect(child.style.getPropertyValue("--sw-from-filter")).toBe("blur(2px)");
    expect(child.style.getPropertyValue("--sw-from-opacity")).toBe("0.5");

    thaw(container);
    expect(child.style.getPropertyValue("--sw-from-transform")).toBe("");
  });

  it("clears a layer that is not animating instead of pinning it", () => {
    const container = document.createElement("div");
    const child = styled({ transform: "none" }, 0);
    child.style.setProperty("--sw-from-opacity", "0.2");
    container.append(child);

    freeze(container);
    expect(child.style.getPropertyValue("--sw-from-opacity")).toBe("");
  });

  it("clears a layer whose element cannot report animations", () => {
    const container = document.createElement("div");
    const child = document.createElement("div");
    child.style.setProperty("--sw-from-opacity", "0.2");
    Object.assign(child, { getAnimations: undefined });
    container.append(child);

    freeze(container);
    expect(child.style.getPropertyValue("--sw-from-opacity")).toBe("");
  });

  it("records where the push dim overlay sits, so going back picks it up mid-fade", () => {
    const container = document.createElement("div");
    const child = document.createElement("div");
    Object.assign(child, { getAnimations: () => [{}] });
    container.append(child);
    vi.stubGlobal("getComputedStyle", (_element: Element, pseudo?: string) => {
      if (pseudo === "::before") {
        return {
          content: '""',
          transform: "matrix(1, 0, 0, 1, -78, 0)",
          opacity: "0.015",
        } as CSSStyleDeclaration;
      }
      if (pseudo === "::after") {
        return {
          content: '""',
          transform: "matrix(1, 0, 0, 1, -78, 0)",
          opacity: "1",
        } as CSSStyleDeclaration;
      }
      return { transform: "none", filter: "none", opacity: "1" } as CSSStyleDeclaration;
    });

    freeze(container);
    expect(container.style.getPropertyValue("--sw-dim-from-transform")).toBe(
      "matrix(1, 0, 0, 1, -78, 0)",
    );
    expect(container.style.getPropertyValue("--sw-dim-from-opacity")).toBe("0.015");
    expect(container.style.getPropertyValue("--sw-shadow-from-transform")).toBe(
      "matrix(1, 0, 0, 1, -78, 0)",
    );

    thaw(container);
    expect(container.style.getPropertyValue("--sw-shadow-from-transform")).toBe("");
    expect(container.style.getPropertyValue("--sw-dim-from-transform")).toBe("");
    expect(container.style.getPropertyValue("--sw-dim-from-opacity")).toBe("");
  });

  it("clears the dim overlay's position when no push is dimming", () => {
    const container = document.createElement("div");
    container.append(styled({ content: "none" }));
    container.style.setProperty("--sw-dim-from-opacity", "0.05");
    container.style.setProperty("--sw-shadow-from-transform", "none");

    freeze(container);
    expect(container.style.getPropertyValue("--sw-dim-from-opacity")).toBe("");
    expect(container.style.getPropertyValue("--sw-shadow-from-transform")).toBe("");
  });

  it("leaves computed style alone when nothing is moving", () => {
    const container = document.createElement("div");
    container.append(styled({}, 0));
    container.style.setProperty("--sw-dim-from-opacity", "0.05");
    const read = vi.fn();
    vi.stubGlobal("getComputedStyle", read);

    freeze(container);
    expect(read).not.toHaveBeenCalled();
    expect(container.style.getPropertyValue("--sw-dim-from-opacity")).toBe("");
  });

  it("ignores nodes that are not elements, and a missing container", () => {
    const container = document.createElement("div");
    container.append(document.createComment("held for later"));
    expect(() => {
      freeze(container);
      thaw(container);
      freeze(null);
      thaw(null);
    }).not.toThrow();
  });
});

describe("stillness", () => {
  it("is what the reduced-motion query says, and false where there is no query", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    expect(stillness()).toBe(true);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(stillness()).toBe(false);
    vi.stubGlobal("matchMedia", undefined);
    expect(stillness()).toBe(false);
  });
});
