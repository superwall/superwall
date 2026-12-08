import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMBEDDED_TIMING, TEST_CARDS } from "../../../src/components/sheets/EmbeddedSheet";
import {
  HostedCheckout,
  STRIPE_CHECKOUT_HOST,
} from "../../../src/components/sheets/HostedCheckout";
import { SAFARI_LOAD_MS } from "../../../src/components/preview/SafariBar";
import type { PurchaseSheet } from "../../../src/lib/purchaseSheet";

const NOW = new Date(2026, 11, 4, 12);

const sheetOf = (wallet: boolean): PurchaseSheet => ({
  id: 1,
  kind: "hosted",
  platform: "iOS",
  wallet,
  product: {
    reference: "annual",
    productId: "test:price_1:no-trial",
    variables: { price: "$59.99", period: "year", localizedName: "Pro Annual" },
  },
});

const page = () => screen.getByTestId("hosted-checkout");

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("HostedCheckout", () => {
  it("slides Safari in and loads Stripe's page for the app, under a loading bar", () => {
    render(
      <HostedCheckout
        sheet={sheetOf(true)}
        appName="Headless SW"
        statusBar={62}
        now={NOW}
        onSettle={vi.fn()}
      />,
    );
    expect(page().className).toContain("sw-switch-arrive");
    expect(screen.getByText(STRIPE_CHECKOUT_HOST)).toBeTruthy();
    expect(screen.getByText("Headless SW")).toBeTruthy();
    expect(screen.getByText("Subscribe to Pro Annual")).toBeTruthy();
    expect(screen.getByTestId("safari-progress")).toBeTruthy();
    expect(screen.getByTestId("safari-blank").style.opacity).toBe("1");

    act(() => vi.advanceTimersByTime(SAFARI_LOAD_MS));
    expect(screen.queryByTestId("safari-progress")).toBeNull();
    expect(screen.getByTestId("safari-blank").style.opacity).toBe("0");
  });

  it("pays with Apple Pay in one tap", () => {
    const onSettle = vi.fn();
    render(<HostedCheckout sheet={sheetOf(true)} now={NOW} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Pay with Apple Pay" }));
    expect(onSettle).toHaveBeenCalledWith("completed");
  });

  it("pays by card, processing first, and shows no Apple Pay without a wallet", () => {
    const onSettle = vi.fn();
    render(<HostedCheckout sheet={sheetOf(false)} now={NOW} onSettle={onSettle} />);
    expect(screen.queryByRole("button", { name: "Pay with Apple Pay" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(page().dataset.step).toBe("processing");
    expect(screen.getByRole("button", { name: `Back to Your App` })).toHaveProperty(
      "disabled",
      true,
    );
    act(() => vi.advanceTimersByTime(EMBEDDED_TIMING.processing + EMBEDDED_TIMING.paid));
    expect(onSettle).toHaveBeenCalledWith("completed");
  });

  it("abandons from the status bar's breadcrumb or the page's back arrow", () => {
    const onSettle = vi.fn();
    render(
      <HostedCheckout sheet={sheetOf(true)} appName="Headless SW" now={NOW} onSettle={onSettle} />,
    );
    fireEvent.click(screen.getByTestId("safari-breadcrumb"));
    expect(onSettle).toHaveBeenLastCalledWith("abandoned");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onSettle).toHaveBeenLastCalledWith("abandoned");
  });

  it("fails when the shopper leaves after a decline", () => {
    const onSettle = vi.fn();
    render(<HostedCheckout sheet={sheetOf(false)} now={NOW} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Card number" }));
    expect(screen.getByText(TEST_CARDS.declines)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    act(() => vi.advanceTimersByTime(EMBEDDED_TIMING.processing));
    expect(page().dataset.step).toBe("declined");
    fireEvent.click(screen.getByTestId("safari-breadcrumb"));
    expect(onSettle).toHaveBeenCalledWith("failed");
  });

  it("slides away and stops answering while it closes", () => {
    render(<HostedCheckout sheet={sheetOf(true)} closing now={NOW} onSettle={vi.fn()} />);
    expect(page().className).toContain("sw-switch-away");
    expect(page().getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByTestId("safari-breadcrumb")).toHaveProperty("disabled", true);
  });
});
