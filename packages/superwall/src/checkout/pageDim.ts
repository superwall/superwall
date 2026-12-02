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
type Layer = { element: HTMLElement; alpha: number; level: number; frame?: number };
type Root = { base: Rgb; saved: readonly (readonly [HTMLElement, string, string])[] };

const EASE: Curve = [0.25, 0.1, 0.25, 1];
const WHITE: Rgb = [255, 255, 255];
const RGB = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/;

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

const over = (under: Rgb, node: Element): Rgb => {
  const match = RGB.exec(getComputedStyle(node).backgroundColor);
  if (match === null) return under;
  const alpha = Number(match[4] ?? 1);
  const mix = (at: 0 | 1 | 2) => under[at] + (Number(match[at + 1]) - under[at]) * alpha;
  return [mix(0), mix(1), mix(2)];
};

const holdRoot = (): Root => {
  const nodes = [document.documentElement, document.body];
  return {
    base: nodes.reduce(over, WHITE),
    saved: nodes.map(
      (node) =>
        [
          node,
          node.style.getPropertyValue("background-color"),
          node.style.getPropertyPriority("background-color"),
        ] as const,
    ),
  };
};

const paint = () => {
  let light = 1;
  for (const layer of layers) {
    const alpha = layer.alpha * layer.level;
    layer.element.style.backgroundColor = `rgb(0 0 0 / ${alpha})`;
    light *= 1 - alpha;
  }
  if (light === 1) {
    for (const [node, value, priority] of root?.saved ?? []) {
      node.style.setProperty("background-color", value, priority);
    }
    root = undefined;
    return;
  }
  root ??= holdRoot();
  const color = `rgb(${root.base.map((channel) => Math.round(channel * light)).join(" ")})`;
  for (const [node] of root.saved) node.style.setProperty("background-color", color, "important");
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
