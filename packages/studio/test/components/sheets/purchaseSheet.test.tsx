import { fireEvent, render, screen } from "@testing-library/react";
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

  it("keeps the plain sheet for the kinds not drawn yet", () => {
    render(<PurchaseSheet sheet={sheetOf("embedded")} onSettle={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Purchase annual" })).toBeTruthy();
  });

  it("abandons when the backdrop is tapped", () => {
    const onSettle = vi.fn();
    render(<PurchaseSheet sheet={sheetOf("applePay")} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("abandoned");
  });
});
