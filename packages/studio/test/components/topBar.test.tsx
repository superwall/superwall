import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fitTitle,
  middleTruncate,
  TopBar,
  type TopBarTitle,
} from "../../src/components/chrome/TopBar";
import { StudioHostProvider, type StudioMode } from "../../src/lib/studio-host";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mount = (home: { href: string; navigate: () => void }, mode: StudioMode = "local") =>
  render(
    <StudioHostProvider mode={mode} home={home}>
      <TopBar title="pro" />
    </StudioHostProvider>,
  );

const logo = () => screen.getByRole("link");

describe("the studio's home link", () => {
  it("handles a plain click itself, without leaving the page", () => {
    const navigate = vi.fn();
    mount({ href: "/", navigate });

    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    logo().dispatchEvent(event);

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("points at the host's home, so the browser opens the right page in a new tab", () => {
    // The dashboard's studio lives under /:org/:app/paywalls/:id/studio, where
    // the origin root is not the list the logo goes back to.
    mount({ href: "/3642/52516/paywalls", navigate: () => {} }, "hosted");

    expect(logo().getAttribute("href")).toBe("/3642/52516/paywalls");
  });

  it("follows the device studio home, not the desktop one", () => {
    mount({ href: "/device", navigate: () => {} }, "device");

    expect(logo().getAttribute("href")).toBe("/device");
  });

  for (const [name, init] of [
    ["a middle click", { button: 1 }],
    ["cmd-click", { button: 0, metaKey: true }],
    ["ctrl-click", { button: 0, ctrlKey: true }],
    ["shift-click", { button: 0, shiftKey: true }],
  ] as const) {
    it(`leaves ${name} to the browser`, () => {
      const navigate = vi.fn();
      mount({ href: "/paywalls", navigate });

      // Read the flag once the bar's handler has had it, then stop the event:
      // an un-prevented click on a real href sends jsdom off navigating, which
      // it cannot do and reports asynchronously, after the test has finished.
      let prevented: boolean | undefined;
      document.addEventListener(
        "click",
        (event) => {
          prevented = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      logo().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));

      expect(navigate).not.toHaveBeenCalled();
      expect(prevented).toBe(false);
    });
  }

  it("refuses to render outside a host, rather than guessing at a home", () => {
    expect(() => render(<TopBar title="pro" />)).toThrow(/StudioHostProvider/);
  });
});

const CHAR = 8;
const width = (text: string) => text.length * CHAR;

const hosted = {
  name: "Summer campaign annual plan with a free trial v3",
  label: "v12 · Live",
  slug: "summer-campaign-annual-plan-with-a-free-trial-v3",
};

describe("fitting the title", () => {
  it("shows the whole title while it fits", () => {
    expect(fitTitle(hosted, 2000, width)).toBe(
      "Summer campaign annual plan with a free trial v3 / v12 · Live · summer-campaign-annual-plan-with-a-free-trial-v3",
    );
  });

  it("drops the slug before it touches the name", () => {
    expect(fitTitle(hosted, 61 * CHAR, width)).toBe(
      "Summer campaign annual plan with a free trial v3 / v12 · Live",
    );
  });

  it("cuts the name in the middle, keeping its ends and the whole version label", () => {
    const shown = fitTitle(hosted, 40 * CHAR, width);
    expect(shown).toBe("Summer campai…free trial v3 / v12 · Live");
    expect(shown?.length).toBeLessThanOrEqual(40);
  });

  it("keeps as much of the name as the room allows", () => {
    for (const room of [20, 25, 33, 47, 60]) {
      const shown = fitTitle(hosted, room * CHAR, width);
      expect(shown?.length).toBeLessThanOrEqual(room);
      expect(shown?.length).toBeGreaterThanOrEqual(room - 2);
    }
  });

  it("cuts the paywall name rather than the project when the paywall name is longer", () => {
    const local = {
      name: "zero",
      label: "A very long paywall label for the onboarding flow",
      slug: "onboarding",
    };
    expect(fitTitle(local, 30 * CHAR, width)).toBe("zero / A very long…arding flow");
  });

  it("hides the title only when not even a few characters of the name fit", () => {
    expect(fitTitle(hosted, 19 * CHAR, width)).toBe("Sum…v3 / v12 · Live");
    expect(fitTitle(hosted, 18 * CHAR, width)).toBeUndefined();
    expect(fitTitle({ name: "Short" }, 3 * CHAR, width)).toBeUndefined();
  });

  it("takes a plain string as the name, for hosts that pass one", () => {
    expect(fitTitle({ name: "New paywall" }, 9 * CHAR, width)).toBe("New…wall");
  });

  it("middle-truncates by kept characters", () => {
    expect(middleTruncate("abcdefghij", 5)).toBe("abc…ij");
    expect(middleTruncate("abc", 5)).toBe("abc");
  });
});

let barWidth = 1200;

const mockLayout = () => {
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.tagName === "A" ? 12 : this.classList.contains("ml-auto") ? barWidth - 232 : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.tagName === "A" ? 160 : this.classList.contains("ml-auto") ? 220 : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return width(this.textContent ?? "");
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("ps-4") ? barWidth : 0;
    },
  );
};

const observers: ResizeObserverCallback[] = [];

const mountTitled = (title: string | TopBarTitle) => {
  observers.length = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  mockLayout();
  render(
    <StudioHostProvider mode="local" home={{ href: "/", navigate: () => {} }}>
      <TopBar title={title} actions={<button type="button">Push</button>} />
    </StudioHostProvider>,
  );
};

const resizeTo = async (width: number) => {
  barWidth = width;
  await act(async () => {
    for (const callback of observers) callback([], {} as ResizeObserver);
  });
};

const full = `${hosted.name} / ${hosted.label} · ${hosted.slug}`;

describe("the centred title", () => {
  it("shows the whole title when the bar is wide enough", async () => {
    mountTitled(hosted);
    await resizeTo(2400);
    expect(screen.getByText(full)).toBeTruthy();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("re-fits on resize in both directions, dropping the slug, then cutting the name", async () => {
    mountTitled(hosted);
    // The room is the bar less twice the actions' side: 496px here, 8px a character.
    await resizeTo(1300);
    expect(screen.getByText(`${hosted.name} / ${hosted.label}`)).toBeTruthy();

    await resizeTo(900);
    const cut = screen.getByText(/…/);
    expect(cut.textContent).toMatch(/^Summer .*….*trial v3 \/ v12 · Live$/);
    expect(cut.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText(full).className).toContain("sr-only");

    await resizeTo(2400);
    expect(screen.getByText(full).className).not.toContain("sr-only");
    expect(screen.queryByText(/…/)).toBeNull();
  });

  it("shows the full title on hover once it is shortened", async () => {
    mountTitled(hosted);
    await resizeTo(900);
    await act(async () => {
      screen
        .getByText(/…/)
        .parentElement?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(screen.getByRole("tooltip").textContent).toBe(full);
  });

  it("hides the title and takes it out of the accessibility tree when nothing of the name fits", async () => {
    mountTitled(hosted);
    await resizeTo(600);
    const title = screen.getByText(full);
    expect(title.parentElement?.className).toContain("invisible");
    expect(title.parentElement?.getAttribute("aria-hidden")).toBe("true");

    await resizeTo(2400);
    expect(screen.getByText(full).parentElement?.className).not.toContain("invisible");
  });

  it("leaves the measuring span empty between measurements", async () => {
    mountTitled("New paywall");
    await resizeTo(1200);
    expect(screen.getAllByText("New paywall")).toHaveLength(1);
  });
});
