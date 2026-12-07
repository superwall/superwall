/** The control points of a `cubic-bezier()` timing curve. */
export type Curve = readonly [x1: number, y1: number, x2: number, y2: number];

/**
 * A black dim over the page that Safari's status bar and toolbar follow on every frame.
 *
 * Safari 26 shows the page's root background behind its bars. A `position: fixed` element that
 * covers the screen replaces that with one sampled colour, kept until the element is hidden, so
 * the bars jump while such a dim fades. This dim's element must not be fixed: each frame sets its
 * colour and the background of `<html>` and `<body>` to the same blend, so the page and the bars
 * change together. The page has to paint its own background above `<body>`, as the framework's
 * routes do.
 *
 * The blend is written as sRGB whatever colour space the page's background is in. A background the
 * page sets on either element while the dim is up is kept: the dim blends from it, and clearing
 * the dim gives it back.
 */
export type PageDim = {
  /**
   * Fades to `level`, from 0 (clear) to 1 (the dim's full alpha), over `ms` milliseconds along
   * `curve`. A later fade takes over from where this one stands.
   * @default curve [0.25, 0.1, 0.25, 1]
   */
  fade(level: number, ms: number, curve?: Curve): void;
  /** Clears the dim at once and gives the bars back to the page. */
  remove(): void;
};

type Rgb = readonly [number, number, number];
type Matrix = readonly [Rgb, Rgb, Rgb];
type Convert = (channels: Rgb) => Rgb;
type Layer = { element: HTMLElement; alpha: number; level: number; frame?: number };
type HeldProp = { value: string; priority: string; painted?: string };
type Held = { node: HTMLElement; background: HeldProp; transition: HeldProp };
type Root = { base: Rgb; held: Held[]; watch: MutationObserver };

