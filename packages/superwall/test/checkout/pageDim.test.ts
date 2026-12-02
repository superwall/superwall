import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPageDim, type PageDim } from "../../src/checkout/pageDim";

const html = document.documentElement;
const body = document.body;

const made: PageDim[] = [];
const dimOn = (alpha: number) => {
  const element = document.createElement("div");
  body.append(element);
  const dim = createPageDim(element, alpha);
  made.push(dim);
  return { element, dim };
};

const root = () => [html, body].map((node) => node.style.getPropertyValue("background-color"));
const priority = () =>
  [html, body].map((node) => node.style.getPropertyPriority("background-color"));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const dim of made.splice(0)) dim.remove();
  vi.useRealTimers();
  html.removeAttribute("style");
  body.removeAttribute("style");
  body.replaceChildren();
});

describe("a page dim", () => {
  it("paints its element and the root background with the same blend, at once when asked to", () => {
    body.style.backgroundColor = "rgb(253, 254, 246)";
    const { element, dim } = dimOn(0.4);

    dim.fade(1, 0);

    expect(element.style.backgroundColor).toBe("rgba(0, 0, 0, 0.4)");
    expect(root()).toEqual(["rgb(152, 152, 148)", "rgb(152, 152, 148)"]);
    expect(priority()).toEqual(["important", "important"]);
  });

  it("gives the root back what it had once the dim is clear, priority included", () => {
    html.style.setProperty("background-color", "rgb(1, 2, 3)", "important");
    body.style.backgroundColor = "rgb(253, 254, 246)";
    const { dim } = dimOn(0.4);

    dim.fade(0, 0);
    expect(root()).toEqual(["rgb(1, 2, 3)", "rgb(253, 254, 246)"]);

    dim.fade(1, 0);
    dim.fade(0, 0);

    expect(root()).toEqual(["rgb(1, 2, 3)", "rgb(253, 254, 246)"]);
    expect(priority()).toEqual(["important", ""]);
  });

  it("starts from white when neither root element has a colour it can read", () => {
    const { dim } = dimOn(0.5);

    dim.fade(1, 0);

    expect(root()).toEqual(["rgb(128, 128, 128)", "rgb(128, 128, 128)"]);
  });

  it("looks past a root colour that is not written as rgb", () => {
    html.style.backgroundColor = "rgb(200, 200, 200)";
    const read = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((node) =>
      node === body ? { ...read(node), backgroundColor: "color(display-p3 1 0 0)" } : read(node),
    );
    const { dim } = dimOn(0.5);

    dim.fade(1, 0);

    expect(root()[0]).toBe("rgb(100, 100, 100)");
    vi.restoreAllMocks();
  });

  it("blends a translucent body over the document element, as the browser does", () => {
    html.style.backgroundColor = "rgb(0, 0, 0)";
    body.style.backgroundColor = "rgba(255, 255, 255, 0.5)";
    const { dim } = dimOn(0.5);

    dim.fade(1, 0);

    expect(root()).toEqual(["rgb(64, 64, 64)", "rgb(64, 64, 64)"]);
  });

  it("stacks dims, and keeps the root while any of them is up", () => {
    body.style.backgroundColor = "rgb(200, 200, 200)";
    const sheet = dimOn(0.5).dim;
    const loader = dimOn(0.5).dim;

    sheet.fade(1, 0);
    loader.fade(1, 0);
    expect(root()[0]).toBe("rgb(50, 50, 50)");

    sheet.fade(0, 0);
    expect(root()[0]).toBe("rgb(100, 100, 100)");

    loader.fade(0, 0);
    expect(root()).toEqual(["", "rgb(200, 200, 200)"]);
  });

  it("fades frame by frame along its curve, and a later fade takes over from where it stands", () => {
    body.style.backgroundColor = "rgb(200, 200, 200)";
    const { element, dim } = dimOn(1);

    dim.fade(1, 100, [0, 0, 1, 1]);
    expect(element.style.backgroundColor).toBe("");

    vi.advanceTimersByTime(48);
    const midway = Number(/[\d.]+\)$/.exec(element.style.backgroundColor)?.[0].slice(0, -1));
    expect(midway).toBeGreaterThan(0.3);
    expect(midway).toBeLessThan(0.6);
    const grey = Math.round(200 * (1 - midway));
    expect(root()[0]).toBe(`rgb(${grey}, ${grey}, ${grey})`);

    dim.fade(0, 100);
    vi.advanceTimersByTime(16);
    const leaving = Number(/[\d.]+\)$/.exec(element.style.backgroundColor)?.[0].slice(0, -1));
    expect(leaving).toBeLessThan(midway);
    expect(leaving).toBeGreaterThan(0);

    vi.advanceTimersByTime(200);
    expect(element.style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(root()).toEqual(["", "rgb(200, 200, 200)"]);
  });

  it("lands on its level when the fade's time is up", () => {
    const { element, dim } = dimOn(0.85);

    dim.fade(1, 200);
    vi.advanceTimersByTime(400);

    expect(element.style.backgroundColor).toBe("rgba(0, 0, 0, 0.85)");
  });

  it("clears at once when removed, mid fade and more than once", () => {
    body.style.backgroundColor = "rgb(200, 200, 200)";
    const { element, dim } = dimOn(0.5);

    dim.fade(1, 100);
    vi.advanceTimersByTime(48);
    dim.remove();
    dim.remove();
    vi.advanceTimersByTime(200);

    expect(element.style.backgroundColor).toBe("");
    expect(root()).toEqual(["", "rgb(200, 200, 200)"]);
  });
});
