import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostDelegate } from "@superwall/host";
import {
  createStudioDelegate,
  PaywallToasts,
  useStudioDelegate,
  type ReminderTarget,
} from "../../src/components/PaywallToasts";
import { createPurchaseSheetStore } from "../../src/lib/purchaseSheet";
import { createTeleportTracker } from "../../src/lib/teleport";

const product = { reference: "annual", productId: "pro_5999_year", variables: {} };

// sonner removes a dismissed toast 200ms later from a timer of its own. A test
// that ends inside that window leaves the timer to fire after jsdom is torn
// down ("window is not defined", seen on slow CI runners), so every test ends
// by dismissing its toasts and letting that timer run while the DOM still exists.
afterEach(async () => {
  await act(async () => {
    toast.dismiss();
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
});

const hookSheets = createPurchaseSheetStore();

const mount = () => {
  const delegate: HostDelegate = createStudioDelegate(
    undefined,
    undefined,
    createPurchaseSheetStore(),
  );
  render(<PaywallToasts surfaceKey="a/pro" />);
  return delegate;
};

const settle = () => act(async () => {});

const askFor = async (subject: string): Promise<HTMLElement> => {
  const pills = await screen.findAllByText(subject);
  const toast = pills.at(-1)?.closest("[data-sonner-toast]");
  if (!(toast instanceof HTMLElement)) throw new Error(`no toast asking about ${subject}`);
  return toast;
};

describe("PaywallToasts", () => {
  it("reports what the paywall asked of its host", async () => {
    const delegate = mount();
    await act(async () => {
      delegate.event({ event_name: "close" });
    });

    expect(await screen.findByText("close")).toBeDefined();
  });

  it("names what an action was for", async () => {
    const delegate = mount();
    await act(async () => {
      delegate.event({ event_name: "open_url", url: "https://superwall.com/terms" });
    });

    expect(await screen.findByText("https://superwall.com/terms")).toBeDefined();
  });

  it("says nothing for events a device would not act on", async () => {
    const delegate = mount();
    await act(async () => {
      delegate.event({ event_name: "haptic_feedback", haptic_type: "light" });
    });

    expect(screen.queryByText(/haptic/i)).toBeNull();
  });

  it("opens a purchase in the pane's sheet store instead of a toast", async () => {
    const sheets = createPurchaseSheetStore();
    const delegate = createStudioDelegate(undefined, undefined, sheets);
    render(<PaywallToasts surfaceKey="a/pro" />);
    let outcome: string | undefined;
    await act(async () => {
      Promise.resolve(delegate.purchase(product)).then((value) => {
        outcome = value;
      });
    });

    expect(sheets.getSnapshot()).toMatchObject({ kind: "appStore", product });
    expect(screen.queryByText("annual")).toBeNull();
    expect(screen.queryByRole("button", { name: "Complete" })).toBeNull();

    await act(async () => sheets.settle("failed"));
    expect(outcome).toBe("failed");
  });

  it("tells you when a purchase is abandoned or fails, and leaves a completed one to its alert", async () => {
    const sheets = createPurchaseSheetStore();
    const delegate = createStudioDelegate(undefined, undefined, sheets);
    render(<PaywallToasts surfaceKey="a/pro" />);
    const settle = async (outcome: "completed" | "abandoned" | "failed") => {
      await act(async () => {
        void delegate.purchase(product);
      });
      await act(async () => sheets.settle(outcome));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    };

    await settle("completed");
    expect(screen.queryByText(/purchase (abandoned|failed)/)).toBeNull();

    await settle("abandoned");
    expect(await screen.findByText(/purchase abandoned\./)).toBeTruthy();

    await settle("failed");
    expect(await screen.findByText(/purchase failed\./)).toBeTruthy();
  });

  it("warns when the Stripe payment domains are not set up as a Stripe sheet opens", async () => {
    const sheets = createPurchaseSheetStore(() => ({
      platform: "iOS",
      web: true,
      place: { where: "app", teleported: false },
      paymentDomains: { stripe: "not_configured" },
    }));
    const delegate = createStudioDelegate(undefined, undefined, sheets);
    render(<PaywallToasts surfaceKey="a/pro" />);
    await act(async () => {
      void delegate.purchase({ reference: "annual", productId: "test:price_1", variables: {} });
    });
    expect(await screen.findByText(/no Stripe keys/)).toBeTruthy();
    await act(async () => sheets.settle("completed"));
  });

  it("asks Abandon, Fail or Complete for a Stripe purchase inside an iOS app, which has no sheet", async () => {
    const sheets = createPurchaseSheetStore(() => ({
      platform: "iOS",
      web: false,
      place: { where: "app", teleported: false },
      paymentDomains: { stripe: "not_configured" },
    }));
    const delegate = createStudioDelegate(undefined, undefined, sheets);
    render(<PaywallToasts surfaceKey="a/pro" />);
    let warnedOnTop = false;
    const buy = async (choice: string) => {
      let outcome: string | undefined;
      await act(async () => {
        void Promise.resolve(
          delegate.purchase({ reference: "annual", productId: "test:price_1", variables: {} }),
        ).then((value) => {
          outcome = value;
        });
      });
      expect(sheets.getSnapshot()).toBeUndefined();
      await screen.findAllByRole("button", { name: choice });
      if (!warnedOnTop) {
        warnedOnTop = true;
        expect(document.querySelector("[data-sonner-toast]")?.textContent).toMatch(
          /no Stripe keys/,
        );
      }
      const asking = screen
        .getAllByText("annual")
        .map((pill) => pill.closest("[data-sonner-toast]"))
        .find(
          (toast) =>
            toast instanceof HTMLElement && within(toast).queryAllByRole("button").length > 0,
        );
      fireEvent.click(within(asking as HTMLElement).getByRole("button", { name: choice }));
      await settle();
      return outcome;
    };

    expect(await buy("Complete")).toBe("completed");
    expect(await screen.findByText(/no Stripe keys/)).toBeTruthy();
    expect(await screen.findByText(/purchase completed\./)).toBeTruthy();
    expect(await buy("Abandon")).toBe("abandoned");
    expect(await buy("Fail")).toBe("failed");
  });

  it("asks you whether a restore finds anything", async () => {
    const delegate = mount();
    let outcome: string | undefined;
    await act(async () => {
      Promise.resolve(delegate.restore()).then((value) => {
        outcome = value;
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Restore" }));
    await settle();

    expect(outcome).toBe("restored");
    expect(await screen.findByText(/restored/)).toBeDefined();
  });

  it("grants or denies a permission on your say-so", async () => {
    const delegate = mount();
    const statuses: string[] = [];
    await act(async () => {
      Promise.resolve(delegate.permission("notification")).then((value) => {
        statuses.push(value);
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Grant" }));
    await settle();

    await act(async () => {
      Promise.resolve(delegate.permission("camera")).then((value) => {
        statuses.push(value);
      });
    });
    fireEvent.click(within(await askFor("camera")).getByRole("button", { name: "Deny" }));
    await settle();

    expect(statuses).toEqual(["granted", "denied"]);
  });

  it("answers a callback the app would normally resolve", async () => {
    const delegate = mount();
    let result: { status: string } | undefined;
    await act(async () => {
      Promise.resolve(delegate.callback("checkAccount", {})).then((value) => {
        result = value;
      });
    });
    expect(await screen.findByText("checkAccount")).toBeDefined();
    fireEvent.click(await screen.findByRole("button", { name: "Succeed" }));
    await settle();

    expect(result).toEqual({ status: "success" });
    expect(await screen.findByText(/succeeded/)).toBeDefined();
  });

  it("does nothing on its own for navigation and custom actions", () => {
    const delegate = mount();
    delegate.close();
    delegate.openUrl("https://superwall.com", "external");
    delegate.custom("data");
    delegate.customPlacement("upsell", {});
    expect(screen.queryByText(/superwall\.com/)).toBeNull();
  });
});

const preview = () => screen.findByTestId("notification-preview");

describe("a scheduled trial reminder", () => {
  const reminder = {
    event_name: "schedule_notification" as const,
    id: "pro_TRIAL_STARTED",
    type: "TRIAL_STARTED" as const,
    title: "Your trial ends tomorrow",
    subtitle: "Pulse Pro",
    body: "Keep Pro, or cancel in Settings.",
    delay: 6 * 24 * 60 * 60 * 1000,
  };

  it("previews the notification on the default iPhone, with when it fires", async () => {
    const delegate = mount();
    await act(async () => {
      delegate.event(reminder);
    });

    expect(await screen.findByText("Trial reminder scheduled")).toBeDefined();
    expect(screen.getByText("· in 6 days")).toBeDefined();
    const card = await preview();
    expect(card.querySelector("[data-platform]")?.getAttribute("data-platform")).toBe("iOS");
    expect(card.style.width).toBe("402px");
    expect(card.textContent).toContain("Your trial ends tomorrow");
    expect(card.textContent).toContain("Pulse Pro");
    expect(card.textContent).toContain("Keep Pro, or cancel in Settings.");
    expect(screen.queryByText("schedule_notification")).toBeNull();
  });

  it("draws it for the device being previewed, and as the app the host names", async () => {
    let target: ReminderTarget = {
      platform: "Android",
      screenWidth: 412,
      app: { name: "Pulse" },
    };
    const delegate = createStudioDelegate(() => target, undefined, createPurchaseSheetStore());
    render(<PaywallToasts surfaceKey="a/pro" />);
    await act(async () => {
      delegate.event({ ...reminder, subtitle: undefined });
    });

    const card = await preview();
    expect(card.querySelector("[data-platform]")?.getAttribute("data-platform")).toBe("Android");
    expect(card.style.width).toBe("412px");
    expect(screen.getByTestId("notification-icon-fallback").textContent).toBe("P");

    target = { ...target, platform: "iOS", screenWidth: 375 };
    await act(async () => {
      delegate.event({ ...reminder, id: "next" });
    });
    await waitFor(() =>
      expect(
        screen.getAllByTestId("notification-preview").map((each) => each.style.width),
      ).toContain("375px"),
    );
  });

  it("stays until you dismiss it, and a repeat replaces it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const delegate = mount();
      await act(async () => {
        delegate.event(reminder);
        delegate.event({ ...reminder, title: "Trial ends soon" });
      });
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });

      expect(await screen.findByText("Trial ends soon")).toBeDefined();
      expect(screen.getAllByTestId("notification-preview")).toHaveLength(1);

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.queryByTestId("notification-preview")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows the target a hook-made delegate is given on each render", async () => {
    let delegate: HostDelegate | undefined;
    const Probe = ({ target }: { target?: ReminderTarget }) => {
      delegate = useStudioDelegate(target, undefined, hookSheets);
      return null;
    };
    const { rerender } = render(<Probe />);
    render(<PaywallToasts surfaceKey="a/pro" />);
    const first = delegate;
    await act(async () => {
      delegate?.event(reminder);
    });
    expect((await preview()).style.width).toBe("402px");

    rerender(<Probe target={{ platform: "Android", screenWidth: 360, app: { name: "x" } }} />);
    expect(delegate).toBe(first);
    await act(async () => {
      delegate?.event({ ...reminder, id: "android" });
    });
    await waitFor(() =>
      expect(
        screen.getAllByTestId("notification-preview").map((each) => each.style.width),
      ).toContain("360px"),
    );
  });
});

describe("the events that get their own icon", () => {
  it("names a review request and an attribute change", async () => {
    const delegate = mount();

    await act(async () => {
      delegate.event({ event_name: "request_store_review", review_type: "in-app" });
      delegate.event({
        event_name: "user_attribute_updated",
        attributes: [{ key: "plan", value: "pro" }],
      });
    });

    expect(await screen.findByText("request_store_review")).toBeDefined();
    expect(await screen.findByText("user_attribute_updated")).toBeDefined();
  });

  it("hands an attribute change to whoever keeps the written attributes", async () => {
    const written = vi.fn();
    const delegate = createStudioDelegate(
      undefined,
      undefined,
      createPurchaseSheetStore(),
      written,
    );
    render(<PaywallToasts surfaceKey="a/pro" />);

    await act(async () => {
      delegate.event({
        event_name: "user_attribute_updated",
        attributes: [
          { key: "onboarding_focus", value: "sleep" },
          { key: "answered", value: "2" },
        ],
      });
      delegate.event({ event_name: "close" });
    });

    expect(written).toHaveBeenCalledTimes(1);
    expect(written).toHaveBeenCalledWith({ onboarding_focus: "sleep", answered: "2" });
    expect(await screen.findByText("user_attribute_updated")).toBeDefined();
  });

  it("calls the latest attribute callback a hook-made delegate is given", async () => {
    const first = vi.fn();
    const second = vi.fn();
    let delegate: HostDelegate | undefined;
    const Probe = ({ onWrite }: { onWrite: (attributes: Record<string, unknown>) => void }) => {
      delegate = useStudioDelegate(undefined, undefined, hookSheets, onWrite);
      return null;
    };
    const { rerender } = render(<Probe onWrite={first} />);
    const kept = delegate;
    rerender(<Probe onWrite={second} />);
    expect(delegate).toBe(kept);

    await act(async () => {
      delegate?.event({
        event_name: "user_attribute_updated",
        attributes: [{ key: "plan", value: "pro" }],
      });
    });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith({ plan: "pro" });
  });

  it("still reports an event it has no icon for", async () => {
    const delegate = mount();

    await act(async () => {
      delegate.event({
        event_name: "post_checkout_complete",
        checkout_context_id: "ctx_1",
        product_identifier: "test:price_123:no-trial",
      });
    });

    expect(await screen.findByText("post_checkout_complete")).toBeDefined();
  });
});

const view = (page_name: string, flow_position: number) =>
  ({
    event_name: "page_view",
    type: "forward",
    page_name,
    page_node_id: page_name,
    navigation_node_id: "nav",
    flow_position,
  }) as const;

describe("PaywallToasts teleports", () => {
  const teleport = {
    event_name: "open_url_external",
    url: "http://localhost:5173/?sw_nav=plan",
    teleport: true,
  } as const;

  it("says the paywall teleported, naming the route, instead of the bare link", async () => {
    const delegate = mount();
    await act(async () => {
      delegate.event(teleport);
    });

    expect(await screen.findByText("Teleported to the browser")).toBeDefined();
    expect(screen.getByText("plan")).toBeDefined();
    expect(screen.queryByText("open_url_external")).toBeNull();
  });

  it("says nothing of the route when the teleport URL names none", async () => {
    const delegate = mount();
    await act(async () => {
      delegate.event({ ...teleport, url: "http://localhost:5173/" });
    });

    expect(await screen.findByText(/shows the paywall in Safari/)).toBeDefined();
  });

  it("says the shopper is back in the app once they go back from the first web route", async () => {
    const tracker = createTeleportTracker();
    const delegate = createStudioDelegate(undefined, tracker, createPurchaseSheetStore());
    render(<PaywallToasts surfaceKey="a/pro" />);
    await act(async () => {
      delegate.event(teleport);
      delegate.event(view("plan", 1));
    });
    expect(tracker.getSnapshot().where).toBe("browser");
    expect(screen.queryByText("Back in the app")).toBeNull();

    await act(async () => {
      delegate.event({ ...view("index", 0), type: "back" });
    });

    expect(await screen.findByText("Back in the app")).toBeDefined();
    expect(tracker.getSnapshot()).toEqual({ where: "app", teleported: true });
  });

  it("says a teleported purchase was abandoned when the shopper goes back without buying", async () => {
    const tracker = createTeleportTracker();
    const delegate = createStudioDelegate(undefined, tracker, createPurchaseSheetStore());
    render(<PaywallToasts surfaceKey="a/pro" />);
    await act(async () => {
      delegate.event({ ...teleport, url: "http://localhost:5173/?sw_nav=plan&sw_ref=annual" });
      delegate.event(view("plan", 1));
      delegate.event({ ...view("index", 0), type: "back" });
    });

    expect(await screen.findByText("Back in the app")).toBeDefined();
    const abandoned = await screen.findByText(/purchase abandoned\./);
    expect(abandoned.textContent).toContain("annual");
  });

  it("asks Safari's Open prompt for a deep link in Safari, and shows a notice in the app", async () => {
    const tracker = createTeleportTracker();
    const sheets = createPurchaseSheetStore();
    const delegate = createStudioDelegate(undefined, tracker, sheets);
    render(<PaywallToasts surfaceKey="a/pro" />);
    await act(async () => {
      delegate.event({ event_name: "open_deep_link", link: "app://in-app" });
    });
    expect(sheets.getPrompt()).toBeUndefined();
    expect(await screen.findByText("open_deep_link")).toBeDefined();

    await act(async () => {
      delegate.event(teleport);
      delegate.event(view("plan", 1));
      delegate.event({ event_name: "open_deep_link", link: "app://back" });
    });
    expect(sheets.getPrompt()).toEqual({ id: 1 });
  });

  it("leaves a teleported purchase to its sheet once the shopper buys in Safari", async () => {
    const tracker = createTeleportTracker();
    const sheets = createPurchaseSheetStore(() => ({
      platform: "iOS",
      web: false,
      place: tracker.getSnapshot(),
    }));
    const delegate = createStudioDelegate(undefined, tracker, sheets);
    render(<PaywallToasts surfaceKey="a/pro" />);
    await act(async () => {
      delegate.event({ ...teleport, url: "http://localhost:5173/?sw_nav=plan&sw_ref=annual" });
      delegate.event(view("plan", 1));
    });
    let bought: unknown;
    await act(async () => {
      bought = delegate.purchase({ reference: "annual", productId: "test:price_1", variables: {} });
    });
    await act(async () => {
      sheets.settle("completed");
      await bought;
      delegate.event({ ...view("index", 0), type: "back" });
    });

    expect(await screen.findByText("Back in the app")).toBeDefined();
    expect(screen.queryByText(/purchase abandoned\./)).toBeNull();
  });

  it("says nothing was abandoned after a route teleport that tapped no product", async () => {
    const delegate = createStudioDelegate(
      undefined,
      createTeleportTracker(),
      createPurchaseSheetStore(),
    );
    render(<PaywallToasts surfaceKey="a/pro" />);
    await act(async () => {
      delegate.event({ ...teleport, url: "not a url" });
      delegate.event(view("plan", 1));
      delegate.event({ ...view("index", 0), type: "back" });
    });

    expect(await screen.findByText("Back in the app")).toBeDefined();
    expect(screen.queryByText(/purchase abandoned\./)).toBeNull();
  });

  it("keeps showing the link for an external URL that is not a teleport", async () => {
    const delegate = mount();
    await act(async () => {
      delegate.event({ event_name: "open_url_external", url: "https://superwall.com" });
    });

    expect(await screen.findByText("https://superwall.com")).toBeDefined();
    expect(screen.queryByText("Teleported to the browser")).toBeNull();
  });

  it("feeds the tracker it is given from the hook", async () => {
    const tracker = createTeleportTracker();
    let delegate: HostDelegate | undefined;
    const Probe = () => {
      delegate = useStudioDelegate(undefined, tracker, hookSheets);
      return null;
    };
    render(<Probe />);
    await act(async () => {
      delegate?.event(teleport);
    });

    expect(tracker.getSnapshot().where).toBe("browser");
  });
});

describe("PaywallToasts purchase sheets", () => {
  it("opens a hook-made delegate's purchases in the sheet store it is given", async () => {
    const sheets = createPurchaseSheetStore();
    let delegate: HostDelegate | undefined;
    const Probe = () => {
      delegate = useStudioDelegate(undefined, undefined, sheets);
      return null;
    };
    render(<Probe />);
    let outcome: string | undefined;
    await act(async () => {
      Promise.resolve(delegate?.purchase(product)).then((value) => {
        outcome = value;
      });
    });
    expect(sheets.getSnapshot()?.product).toBe(product);

    await act(async () => sheets.settle("completed"));
    expect(outcome).toBe("completed");
  });
});
