import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPageDim, pinToViewport, type PageDim } from "../../src/checkout/pageDim";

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

  it.each(["currentcolor", "color(made-up 1 0 0)"])(
    "looks past a root colour it cannot read: %s",
    (unreadable) => {
      html.style.backgroundColor = "rgb(200, 200, 200)";
      const read = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((node) =>
        node === body ? { ...read(node), backgroundColor: unreadable } : read(node),
      );
      const { dim } = dimOn(0.5);

      dim.fade(1, 0);

      expect(root()[0]).toBe("rgb(100, 100, 100)");
      vi.restoreAllMocks();
    },
  );

  it("dims a dark OKLCH page from its own colour, not from white", () => {
    body.style.backgroundColor = "oklch(0.2 0.05 260)";
    const { dim } = dimOn(0.2575);

    dim.fade(1, 0);

    expect(root()).toEqual(["rgb(6, 16, 33)", "rgb(6, 16, 33)"]);
  });

  it("dims a Display P3 body over a clear document element from the body's colour", () => {
    body.style.backgroundColor = "color(display-p3 1 0 0)";
    const { dim } = dimOn(0.2575);

    dim.fade(1, 0);

    expect(root()).toEqual(["rgb(189, 0, 0)", "rgb(189, 0, 0)"]);
  });

  it.each([
    ["color(srgb 0.2 0.4 0.6)", "rgb(26, 51, 77)"],
    ["color(srgb-linear 0.2 0.4 0.6)", "rgb(62, 85, 102)"],
    ["color(display-p3 0.01 0.5 0.9)", "rgb(0, 65, 119)"],
    ["color(a98-rgb 0.2 0.4 0.6)", "rgb(0, 51, 78)"],
    ["color(prophoto-rgb 0.2 0.4 0.6)", "rgb(0, 65, 88)"],
    ["color(prophoto-rgb 0.01 0.02 0.03)", "rgb(0, 2, 3)"],
    ["color(rec2020 0.2 0.4 0.6)", "rgb(0, 60, 84)"],
    ["color(rec2020 0.02 0.04 0.06)", "rgb(2, 12, 16)"],
    ["color(xyz 0.2 0.4 0.6)", "rgb(0, 100, 99)"],
    ["color(xyz-d65 0.2 0.4 0.6)", "rgb(0, 100, 99)"],
    ["color(xyz-d50 0.2 0.4 0.6)", "rgb(0, 101, 113)"],
    ["lab(29.2345 39.3825 20.0664)", "rgb(63, 18, 20)"],
    ["lab(5 2 -3)", "rgb(9, 8, 11)"],
    ["lch(52.2345 72.2 56.2)", "rgb(99, 46, 3)"],
    ["oklab(0.21 0.006 -0.03)", "rgb(11, 11, 19)"],
    ["oklch(0.145 0 0)", "rgb(5, 5, 5)"],
    ["oklch(0.7 0.15 150 / 0.5)", "rgb(83, 110, 90)"],
    ["oklch(none 0.1 none)", "rgb(0, 0, 0)"],
  ])("reads %s as the sRGB colour the browser shows", (background, dimmed) => {
    body.style.backgroundColor = background;
    const { dim } = dimOn(0.5);

    dim.fade(1, 0);

    expect(root()).toEqual([dimmed, dimmed]);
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

  it("blends from a background the page sets while the dim is up, and gives that one back", async () => {
    html.style.backgroundColor = "rgb(255, 255, 255)";
    const { dim } = dimOn(0.4);
    dim.fade(1, 0);
    expect(root()[0]).toBe("rgb(153, 153, 153)");

    html.style.backgroundColor = "rgb(20, 20, 20)";
    await Promise.resolve();

    expect(root()).toEqual(["rgb(12, 12, 12)", "rgb(12, 12, 12)"]);
    expect(priority()).toEqual(["important", "important"]);

    dim.fade(0, 0);

    expect(root()).toEqual(["rgb(20, 20, 20)", ""]);
    expect(priority()).toEqual(["", ""]);
  });

  it("gives back a background set in the same turn the dim clears", () => {
    html.style.backgroundColor = "rgb(255, 255, 255)";
    body.style.setProperty("background-color", "rgb(255, 255, 255)", "important");
    const { dim } = dimOn(0.4);
    dim.fade(1, 0);

    html.style.setProperty("background-color", "rgb(20, 20, 20)", "important");
    body.style.backgroundColor = "";
    dim.fade(0, 0);

    expect(root()).toEqual(["rgb(20, 20, 20)", ""]);
    expect(priority()).toEqual(["important", ""]);
  });

  it("blends the next frame from a background set since the last one", () => {
    html.style.backgroundColor = "rgb(255, 255, 255)";
    const { dim } = dimOn(0.5);
    dim.fade(1, 0);

    html.style.backgroundColor = "rgb(20, 20, 20)";
    dim.fade(0.5, 0);

    expect(root()).toEqual(["rgb(15, 15, 15)", "rgb(15, 15, 15)"]);
  });

  it("follows a root colour that a class turns dark while the dim is up", async () => {
    const sheet = document.createElement("style");
    sheet.textContent = "html.dark { background-color: rgb(20, 20, 20); }";
    document.head.append(sheet);
    body.style.backgroundColor = "rgba(0, 0, 0, 0)";
    const { dim } = dimOn(0.5);
    dim.fade(1, 0);
    expect(root()[0]).toBe("rgb(128, 128, 128)");

    html.classList.add("dark");
    await Promise.resolve();

    expect(root()).toEqual(["rgb(10, 10, 10)", "rgb(10, 10, 10)"]);

    dim.fade(0, 0);
    expect(root()).toEqual(["", "rgba(0, 0, 0, 0)"]);
    html.classList.remove("dark");
    sheet.remove();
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

  it("holds transition: none on the root while dimmed and restores page transitions", async () => {
    html.style.setProperty("transition", "background-color 600ms", "important");
    body.style.transition = "color 200ms";
    const { dim } = dimOn(0.5);

    dim.fade(1, 0);
    expect(html.style.getPropertyValue("transition")).toBe("none");
    expect(html.style.getPropertyPriority("transition")).toBe("important");
    expect(body.style.getPropertyValue("transition")).toBe("none");
    expect(body.style.getPropertyPriority("transition")).toBe("important");

    body.style.transition = "opacity 150ms";
    await Promise.resolve();
    expect(body.style.getPropertyValue("transition")).toBe("none");

    dim.fade(0, 0);
    expect(html.style.getPropertyValue("transition")).toBe("background-color 600ms");
    expect(html.style.getPropertyPriority("transition")).toBe("important");
    expect(body.style.getPropertyValue("transition")).toBe("opacity 150ms");
    expect(body.style.getPropertyPriority("transition")).toBe("");
  });
});

const restoreWindow = (key: "innerWidth" | "innerHeight" | "scrollX" | "scrollY", value: number) =>
  Object.defineProperty(window, key, { configurable: true, value });

describe("pinToViewport", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    restoreWindow("innerWidth", 1024);
    restoreWindow("innerHeight", 768);
    restoreWindow("scrollX", 0);
    restoreWindow("scrollY", 0);
  });

  it("pins to clamped scroll coordinates when the containing block is the initial viewport", () => {
    const node = document.createElement("div");
    body.append(node);
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(2400);
    vi.spyOn(document.documentElement, "scrollWidth", "get").mockReturnValue(1200);
    restoreWindow("innerWidth", 400);
    restoreWindow("innerHeight", 800);
    restoreWindow("scrollY", 900);
    restoreWindow("scrollX", 50);

    const vv = new EventTarget();
    Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });

    const unpin = pinToViewport(node);
    expect(node.style.top).toBe("740px");
    expect(node.style.left).toBe("50px");
    expect(node.style.right).toBe("auto");
    expect(node.style.bottom).toBe("auto");
    expect(node.style.width).toBe("400px");
    expect(node.style.height).toBe("1120px");
    expect(node.style.getPropertyValue("--sw-pin-top")).toBe("160px");
    expect(node.style.getPropertyValue("--sw-pin-bottom")).toBe("160px");

    restoreWindow("scrollY", 2000);
    window.dispatchEvent(new Event("scroll"));
    expect(node.style.top).toBe("1440px");
    expect(node.style.height).toBe("960px");
    expect(node.style.getPropertyValue("--sw-pin-top")).toBe("160px");
    expect(node.style.getPropertyValue("--sw-pin-bottom")).toBe("0px");

    restoreWindow("scrollY", -40);
    restoreWindow("innerHeight", 850);
    vv.dispatchEvent(new Event("resize"));
    expect(node.style.top).toBe("0px");
    expect(node.style.height).toBe("1010px");
    expect(node.style.getPropertyValue("--sw-pin-top")).toBe("0px");
    expect(node.style.getPropertyValue("--sw-pin-bottom")).toBe("160px");

    unpin();
    expect(node.style.top).toBe("");
    expect(node.style.left).toBe("");
    expect(node.style.right).toBe("");
    expect(node.style.bottom).toBe("");
    expect(node.style.width).toBe("");
    expect(node.style.height).toBe("");
    expect(node.style.getPropertyValue("--sw-pin-top")).toBe("");
    expect(node.style.getPropertyValue("--sw-pin-bottom")).toBe("");
    Object.defineProperty(window, "visualViewport", { configurable: true, value: undefined });
  });

  it("treats a static body offsetParent as the initial viewport and aligns inside positioned ancestors", () => {
    const node = document.createElement("div");
    body.append(node);
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(2000);
    vi.spyOn(document.documentElement, "scrollWidth", "get").mockReturnValue(400);
    restoreWindow("innerWidth", 400);
    restoreWindow("innerHeight", 800);
    restoreWindow("scrollY", 500);

    Object.defineProperty(node, "offsetParent", { configurable: true, get: () => body });
    const unpinDefault = pinToViewport(node);
    expect(node.style.top).toBe("340px");
    expect(node.style.getPropertyValue("--sw-pin-top")).toBe("160px");
    unpinDefault();

    body.style.position = "static";
    const unpinStatic = pinToViewport(node);
    expect(node.style.top).toBe("340px");
    unpinStatic();

    body.style.position = "relative";
    vi.spyOn(body, "scrollHeight", "get").mockReturnValue(2000);
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue({
      top: -492,
      left: -8,
      right: 392,
      bottom: 1508,
      width: 400,
      height: 2000,
      x: -8,
      y: -492,
      toJSON: () => ({}),
    });
    vi.spyOn(body, "clientTop", "get").mockReturnValue(2);
    vi.spyOn(body, "clientLeft", "get").mockReturnValue(1);
    const unpinRelBody = pinToViewport(node);
    expect(node.style.top).toBe("330px");
    expect(node.style.left).toBe("7px");
    expect(node.style.height).toBe("1120px");
    unpinRelBody();
    body.style.position = "";

    const wrapper = document.createElement("div");
    wrapper.style.position = "relative";
    body.append(wrapper);
    wrapper.append(node);
    Object.defineProperty(node, "offsetParent", { configurable: true, get: () => wrapper });
    vi.spyOn(wrapper, "scrollHeight", "get").mockReturnValue(2000);
    vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue({
      top: -300,
      left: 0,
      right: 400,
      bottom: 1700,
      width: 400,
      height: 2000,
      x: 0,
      y: -300,
      toJSON: () => ({}),
    });
    const unpinWrapper = pinToViewport(node);
    expect(node.style.top).toBe("140px");
    expect(node.style.left).toBe("0px");
    expect(node.style.height).toBe("1120px");
    unpinWrapper();
  });
});