const EASE: Curve = [0.25, 0.1, 0.25, 1];
const WHITE: Rgb = [255, 255, 255];
const BACKGROUND = "background-color";
const TRANSITION = "transition";
const COLOR = /^(?:color\(([a-z\d-]+) |([a-z]+)\()(.+)\)$/;

// Each takes linear-light channels of its space to linear-light sRGB.
const P3: Matrix = [
  [1.2249402, -0.2249402, 0],
  [-0.042057, 1.042057, 0],
  [-0.0196376, -0.078636, 1.0982736],
];
const A98: Matrix = [
  [1.3983557, -0.3983557, 0],
  [0, 1, 0],
  [0, -0.042929, 1.042929],
];
const PROPHOTO: Matrix = [
  [2.0343808, -0.7276358, -0.3067451],
  [-0.2288257, 1.2317425, -0.0029168],
  [-0.0085588, -0.1532667, 1.1618255],
];
const REC2020: Matrix = [
  [1.660491, -0.5876411, -0.0728499],
  [-0.1245505, 1.1328999, -0.0083494],
  [-0.0181508, -0.1005789, 1.1187297],
];
const XYZ_D50: Matrix = [
  [3.1341359, -1.617386, -0.4906622],
  [-0.9787955, 1.9162544, 0.0334429],
  [0.0719554, -0.2289768, 1.405386],
];
const XYZ_D65: Matrix = [
  [3.2409699, -1.5373832, -0.4986108],
  [-0.9692436, 1.8759675, 0.0415551],
  [0.0556301, -0.203977, 1.0569715],
];
// Oklab to the cube roots of its cone responses, and the responses to linear-light sRGB.
const OKLAB: Matrix = [
  [1, 0.3963377774, 0.2158037573],
  [1, -0.1055613458, -0.0638541728],
  [1, -0.0894841775, -1.291485548],
];
const CONES: Matrix = [
  [4.0767416621, -3.3077115913, 0.2309699292],
  [-1.2684380046, 2.6097574011, -0.3413193965],
  [-0.0041960863, -0.7034186147, 1.707614701],
];

const each = ([a, b, c]: Rgb, to: (value: number) => number): Rgb => [to(a), to(b), to(c)];

const times = (rows: Matrix, [a, b, c]: Rgb): Rgb => {
  const row = ([x, y, z]: Rgb) => x * a + y * b + z * c;
  return [row(rows[0]), row(rows[1]), row(rows[2])];
};

/** A transfer curve that mirrors for the negative channels a wide colour has in a narrower space. */
const mirrored = (curve: (value: number) => number) => (value: number) =>
  Math.sign(value) * curve(Math.abs(value));

const srgbLight = mirrored((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const a98Light = mirrored((v) => v ** (563 / 256));
const prophotoLight = mirrored((v) => (v <= 16 / 512 ? v / 16 : v ** 1.8));
const rec2020Light = mirrored((v) =>
  v < 0.08124285829863151 ? v / 4.5 : ((v + 0.09929682680944) / 1.09929682680944) ** (1 / 0.45),
);

/** Linear-light sRGB as the 0 to 255 that `rgb()` takes. A colour outside sRGB lands outside that range. */
const display = (linear: Rgb): Rgb =>
  each(linear, (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));

const rgbSpace =
  (rows: Matrix, light = (value: number) => value): Convert =>
  (channels) =>
    display(times(rows, each(channels, light)));

const cube = (v: number) => (v ** 3 > 216 / 24389 ? v ** 3 : (116 * v - 16) / (24389 / 27));

const lab: Convert = ([l, a, b]) => {
  const y = (l + 16) / 116;
  return display(
    times(XYZ_D50, [0.9642957 * cube(a / 500 + y), cube(y), 0.8251046 * cube(y - b / 200)]),
  );
};

const oklab: Convert = (channels) =>
  display(
    times(
      CONES,
      each(times(OKLAB, channels), (v) => v ** 3),
    ),
  );

const polar = ([l, chroma, hue]: Rgb): Rgb => [
  l,
  chroma * Math.cos((hue * Math.PI) / 180),
  chroma * Math.sin((hue * Math.PI) / 180),
];

/**
 * The colours `getComputedStyle` reports, by function name or `color()` space, each to the 0 to
 * 255 of `rgb()`. Hex, named, `hsl()` and `hwb()` colours all compute to `rgb()`.
 */
const SPACES: Record<string, Convert | undefined> = {
  rgb: (channels) => channels,
  rgba: (channels) => channels,
  srgb: (channels) => each(channels, (v) => v * 255),
  "srgb-linear": display,
  "display-p3": rgbSpace(P3, srgbLight),
  "a98-rgb": rgbSpace(A98, a98Light),
  "prophoto-rgb": rgbSpace(PROPHOTO, prophotoLight),
  rec2020: rgbSpace(REC2020, rec2020Light),
  xyz: rgbSpace(XYZ_D65),
  "xyz-d65": rgbSpace(XYZ_D65),
  "xyz-d50": rgbSpace(XYZ_D50),
  lab,
  lch: (channels) => lab(polar(channels)),
  oklab,
  oklch: (channels) => oklab(polar(channels)),
};

const layers: Layer[] = [];
let root: Root | undefined;

const bezier = (a: number, b: number, s: number) =>
  3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s;

const curveAt = ([x1, y1, x2, y2]: Curve, x: number): number => {
  let low = 0;
  let high = 1;
  for (let step = 0; step < 24; step++) {
    const middle = (low + high) / 2;
    if (bezier(x1, x2, middle) < x) low = middle;
    else high = middle;
  }
  return bezier(y1, y2, (low + high) / 2);
};

/** `node`'s background over `under`, as the browser composites them. A colour it cannot read counts as clear. */
const over = (under: Rgb, node: Element): Rgb => {
  const match = COLOR.exec(getComputedStyle(node).backgroundColor);
  const convert = match === null ? undefined : SPACES[match[1] ?? match[2]];
  if (match === null || convert === undefined) return under;
  const [a = 0, b = 0, c = 0, alpha = 1] = match[3]
    .split(/[\s,/]+/)
    .map((part) => Number.parseFloat(part) || 0);
  const top = convert([a, b, c]);
  const mix = (at: 0 | 1 | 2) =>
    under[at] + (Math.min(255, Math.max(0, top[at])) - under[at]) * alpha;
  return [mix(0), mix(1), mix(2)];
};

const restoreProp = (node: HTMLElement, name: string, prop: HeldProp) => {
  const value = node.style.getPropertyValue(name);
  const priority = node.style.getPropertyPriority(name);
  if (value !== prop.painted || priority !== "important") {
    prop.value = value;
    prop.priority = priority;
  }
  node.style.setProperty(name, prop.value, prop.priority);
};

const paintProp = (node: HTMLElement, name: string, prop: HeldProp, value: string) => {
  node.style.setProperty(name, value, "important");
  prop.painted = node.style.getPropertyValue(name);
};

/**
 * Puts the page's own root backgrounds back while `transition: none !important` is still active so
 * computed colours resolve at once instead of mid-transition. Pass `releaseTransitions` when the
 * dim is clearing for good.
 */
const release = ({ held }: Root, releaseTransitions: boolean) => {
  for (const entry of held) {
    restoreProp(entry.node, TRANSITION, entry.transition);
    paintProp(entry.node, TRANSITION, entry.transition, "none");
    restoreProp(entry.node, BACKGROUND, entry.background);
  }
  if (releaseTransitions) {
    for (const entry of held) {
      void getComputedStyle(entry.node).backgroundColor;
      restoreProp(entry.node, TRANSITION, entry.transition);
    }
  }
};

/** Paints every layer and the root. `changed` says the page touched the root since the last paint. */
const paint = (changed = false) => {
  let light = 1;
  for (const layer of layers) {
    const alpha = layer.alpha * layer.level;
    layer.element.style.backgroundColor = `rgb(0 0 0 / ${alpha})`;
    light *= 1 - alpha;
  }
  if (light === 1) {
    if (root === undefined) return;
    release(root, true);
    root.watch.disconnect();
    root = undefined;
    return;
  }
  const nodes = [document.documentElement, document.body];
  const fresh = root === undefined;
  root ??= {
    base: WHITE,
    held: nodes.map((node) => ({
      node,
      background: { value: "", priority: "" },
      transition: { value: "", priority: "" },
    })),
    watch: new MutationObserver(() => paint(true)),
  };
  if (fresh) for (const node of nodes) root.watch.observe(node, { attributes: true });
  if (fresh || changed || root.watch.takeRecords().length > 0) {
    release(root, false);
    root.base = nodes.reduce(over, WHITE);
  }
  const color = `rgb(${root.base.map((channel) => Math.round(channel * light)).join(" ")})`;
  for (const entry of root.held) paintProp(entry.node, BACKGROUND, entry.background, color);
  root.watch.takeRecords();
};

const containingBlock = (node: HTMLElement): HTMLElement | null => {
  const parent = node.offsetParent;
  if (!(parent instanceof HTMLElement)) return null;
  if (parent === document.body || parent === document.documentElement) {
    const position = getComputedStyle(parent).position;
    return position === "" || position === "static" ? null : parent;
  }
  return parent;
};

const PIN_BLEED = 160;

/**
 * Keeps a `position: absolute` overlay aligned to the visible viewport when the document scrolls,
 * without turning it `position: fixed`. The overlay bleeds under Safari's translucent status bar
 * and toolbar (clamped to the document bounds so `scrollHeight` never grows), while `--sw-pin-top`
 * and `--sw-pin-bottom` mark the visible viewport inside it for centered HUDs and hints.
 */
export const pinToViewport = (node: HTMLElement): (() => void) => {
  const sync = () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const bleed = Math.max(PIN_BLEED, window.screen.height - height);
    const parent = containingBlock(node);
    let viewTop: number;
    let viewLeft: number;
    let maxTop: number;
    if (parent === null) {
      maxTop = Math.max(0, document.documentElement.scrollHeight - height);
      const maxLeft = Math.max(0, document.documentElement.scrollWidth - width);
      viewTop = Math.min(maxTop, Math.max(0, window.scrollY));
      viewLeft = Math.min(maxLeft, Math.max(0, window.scrollX));
    } else {
      const rect = parent.getBoundingClientRect();
      maxTop = Math.max(0, parent.scrollHeight - height);
      viewTop = -(rect.top + parent.clientTop);
      viewLeft = -(rect.left + parent.clientLeft);
    }
    const bleedTop = Math.min(bleed, Math.max(0, viewTop));
    const bleedBottom = Math.min(bleed, Math.max(0, maxTop - viewTop));
    node.style.top = `${viewTop - bleedTop}px`;
    node.style.left = `${viewLeft}px`;
    node.style.right = "auto";
    node.style.bottom = "auto";
    node.style.width = `${width}px`;
    node.style.height = `${height + bleedTop + bleedBottom}px`;
    node.style.setProperty("--sw-pin-top", `${bleedTop}px`);
    node.style.setProperty("--sw-pin-bottom", `${bleedBottom}px`);
  };
  sync();
  window.addEventListener("scroll", sync, { passive: true });
  window.addEventListener("resize", sync);
  window.visualViewport?.addEventListener("resize", sync);
  return () => {
    window.removeEventListener("scroll", sync);
    window.removeEventListener("resize", sync);
    window.visualViewport?.removeEventListener("resize", sync);
    node.style.top = "";
    node.style.left = "";
    node.style.right = "";
    node.style.bottom = "";
    node.style.width = "";
    node.style.height = "";
    node.style.removeProperty("--sw-pin-top");
    node.style.removeProperty("--sw-pin-bottom");
  };
};

/** Makes `element`, which must cover the page without being `position: fixed`, a {@link PageDim} of `alpha`. */
export const createPageDim = (element: HTMLElement, alpha: number): PageDim => {
  const layer: Layer = { element, alpha, level: 0 };
  layers.push(layer);
  const stop = () => {
    if (layer.frame !== undefined) cancelAnimationFrame(layer.frame);
    layer.frame = undefined;
  };
  return {
    fade: (level, ms, curve = EASE) => {
      stop();
      const from = layer.level;
      const started = performance.now();
      const step = (now: number) => {
        const time = ms > 0 ? Math.min(1, Math.max(0, (now - started) / ms)) : 1;
        layer.level = time === 1 ? level : from + (level - from) * curveAt(curve, time);
        layer.frame = time === 1 ? undefined : requestAnimationFrame(step);
        paint();
      };
      if (ms > 0 && from !== level) layer.frame = requestAnimationFrame(step);
      else step(started + ms);
    },
    remove: () => {
      stop();
      const index = layers.indexOf(layer);
      if (index !== -1) layers.splice(index, 1);
      element.style.backgroundColor = "";
      paint();
    },
  };
};
