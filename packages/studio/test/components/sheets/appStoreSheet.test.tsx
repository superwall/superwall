import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_STORE_TIMING, AppStoreSheet } from "../../../src/components/sheets/AppStoreSheet";
import type { PurchaseSheet } from "../../../src/lib/purchaseSheet";

const NOW = new Date(2026, 11, 4, 12);

const sheetOf = (variables: Record<string, unknown>): PurchaseSheet => ({
  id: 1,
  kind: "appStore",
  platform: "iOS",
  product: { reference: "annual", productId: "pro_5999_year", variables },
});

const ANNUAL = { price: "$59.99", period: "year", localizedName: "Pro Annual" };
const TRIAL = { ...ANNUAL, trialPeriodDays: 7, rawTrialPeriodPrice: 0 };

const sheetStep = () => screen.getByTestId("app-store-sheet").dataset.step;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AppStoreSheet", () => {
  it("lays out a trial subscription like StoreKit's sheet", () => {
    render(<AppStoreSheet sheet={sheetOf(TRIAL)} appName="Acme" now={NOW} onSettle={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "App Store" })).toBeTruthy();
    expect(screen.getByText("Pro Annual")).toBeTruthy();
    expect(screen.getByText("Acme")).toBeTruthy();
    expect(screen.getByText("Subscription")).toBeTruthy();
    expect(screen.getByText("1-week free trial")).toBeTruthy();
    expect(screen.getByText("Starting today")).toBeTruthy();
    expect(screen.getByText("$59.99 per year")).toBeTruthy();
    expect(screen.getByText("Starting December 11, 2026")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Subscribe" })).toBeTruthy();
  });

  it("names a paid trial by its price, and buys a product with no period", () => {
    const { unmount } = render(
      <AppStoreSheet
        sheet={sheetOf({
          ...ANNUAL,
          trialPeriodDays: 3,
          rawTrialPeriodPrice: 0.99,
          trialPeriodPrice: "$0.99",
        })}
        now={NOW}
        onSettle={vi.fn()}
      />,
    );
    expect(screen.getByText("$0.99 for 3 days")).toBeTruthy();
    unmount();

    render(<AppStoreSheet sheet={sheetOf({ price: "$99.99" })} onSettle={vi.fn()} />);
    expect(screen.queryByText("Subscription")).toBeNull();
    expect(screen.getByText("Starting today")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Buy" })).toBeTruthy();
  });

  it("processes, says you're all set, and completes on OK", () => {
    const onSettle = vi.fn();
    render(<AppStoreSheet sheet={sheetOf(TRIAL)} onSettle={onSettle} />);

    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(sheetStep()).toBe("processing");
    expect(screen.getByRole("status", { name: "Processing" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Close" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    act(() => vi.advanceTimersByTime(APP_STORE_TIMING.processing));
    const alert = screen.getByRole("alertdialog", { name: "You’re all set." });
    expect(alert.textContent).toContain("Your purchase was successful.");
    expect(onSettle).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("completed");
  });

  it("shows the icon grid once the app's icon fails to load", () => {
    render(
      <AppStoreSheet
        sheet={sheetOf(ANNUAL)}
        appName="Acme"
        appIcon="https://cdn.test/acme.png"
        now={NOW}
        onSettle={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("app-icon-grid")).toBeNull();
    const icon = screen
      .getByTestId("app-icon")
      .querySelector("img[src='https://cdn.test/acme.png']:not([aria-hidden])");
    fireEvent.error(icon as Element);
    expect(screen.getByTestId("app-icon-grid")).toBeTruthy();
  });

  it("abandons when closed", () => {
    const onSettle = vi.fn();
    render(<AppStoreSheet sheet={sheetOf(ANNUAL)} theme="dark" onSettle={onSettle} />);

    expect(screen.getByRole("dialog").style.background).toBe("rgb(28, 28, 30)");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("abandoned");
  });

  it("leaves the separator out when nothing is priced", () => {
    render(<AppStoreSheet sheet={sheetOf({})} onSettle={vi.fn()} />);
    const note = screen.getByText(/For testing purposes only/);
    expect(note.style.borderTop).not.toContain("solid");
  });

  it("keeps its close button dark but inert while it processes, as StoreKit does", () => {
    render(<AppStoreSheet sheet={sheetOf(ANNUAL)} screenRadius={54} onSettle={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "App Store" }).style.borderRadius).toBe(
      "36px 36px 46px 46px",
    );
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    const close = screen.getByRole("button", { name: "Close" }) as HTMLButtonElement;
    expect(close.disabled).toBe(true);
    expect(close.style.color).toBe("rgb(0, 0, 0)");
  });
});
