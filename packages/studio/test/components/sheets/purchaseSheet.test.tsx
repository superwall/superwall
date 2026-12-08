import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { APPLE_PAY_TIMING } from "../../../src/components/sheets/ApplePaySheet";
import { APP_STORE_TIMING } from "../../../src/components/sheets/AppStoreSheet";
import { CUSTOM_STORE_TIMING } from "../../../src/components/sheets/CustomStoreSheet";
import { EMBEDDED_TIMING } from "../../../src/components/sheets/EmbeddedSheet";
import { PLAY_STORE_TIMING } from "../../../src/components/sheets/PlayStoreSheet";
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

  it("takes the app's name from the sheet when none is passed", () => {
    render(
      <PurchaseSheet sheet={{ ...sheetOf("appStore"), appName: "Acme" }} onSettle={vi.fn()} />,
    );
    expect(screen.getByText("Acme")).toBeTruthy();
  });

  it("opens Apple Pay over the Stripe sheet, returns to it when closed, and completes from it", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    render(
      <PurchaseSheet
        sheet={{ ...sheetOf("embedded"), wallet: true }}
        appName="Acme"
        onSettle={onSettle}
      />,
    );
    const applePay = () =>
      fireEvent.click(screen.getByRole("button", { name: "Pay with Apple Pay" }));

    applePay();
    expect(screen.getByText("Pay Acme")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("apple-pay-sheet")).toBeNull();
    expect(screen.getByTestId("embedded-wallet")).toBeTruthy();

    applePay();
    fireEvent.click(screen.getByTestId("wallet-backdrop"));
    expect(screen.queryByTestId("apple-pay-sheet")).toBeNull();

    applePay();
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(screen.queryByTestId("apple-pay-sheet")).toBeNull();
    expect(onSettle).not.toHaveBeenCalled();

    applePay();
    fireEvent.click(screen.getByRole("button", { name: "Pay with Passcode" }));
    act(() => vi.advanceTimersByTime(APPLE_PAY_TIMING.processing));
    fireEvent.click(screen.getByTestId("wallet-backdrop"));
    expect(screen.getByTestId("apple-pay-sheet")).toBeTruthy();
    act(() => vi.advanceTimersByTime(APPLE_PAY_TIMING.finishing + APPLE_PAY_TIMING.done));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("completed");
    vi.useRealTimers();
  });

  it("draws the App Store sheet with the app's name", () => {
    render(<PurchaseSheet sheet={sheetOf("appStore")} appName="Acme" onSettle={vi.fn()} />);
    expect(screen.getByTestId("app-store-sheet")).toBeTruthy();
    expect(screen.getByText("Acme")).toBeTruthy();
  });

  it("keeps a press inside the sheet from reaching the canvas, which would capture the pointer", () => {
    const canvasPress = vi.fn();
    render(
      <div onPointerDown={canvasPress}>
        <PurchaseSheet sheet={sheetOf("applePay")} onSettle={vi.fn()} />
      </div>,
    );
    fireEvent.pointerDown(screen.getByRole("button", { name: "Pay with Passcode" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(canvasPress).not.toHaveBeenCalled();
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
    render(<PurchaseSheet sheet={sheetOf("embedded")} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Card number" }));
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
    const { unmount } = render(<PurchaseSheet sheet={sheetOf("playStore")} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Payment method" }));
    fireEvent.click(screen.getByRole("button", { name: "Buy" }));
    act(() => vi.runAllTimers());
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    unmount();

    render(<PurchaseSheet sheet={sheetOf("customStore")} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "The store declines this payment" }));
    fireEvent.click(screen.getByRole("button", { name: "Complete purchase" }));
    act(() => vi.runAllTimers());
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(onSettle.mock.calls).toEqual([["failed"], ["failed"]]);
    vi.useRealTimers();
  });

  it.each([
    ["applePay", "Pay with Passcode", APPLE_PAY_TIMING.processing + APPLE_PAY_TIMING.finishing / 2],
    ["appStore", "Buy", APP_STORE_TIMING.processing / 2],
    ["embedded", "Pay", EMBEDDED_TIMING.processing / 2],
    ["playStore", "Buy", PLAY_STORE_TIMING.processing / 2],
    ["customStore", "Complete purchase", CUSTOM_STORE_TIMING.processing / 2],
  ] as const)("ignores the backdrop while the %s sheet is paying", (kind, pay, wait) => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    render(<PurchaseSheet sheet={sheetOf(kind)} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: pay }));
    act(() => vi.advanceTimersByTime(wait));
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(onSettle).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("ignores the backdrop over the App Store's all-set alert", () => {
    vi.useFakeTimers();
    const onSettle = vi.fn();
    render(<PurchaseSheet sheet={sheetOf("appStore")} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Buy" }));
    act(() => vi.advanceTimersByTime(APP_STORE_TIMING.processing));
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(onSettle).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("abandons when the backdrop is tapped", () => {
    const onSettle = vi.fn();
    render(<PurchaseSheet sheet={sheetOf("applePay")} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("abandoned");
  });
});
