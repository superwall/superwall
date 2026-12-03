import { act, renderHook } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it } from "vitest";
import { SuperwallProvider } from "../../src";
import {
  localResourceUrl,
  parseLocalResourceIds,
  useLocalResource,
  useLocalResources,
} from "../../src/hooks/useLocalResources";
import { createHost, flush, renderWithProvider, testConfig } from "../helpers";

const resources = async (device: Record<string, unknown>) => {
  const { result } = renderWithProvider(() => useLocalResources(), { host: { device } });
  await flush();
  return result.current;
};

describe("useLocalResources", () => {
  it("resolves ids the app registered to swlocal:// and everything else to the fallback", async () => {
    const local = await resources({ localResourceIds: "hero-video,logo" });

    expect(local.ids).toEqual(["hero-video", "logo"]);
    expect(local.has("logo")).toBe(true);
    expect(local.has("missing")).toBe(false);
    expect(local.resolve("hero-video", "https://cdn/hero.mp4")).toBe("swlocal://hero-video");
    expect(local.resolve("missing", "https://cdn/missing.mp4")).toBe("https://cdn/missing.mp4");
  });

  it("is the fallback wherever the host reports no ids — web, older SDKs, the studio after it strips a sampled device's ids", async () => {
    for (const device of [{}, { localResourceIds: "" }, { localResourceIds: undefined }]) {
      const local = await resources(device);
      expect(local.ids).toEqual([]);
      expect(local.resolve("hero-video", "bundled.mp4")).toBe("bundled.mp4");
    }
  });

  it("tolerates the SDK's spacing and stray commas", () => {
    expect(parseLocalResourceIds(" hero , , logo,")).toEqual(["hero", "logo"]);
    expect(parseLocalResourceIds(undefined)).toEqual([]);
    expect(localResourceUrl("hero")).toBe("swlocal://hero");
  });

  it("encodes ids so the whole id reaches the SDK as the URL host", () => {
    expect(localResourceUrl("hero video")).toBe("swlocal://hero%20video");
    expect(localResourceUrl("promo/v2")).toBe("swlocal://promo%2Fv2");
    expect(new URL(localResourceUrl("promo/v2")).host).toBe("promo%2Fv2");
    expect(localResourceUrl("hero-video_2.mp4")).toBe("swlocal://hero-video_2.mp4");
  });

  it("switches to swlocal:// when the SDK reports ids after the first render", async () => {
    const { transport, host } = createHost({ device: {} });
    const { result } = renderHook(() => useLocalResource("logo", "/logo.png"), {
      wrapper: ({ children }: React.PropsWithChildren) => (
        <SuperwallProvider config={testConfig} transport={transport}>
          {children}
        </SuperwallProvider>
      ),
    });
    await flush();
    expect(result.current).toBe("/logo.png");

    act(() => host.update({ device: { localResourceIds: "logo" } }));
    await flush();
    expect(result.current).toBe("swlocal://logo");
  });
});

describe("useLocalResource", () => {
  it("is the one-liner form of resolve", async () => {
    const { result } = renderWithProvider(() => useLocalResource("logo", "/logo.png"), {
      host: { device: { localResourceIds: "logo" } },
    });
    await flush();
    expect(result.current).toBe("swlocal://logo");

    const missing = renderWithProvider(() => useLocalResource("logo", "/logo.png"), {
      host: { device: {} },
    });
    await flush();
    expect(missing.result.current).toBe("/logo.png");
  });
});
