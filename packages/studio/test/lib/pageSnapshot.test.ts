import { afterEach, describe, expect, it } from "vitest";
import { snapshotPage } from "../../src/lib/pageSnapshot";

const pageWith = (body: string): HTMLIFrameElement => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const doc = frame.contentDocument;
  if (!doc) throw new Error("iframe without a document");
  doc.documentElement.innerHTML = `<head><style>h1 { color: red; }</style><script>window.x = 1</script></head><body>${body}</body>`;
  return frame;
};

afterEach(() => {
  for (const frame of document.querySelectorAll("iframe")) frame.remove();
});

describe("snapshotPage", () => {
  it("copies the page without its scripts or frames, its styles inlined and its links kept relative", () => {
    const frame = pageWith('<h1 id="t">Go Pro</h1><iframe src="https://x.test"></iframe>');
    const page = snapshotPage(frame);
    expect(page?.html.startsWith("<!doctype html><html>")).toBe(true);
    expect(page?.html).toContain('<h1 id="t">Go Pro</h1>');
    expect(page?.html).toContain("<style>h1 { color: red; }</style>");
    expect(page?.html).toContain("<base href=");
    expect(page?.html).not.toContain("<script");
    expect(page?.html).not.toContain("x.test");
    expect(page?.scrollTop).toBe(0);
  });

  it("keeps a stylesheet it may not read as a link", () => {
    const frame = pageWith("<p>Hi</p>");
    const doc = frame.contentDocument as Document;
    const sealed = {
      href: 'https://cdn.test/a.css?x="1"&y',
      get cssRules(): CSSRuleList {
        throw new Error("cross-origin");
      },
    };
    const unnamed = {
      href: null,
      get cssRules(): CSSRuleList {
        throw new Error("cross-origin");
      },
    };
    Object.defineProperty(doc, "styleSheets", { value: [sealed, unnamed] });
    expect(snapshotPage(frame)?.html).toContain(
      '<link rel="stylesheet" href="https://cdn.test/a.css?x=&quot;1&quot;&amp;y">',
    );
  });

  it("copies nothing from a missing, empty or sealed page", () => {
    expect(snapshotPage(undefined)).toBeUndefined();
    expect(snapshotPage(null)).toBeUndefined();
    const sealed = document.createElement("iframe");
    Object.defineProperty(sealed, "contentDocument", {
      get: () => {
        throw new Error("cross-origin");
      },
    });
    expect(snapshotPage(sealed)).toBeUndefined();
    expect(snapshotPage(document.createElement("iframe"))).toBeUndefined();
  });
});
