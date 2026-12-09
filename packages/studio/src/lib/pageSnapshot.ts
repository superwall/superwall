export type PageSnapshot = {
  html: string;
  scrollTop: number;
};

const rulesOf = (sheet: CSSStyleSheet): string | undefined => {
  try {
    return Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n");
  } catch {
    return undefined;
  }
};

const escapeAttribute = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

export const snapshotPage = (
  frame: HTMLIFrameElement | null | undefined,
): PageSnapshot | undefined => {
  let doc: Document | null | undefined;
  try {
    doc = frame?.contentDocument;
  } catch {
    return undefined;
  }
  if (!doc?.documentElement || !doc.body) return undefined;
  const styles = Array.from(doc.styleSheets, (sheet) => {
    const rules = rulesOf(sheet);
    if (rules !== undefined) return `<style>${rules}</style>`;
    return sheet.href ? `<link rel="stylesheet" href="${escapeAttribute(sheet.href)}">` : "";
  }).join("");
  const root = doc.documentElement.cloneNode(true) as HTMLElement;
  for (const element of root.querySelectorAll(
    'script, style, link[rel="stylesheet"], link[rel="modulepreload"], iframe',
  )) {
    element.remove();
  }
  const head = root.querySelector("head");
  const base = `<base href="${escapeAttribute(doc.baseURI)}">`;
  if (head) head.insertAdjacentHTML("afterbegin", `${base}${styles}`);
  return {
    html: `<!doctype html>${root.outerHTML}`,
    scrollTop: doc.scrollingElement?.scrollTop ?? 0,
  };
};
