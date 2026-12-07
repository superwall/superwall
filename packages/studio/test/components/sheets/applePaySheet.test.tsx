import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPLE_PAY_TIMING,
  ApplePaySheet,
  applePayLines,
} from "../../../src/components/sheets/ApplePaySheet";
import type { PurchaseSheet } from "../../../src/lib/purchaseSheet";

const sheetOf = (variables: Record<string, unknown>): PurchaseSheet => ({
  id: 1,
  kind: "applePay",
  platform: "iOS",
  product: { reference: "trial", productId: "test:price_1:3days-free", variables },
});

const MONTHLY = {
  price: "$9.99",
  period: "month",
  currencyCode: "USD",
  localizedName: "Pro Monthly",
};
const TRIAL = { ...MONTHLY, trialPeriodDays: 3, rawTrialPeriodPrice: 0, trialPeriodPrice: "$0.00" };

const step = () => screen.getByTestId("apple-pay-sheet").dataset.step;
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ApplePaySheet", () => {
  it("quotes the trial, the price after it and what is paid today", () => {
    render(<ApplePaySheet sheet={sheetOf(TRIAL)} merchant="Acme" onSettle={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "Apple Pay" })).toBeTruthy();
    expect(screen.getByText("Pay Acme")).toBeTruthy();
    expect(screen.getByTestId("apple-pay-amount").textContent).toBe("$0.00");
    expect(screen.getByText("3 days free")).toBeTruthy();
    expect(screen.getByText("$9.99 per month")).toBeTruthy();
    expect(screen.getByText("Pay $0.00")).toBeTruthy();
    expect(step()).toBe("ready");
  });

  it("pays, shows processing and done, then completes", () => {
    const onSettle = vi.fn();
    render(<ApplePaySheet sheet={sheetOf(TRIAL)} onSettle={onSettle} />);

    fireEvent.click(screen.getByRole("button", { name: "Pay with Passcode" }));
    expect(step()).toBe("processing");
    expect(screen.getByRole("status").textContent).toContain("Processing Payment");
    expect((screen.getByRole("button", { name: "Close" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    advance(APPLE_PAY_TIMING.processing);
    expect(step()).toBe("finishing");
    expect(screen.getByRole("status").textContent).toBe("Processing");

    advance(APPLE_PAY_TIMING.finishing);
    expect(step()).toBe("done");
    expect(screen.getByRole("status").textContent).toBe("Done");
    expect(onSettle).not.toHaveBeenCalled();

    advance(APPLE_PAY_TIMING.done);
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("completed");
  });

  it("shows Payment Failed and then fails when the payment is set to fail", () => {
    const onSettle = vi.fn();
    render(<ApplePaySheet sheet={sheetOf(MONTHLY)} failing onSettle={onSettle} />);

    fireEvent.click(screen.getByRole("button", { name: "Pay with Passcode" }));
    advance(APPLE_PAY_TIMING.processing + APPLE_PAY_TIMING.finishing);
    expect(step()).toBe("failed");
    expect(screen.getByRole("status").textContent).toBe("Payment Failed");
    expect(screen.queryByRole("button", { name: "Pay with Passcode" })).toBeNull();

    advance(APPLE_PAY_TIMING.failed);
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("failed");
  });

  it("fails when closed while it shows the failure", () => {
    const onSettle = vi.fn();
    render(<ApplePaySheet sheet={sheetOf(MONTHLY)} failing onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Pay with Passcode" }));
    advance(APPLE_PAY_TIMING.processing + APPLE_PAY_TIMING.finishing);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("failed");
  });

  it("abandons when closed, and stops its timers when it goes away", () => {
    const onSettle = vi.fn();
    const { unmount } = render(<ApplePaySheet sheet={sheetOf(MONTHLY)} onSettle={onSettle} />);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("abandoned");

    onSettle.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Pay with Passcode" }));
    unmount();
    advance(5000);
    expect(onSettle).not.toHaveBeenCalled();
  });

  it("draws the dark palette", () => {
    render(<ApplePaySheet sheet={sheetOf(MONTHLY)} theme="dark" onSettle={vi.fn()} />);
    expect(screen.getByRole("dialog").style.background).toBe("rgb(28, 28, 30)");
  });
});

describe("applePayLines", () => {
  it("lists a paid trial with its price and a plain purchase with its own line", () => {
    expect(
      applePayLines({
        name: "Pro",
        price: "$9.99",
        period: "month",
        trial: { days: 3, free: false, price: "$3.49" },
      }),
    ).toEqual([
      { label: "Trial", value: "$3.49 for 3 days" },
      { label: "Pro", value: "$9.99 per month" },
    ]);
    expect(applePayLines({ name: "Lifetime", price: "$99.99" })).toEqual([
      { label: "Lifetime", value: "$99.99" },
    ]);
    expect(applePayLines({ name: "Unpriced" })).toEqual([]);
  });
});

describe("ApplePaySheet cards", () => {
  it("turns the stack into the chosen card while it pays", () => {
    render(<ApplePaySheet sheet={sheetOf(TRIAL)} onSettle={vi.fn()} />);
    const cards = () => screen.getAllByTestId("wallet-card");
    const front = () => cards()[2];
    expect(front()?.style.width).toBe("161px");
    expect(screen.getByTestId("card-stack").style.height).toBe("101px");

    fireEvent.click(screen.getByRole("button", { name: "Pay with Passcode" }));
    expect(cards()).toHaveLength(3);
    expect(front()?.style.width).toBe("219px");
    expect(front()?.style.height).toBe("138px");
    expect(screen.getByTestId("card-stack").style.height).toBe("138px");
    for (const side of cards().slice(0, 2)) expect(side.parentElement?.style.opacity).toBe("0");
    expect(screen.getByRole("status").textContent).toContain("Processing Payment");
  });

  const point = (target: HTMLElement, clientX: number, clientY: number) =>
    fireEvent(target, new MouseEvent("pointermove", { bubbles: true, clientX, clientY }));

  it("moves the cards' sheen with the pointer and rests it when the pointer leaves", () => {
    render(<ApplePaySheet sheet={sheetOf(TRIAL)} onSettle={vi.fn()} />);
    const stack = screen.getByTestId("card-stack");
    stack.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    point(stack, 50, 25);
    expect(stack.style.getPropertyValue("--sw-sheen-x")).toBe("25.0%");
    expect(stack.style.getPropertyValue("--sw-sheen-y")).toBe("25.0%");
    fireEvent.pointerLeave(stack);
    expect(stack.style.getPropertyValue("--sw-sheen-x")).toBe("");

    stack.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
    point(stack, 50, 25);
    expect(stack.style.getPropertyValue("--sw-sheen-x")).toBe("");
  });
});
