import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DECLINE_MESSAGE,
  EMBEDDED_TIMING,
  EmbeddedSheet,
  TEST_CARDS,
} from "../../../src/components/sheets/EmbeddedSheet";
import type { PurchaseSheet } from "../../../src/lib/purchaseSheet";

const NOW = new Date(2026, 11, 4, 12);

const sheetOf = (variables: Record<string, unknown>): PurchaseSheet => ({
  id: 1,
  kind: "embedded",
  platform: "iOS",
  product: { reference: "annual", productId: "stripe|test:price_1", variables },
});

const ANNUAL = { price: "$59.99", period: "year", localizedName: "Pro Annual" };
const TRIAL = { ...ANNUAL, trialPeriodDays: 7, rawTrialPeriodPrice: 0 };

const sheetStep = () => screen.getByTestId("embedded-sheet").dataset.step;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("EmbeddedSheet", () => {
  it("lays out a trial like Stripe's embedded checkout, in the sheet's shell", () => {
    render(<EmbeddedSheet sheet={sheetOf(TRIAL)} cornerRadius={54} now={NOW} onSettle={vi.fn()} />);

    const dialog = screen.getByRole("dialog", { name: "Checkout" });
    expect(dialog.style.borderRadius).toBe("48px");
    expect(screen.getByText("Subscribe to Pro Annual")).toBeTruthy();
    expect(screen.getByText("7 days free")).toBeTruthy();
    expect(screen.getByText("Then $59.99 per year starting December 11, 2026")).toBeTruthy();
    expect(screen.getByText("4242 4242 4242 4242")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Subscribe" })).toBeTruthy();
  });

  it("shows a paid trial, a plain price, and a one-time product", () => {
    const { unmount } = render(
      <EmbeddedSheet
        sheet={sheetOf({
          ...ANNUAL,
          trialPeriodDays: 3,
          rawTrialPeriodPrice: 0.99,
          trialPeriodPrice: "$0.99",
        })}
        onSettle={vi.fn()}
      />,
    );
    expect(screen.getByText("$0.99 for 3 days")).toBeTruthy();
    unmount();

    const priced = render(<EmbeddedSheet sheet={sheetOf(ANNUAL)} onSettle={vi.fn()} />);
    expect(screen.getByText("$59.99")).toBeTruthy();
    expect(screen.getByText(/^peryear$/)).toBeTruthy();
    priced.unmount();

    render(<EmbeddedSheet sheet={sheetOf({ price: "$99.99" })} onSettle={vi.fn()} />);
    expect(screen.getByText("Annual")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pay" })).toBeTruthy();
  });

  it("processes, shows the check and completes", () => {
    const onSettle = vi.fn();
    render(<EmbeddedSheet sheet={sheetOf(ANNUAL)} onSettle={onSettle} />);

    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(sheetStep()).toBe("processing");
    expect(screen.getByRole("status", { name: "Processing" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Close" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    act(() => vi.advanceTimersByTime(EMBEDDED_TIMING.processing));
    expect(screen.getByRole("status", { name: "Paid" })).toBeTruthy();
    expect(onSettle).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(EMBEDDED_TIMING.paid));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("completed");
  });

  it("keeps the sheet open on a decline, as Stripe does, and fails when closed", () => {
    const onSettle = vi.fn();
    const onBackdrop = vi.fn();
    render(<EmbeddedSheet sheet={sheetOf(ANNUAL)} onBackdrop={onBackdrop} onSettle={onSettle} />);

    fireEvent.click(screen.getByRole("button", { name: "Card number" }));
    expect(screen.getByText(TEST_CARDS.declines)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    act(() => vi.advanceTimersByTime(EMBEDDED_TIMING.processing));
    expect(sheetStep()).toBe("declined");
    expect(screen.getByRole("alert").textContent).toBe(DECLINE_MESSAGE);
    expect(onBackdrop).toHaveBeenLastCalledWith("failed");
    expect(onSettle).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("failed");
  });

  it("clears the decline when you switch back to the approving card, and pays", () => {
    const onSettle = vi.fn();
    render(<EmbeddedSheet sheet={sheetOf(ANNUAL)} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Card number" }));
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    act(() => vi.advanceTimersByTime(EMBEDDED_TIMING.processing));
    expect(sheetStep()).toBe("declined");

    fireEvent.click(screen.getByRole("button", { name: "Card number" }));
    expect(sheetStep()).toBe("ready");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(TEST_CARDS.approves)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    act(() => vi.advanceTimersByTime(EMBEDDED_TIMING.processing + EMBEDDED_TIMING.paid));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("completed");
  });

  it("still fails when closed after a decline, even once you switch cards", () => {
    const onSettle = vi.fn();
    const onBackdrop = vi.fn();
    render(<EmbeddedSheet sheet={sheetOf(ANNUAL)} onBackdrop={onBackdrop} onSettle={onSettle} />);
    expect(onBackdrop).toHaveBeenLastCalledWith("abandoned");
    fireEvent.click(screen.getByRole("button", { name: "Card number" }));
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    act(() => vi.advanceTimersByTime(EMBEDDED_TIMING.processing));
    expect(sheetStep()).toBe("declined");

    fireEvent.click(screen.getByRole("button", { name: "Card number" }));
    expect(sheetStep()).toBe("ready");
    expect(onBackdrop).toHaveBeenLastCalledWith("failed");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("failed");
  });

  it("opens on Apple Pay and Pay another way when the wallet is available, like Stripe", () => {
    const onApplePay = vi.fn();
    render(
      <EmbeddedSheet
        sheet={sheetOf(TRIAL)}
        wallet
        now={NOW}
        onApplePay={onApplePay}
        onSettle={vi.fn()}
      />,
    );
    expect(screen.getByTestId("embedded-wallet")).toBeTruthy();
    expect(screen.getByText("Try Pro Annual")).toBeTruthy();
    expect(screen.getByText("7 days free")).toBeTruthy();
    expect(screen.queryByText("4242 4242 4242 4242")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pay with Apple Pay" }));
    expect(onApplePay).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Pay another way" }));
    expect(screen.queryByTestId("embedded-wallet")).toBeNull();
    expect(screen.getByText("4242 4242 4242 4242")).toBeTruthy();
    expect(screen.getByText("OR")).toBeTruthy();
    expect(screen.getByText("Apple Pay")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pay with Apple Pay" }));
    expect(onApplePay).toHaveBeenCalledTimes(2);
  });

  it("names the price on the wallet view for a plain subscription and a one-time product", () => {
    const { unmount } = render(<EmbeddedSheet sheet={sheetOf(ANNUAL)} wallet onSettle={vi.fn()} />);
    expect(screen.getByText("Subscribe to Pro Annual")).toBeTruthy();
    expect(screen.getByText("per year", { exact: false })).toBeTruthy();
    unmount();
    render(
      <EmbeddedSheet
        sheet={sheetOf({ price: "$4.99", localizedName: "Coins" })}
        wallet
        onSettle={vi.fn()}
      />,
    );
    expect(screen.getByText("$4.99")).toBeTruthy();
    expect(screen.getByText("Coins")).toBeTruthy();
  });

  it("names an unpriced product once, on both views", () => {
    const { unmount } = render(
      <EmbeddedSheet sheet={sheetOf({ localizedName: "Monthly" })} wallet onSettle={vi.fn()} />,
    );
    expect(screen.getAllByText("Monthly")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Pay another way" }));
    expect(screen.getAllByText("Monthly")).toHaveLength(1);
    unmount();
  });

  it("shows the card form alone, with no Apple Pay, when the wallet is not available", () => {
    render(<EmbeddedSheet sheet={sheetOf(ANNUAL)} onSettle={vi.fn()} />);
    expect(screen.getByText("4242 4242 4242 4242")).toBeTruthy();
    expect(screen.queryByTestId("express-apple-pay")).toBeNull();
    expect(screen.queryByText("Apple Pay")).toBeNull();
    expect(screen.queryByText("OR")).toBeNull();
  });

  it("abandons when closed before paying", () => {
    const onSettle = vi.fn();
    render(<EmbeddedSheet sheet={sheetOf(ANNUAL)} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("abandoned");
  });
});
