import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PurchaseSheet } from "../../../src/components/sheets/PurchaseSheet";
import type { PurchaseSheet as Sheet, PurchaseSheetKind } from "../../../src/lib/purchaseSheet";

const sheetOf = (kind: PurchaseSheetKind): Sheet => ({
  id: 1,
  kind,
  platform: "iOS",
  product: { reference: "annual", productId: "pro_5999_year", variables: { price: "$59.99" } },
});

describe("PurchaseSheet", () => {
  it("draws Apple Pay with the app's name as the merchant", () => {
    render(<PurchaseSheet sheet={sheetOf("applePay")} appName="Acme" onSettle={vi.fn()} />);
    expect(screen.getByTestId("apple-pay-sheet")).toBeTruthy();
    expect(screen.getByText("Pay Acme")).toBeTruthy();
  });

  it("draws the App Store sheet with the app's name", () => {
    render(<PurchaseSheet sheet={sheetOf("appStore")} appName="Acme" onSettle={vi.fn()} />);
    expect(screen.getByTestId("app-store-sheet")).toBeTruthy();
    expect(screen.getByText("Acme")).toBeTruthy();
  });

  it("passes the failure switch to the sheet", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    render(<PurchaseSheet sheet={sheetOf("appStore")} failing onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Buy" }));
    vi.runAllTimers();
    expect(onSettle).toHaveBeenCalledWith("failed");
    vi.useRealTimers();
  });

  it.each([
    ["embedded", "embedded-sheet"],
    ["playStore", "play-store-sheet"],
    ["customStore", "custom-store-sheet"],
  ] as const)("draws the %s sheet", (kind, testId) => {
    render(<PurchaseSheet sheet={sheetOf(kind)} cornerRadius={54} onSettle={vi.fn()} />);
    expect(screen.getByTestId(testId)).toBeTruthy();
  });

  it("fails rather than abandons when the backdrop is tapped after a failure", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    render(<PurchaseSheet sheet={sheetOf("embedded")} failing onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Pay" }));
    act(() => vi.runAllTimers());
    expect(onSettle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("failed");
    vi.useRealTimers();
  });

  it("fails from the backdrop after a Play or custom store failure too", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    const { unmount } = render(
      <PurchaseSheet sheet={sheetOf("playStore")} failing onSettle={onSettle} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Buy" }));
    act(() => vi.runAllTimers());
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    unmount();

    render(<PurchaseSheet sheet={sheetOf("customStore")} failing onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Complete purchase" }));
    act(() => vi.runAllTimers());
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(onSettle.mock.calls).toEqual([["failed"], ["failed"]]);
    vi.useRealTimers();
  });

  it("abandons when the backdrop is tapped", () => {
    const onSettle = vi.fn();
    render(<PurchaseSheet sheet={sheetOf("applePay")} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("abandoned");
  });
});
