import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAY_STORE_TIMING, PlayStoreSheet } from "../../../src/components/sheets/PlayStoreSheet";
import type { PurchaseSheet } from "../../../src/lib/purchaseSheet";

const NOW = new Date(2026, 11, 4, 12);

const sheetOf = (variables: Record<string, unknown>): PurchaseSheet => ({
  id: 1,
  kind: "playStore",
  platform: "Android",
  product: { reference: "annual", productId: "pro_annual:base", variables },
});

const ANNUAL = { price: "$59.99", period: "year", localizedName: "Pro Annual" };
const TRIAL = { ...ANNUAL, trialPeriodDays: 7, rawTrialPeriodPrice: 0 };

const sheetStep = () => screen.getByTestId("play-store-sheet").dataset.step;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PlayStoreSheet", () => {
  it("lays out a trial subscription like Play's billing sheet", () => {
    render(<PlayStoreSheet sheet={sheetOf(TRIAL)} appName="Acme" now={NOW} onSettle={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "Google Play" })).toBeTruthy();
    expect(screen.getByText("Pro Annual")).toBeTruthy();
    expect(screen.getByText("Acme")).toBeTruthy();
    expect(screen.getByText("1-week free trial")).toBeTruthy();
    expect(screen.getByText("Then $59.99/year starting Dec 11, 2026")).toBeTruthy();
    expect(screen.getByText("Test card, always approves")).toBeTruthy();
    expect(screen.getByText(/Cancel anytime/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Subscribe" })).toBeTruthy();
  });

  it("names a paid trial by its price and buys a one-time product", () => {
    const { unmount } = render(
      <PlayStoreSheet
        sheet={sheetOf({
          ...ANNUAL,
          trialPeriodDays: 3,
          rawTrialPeriodPrice: 0.99,
          trialPeriodPrice: "$0.99",
        })}
        onSettle={vi.fn()}
      />,
    );
    expect(screen.getByText("$0.99 for 3-day")).toBeTruthy();
    unmount();

    render(<PlayStoreSheet sheet={sheetOf({ price: "$99.99" })} onSettle={vi.fn()} />);
    expect(screen.getByText("$99.99")).toBeTruthy();
    expect(screen.queryByText(/Cancel anytime/)).toBeNull();
    expect(screen.getByRole("button", { name: "Buy" })).toBeTruthy();
  });

  it("processes, says payment successful and completes", () => {
    const onSettle = vi.fn();
    render(<PlayStoreSheet sheet={sheetOf(ANNUAL)} theme="dark" onSettle={onSettle} />);

    expect(screen.getByRole("dialog").style.background).toBe("rgb(31, 31, 31)");
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(sheetStep()).toBe("processing");
    expect(screen.getByRole("status", { name: "Processing" })).toBeTruthy();

    act(() => vi.advanceTimersByTime(PLAY_STORE_TIMING.processing));
    expect(screen.getByRole("status", { name: "Payment successful" })).toBeTruthy();
    expect(onSettle).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(PLAY_STORE_TIMING.paid));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("completed");
  });

  it("pays with the declining test card and fails on OK", () => {
    const onSettle = vi.fn();
    const onBackdrop = vi.fn();
    render(<PlayStoreSheet sheet={sheetOf(ANNUAL)} onBackdrop={onBackdrop} onSettle={onSettle} />);

    expect(screen.getByText("Test card, always approves")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Test card, always approves/ }));
    expect(screen.getByText("Test card, always declines")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    act(() => vi.advanceTimersByTime(PLAY_STORE_TIMING.processing));
    expect(sheetStep()).toBe("failed");
    expect(screen.getByRole("alert").textContent).toBe("Your transaction cannot be completed.");
    expect(onBackdrop).toHaveBeenLastCalledWith("failed");

    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("failed");
  });
});
