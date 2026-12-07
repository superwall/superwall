import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PurchaseComplete } from "../../../src/components/sheets/PurchaseComplete";
import type { PurchaseSheet } from "../../../src/lib/purchaseSheet";

const purchase = (overrides: Partial<PurchaseSheet> = {}): PurchaseSheet => ({
  id: 1,
  kind: "applePay",
  platform: "iOS",
  product: {
    reference: "trial",
    productId: "test:price_1:3days-free",
    variables: { price: "$9.99", period: "month", trialPeriodDays: 3, rawTrialPeriodPrice: 0 },
  },
  ...overrides,
});

describe("PurchaseComplete", () => {
  it("names what was bought, its price and trial, and how it was paid", () => {
    render(<PurchaseComplete purchase={purchase()} onBack={() => {}} />);
    expect(screen.getByRole("heading", { name: "Purchase complete" })).toBeDefined();
    expect(screen.getByText("trial · $9.99 / month")).toBeDefined();
    expect(screen.getByText("3-day free trial")).toBeDefined();
    expect(screen.getByText(/^Paid with Apple Pay\./)).toBeDefined();
    expect(screen.getByText("test:price_1:3days-free")).toBeDefined();
  });

  it("shows only the reference for an unpriced product", () => {
    render(
      <PurchaseComplete
        purchase={purchase({
          kind: "customStore",
          product: { reference: "lifetime", productId: "custom|lifetime", variables: {} },
        })}
        onBack={() => {}}
      />,
    );
    expect(screen.getByText("lifetime")).toBeDefined();
    expect(screen.getByText(/^Bought through the custom store\./)).toBeDefined();
  });

  it("goes back to the paywall from its button, on iOS and on Android", () => {
    const onBack = vi.fn();
    const view = render(<PurchaseComplete purchase={purchase()} theme="dark" onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "Back to paywall" }));
    view.rerender(
      <PurchaseComplete
        purchase={purchase({ kind: "playStore", platform: "Android" })}
        onBack={onBack}
      />,
    );
    expect(screen.getByText(/^Bought through Google Play\./)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Back to paywall" }));
    view.rerender(
      <PurchaseComplete
        purchase={purchase({ kind: "playStore", platform: "Android" })}
        theme="dark"
        closing
        onBack={onBack}
      />,
    );
    expect(screen.getByTestId("purchase-complete", { hidden: true } as never).dataset.state).toBe(
      "closed",
    );
    expect(onBack).toHaveBeenCalledTimes(2);
  });
});
