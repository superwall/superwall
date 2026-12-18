import { describe, expect, it } from "vitest";
import { deviceById } from "../../src/lib/devices";
import { duoSafeAreaHost, insetRect } from "../../src/lib/duoSafeArea";

const closed = deviceById("iphone-duo-closed");
const open = deviceById("iphone-duo-open");
const fill = {
  status: "read",
  mode: "fill",
  background: { light: "#0d0f12", dark: "#222222" },
} as const;

describe("duoSafeAreaHost", () => {
  it("fills the strip with the paywall's background for the scheme shown", () => {
    expect(duoSafeAreaHost(fill, closed, false, false, "light")).toEqual({
      status: "inset",
      box: { mode: "fill", insets: { top: 0, right: 84, bottom: 34, left: 0 }, strip: "#0d0f12" },
    });
    expect(duoSafeAreaHost(fill, closed, false, false, "dark")).toMatchObject({
      box: { strip: "#222222" },
    });
  });

  it("falls back as the editor does when the background is missing", () => {
    expect(
      duoSafeAreaHost({ status: "read", mode: "fill" }, closed, false, false, "light"),
    ).toMatchObject({ box: { strip: "#fff" } });
    expect(
      duoSafeAreaHost({ status: "read", mode: "fill" }, closed, false, false, "dark"),
    ).toMatchObject({ box: { strip: "#000" } });
    expect(
      duoSafeAreaHost(
        { status: "read", mode: "fill", background: { light: "#123456" } },
        closed,
        false,
        false,
        "dark",
      ),
    ).toMatchObject({ box: { strip: "#123456" } });
  });

  it("paints BLACK's strip black in both schemes", () => {
    for (const theme of ["light", "dark"] as const) {
      expect(duoSafeAreaHost({ ...fill, mode: "black" }, open, true, false, theme)).toMatchObject({
        box: { mode: "black", strip: "#000", insets: { right: 84, top: 0 } },
      });
    }
  });

  it("leaves everything else alone", () => {
    expect(duoSafeAreaHost(fill, deviceById("iphone-17"), false, false, "light")).toBeUndefined();
    expect(duoSafeAreaHost(fill, deviceById("pixel-10"), false, false, "light")).toBeUndefined();
    expect(duoSafeAreaHost(fill, closed, false, true, "light")).toBeUndefined();
    expect(duoSafeAreaHost(undefined, closed, false, false, "light")).toBeUndefined();
    expect(
      duoSafeAreaHost({ status: "read", mode: "manual" }, closed, false, false, "light"),
    ).toBeUndefined();
    expect(duoSafeAreaHost({ status: "read" }, closed, false, false, "light")).toBeUndefined();
  });

  it("reports an unreadable setting only where it would matter", () => {
    const unreadable = { status: "unreadable", reason: "HTTP 503" } as const;
    expect(duoSafeAreaHost(unreadable, closed, false, false, "light")).toEqual({
      status: "unreadable",
      notice: {
        text: "Couldn’t read the iPhone Duo safe area",
        detail: "This pane may not match the editor on the iPhone Duo: HTTP 503",
      },
    });
    expect(
      duoSafeAreaHost(unreadable, deviceById("iphone-17"), false, false, "light"),
    ).toBeUndefined();
  });
});

describe("insetRect", () => {
  it("sizes the box as the editor does, keeping the bottom full-bleed", () => {
    expect(
      insetRect(
        { mode: "fill", insets: { top: 82, right: 0, bottom: 34, left: 0 }, strip: "#fff" },
        { width: 669, height: 951 },
      ),
    ).toEqual({ top: 82, left: 0, width: 669, height: 869, radius: "0" });
  });

  it("rounds only the corners that meet an inset for BLACK", () => {
    expect(
      insetRect(
        { mode: "black", insets: { top: 82, right: 0, bottom: 34, left: 0 }, strip: "#000" },
        { width: 669, height: 951 },
      ).radius,
    ).toBe("20px 20px 0 0");
    expect(
      insetRect(
        { mode: "black", insets: { top: 0, right: 0, bottom: 34, left: 30 }, strip: "#000" },
        { width: 400, height: 600 },
      ),
    ).toEqual({ top: 0, left: 30, width: 370, height: 600, radius: "20px 0 0 20px" });
  });
});
