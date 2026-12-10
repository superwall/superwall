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

  it("buys from the Stripe sheet's Apple Pay button in one tap, with no second sheet", () => {
    const onSettle = vi.fn();
    render(<PurchaseSheet sheet={{ ...sheetOf("embedded"), wallet: true }} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Pay with Apple Pay" }));
    expect(screen.queryByTestId("apple-pay-sheet")).toBeNull();
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("completed");
  });

  it("draws the App Store sheet with the app's name", () => {
    render(<PurchaseSheet sheet={sheetOf("appStore")} appName="Acme" onSettle={vi.fn()} />);
    expect(screen.getByTestId("app-store-sheet")).toBeTruthy();
    expect(screen.getByText("Acme")).toBeTruthy();
  });

  it("shows the app's icon on the App Store and Google Play sheets, and a blank icon without one", () => {
    const { unmount } = render(
      <PurchaseSheet
        sheet={{ ...sheetOf("appStore"), appIcon: "https://cdn.test/acme.png" }}
        onSettle={vi.fn()}
      />,
    );
    const icon = screen.getByTestId("app-icon");
    expect(icon.querySelectorAll("img")).toHaveLength(2);
    expect(icon.querySelector("img:last-child")?.getAttribute("src")).toBe(
      "https://cdn.test/acme.png",
    );
    unmount();
    const { unmount: gone } = render(
      <PurchaseSheet
        sheet={{
          ...sheetOf("playStore"),
          platform: "Android",
          appIcon: "https://cdn.test/acme.png",
        }}
        onSettle={vi.fn()}
      />,
    );
    expect(screen.getByTestId("app-icon").querySelectorAll("img")).toHaveLength(1);
    gone();
    render(<PurchaseSheet sheet={sheetOf("appStore")} onSettle={vi.fn()} />);
    expect(screen.getByTestId("app-icon").querySelector("img")).toBeNull();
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
