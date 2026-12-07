import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CUSTOM_STORE_TIMING,
  CustomStoreSheet,
} from "../../../src/components/sheets/CustomStoreSheet";
import type { PurchaseSheet } from "../../../src/lib/purchaseSheet";

const sheetOf = (variables: Record<string, unknown>): PurchaseSheet => ({
  id: 1,
  kind: "customStore",
  platform: "iOS",
  product: { reference: "annual", productId: "custom|paddle_pro_annual", variables },
});

const ANNUAL = { price: "$59.99", period: "year", localizedName: "Pro Annual" };

const sheetStep = () => screen.getByTestId("custom-store-sheet").dataset.step;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("CustomStoreSheet", () => {
  it("names the store's product and its price", () => {
    render(
      <CustomStoreSheet
        sheet={sheetOf({ ...ANNUAL, trialPeriodDays: 7, rawTrialPeriodPrice: 0 })}
        onSettle={vi.fn()}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Custom store checkout" })).toBeTruthy();
    expect(screen.getByText("paddle_pro_annual")).toBeTruthy();
    expect(screen.getByText("7 days free")).toBeTruthy();
    expect(screen.getByText("Then $59.99 per year")).toBeTruthy();
  });

  it("shows a paid trial and a plain price", () => {
    const { unmount } = render(
      <CustomStoreSheet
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

    render(<CustomStoreSheet sheet={sheetOf(ANNUAL)} onSettle={vi.fn()} />);
    expect(screen.getByText("$59.99 per year")).toBeTruthy();
  });

  it("completes after processing", () => {
    const onSettle = vi.fn();
    render(<CustomStoreSheet sheet={sheetOf(ANNUAL)} onSettle={onSettle} />);

    fireEvent.click(screen.getByRole("button", { name: "Complete purchase" }));
    expect(sheetStep()).toBe("processing");
    expect(screen.getByRole("button", { name: "Processing…" })).toBeTruthy();
    act(() => vi.advanceTimersByTime(CUSTOM_STORE_TIMING.processing));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("completed");
  });

  it("declines when you tick the store's decline box, and fails when closed", () => {
    const onSettle = vi.fn();
    const onBackdrop = vi.fn();
    render(
      <CustomStoreSheet sheet={sheetOf(ANNUAL)} onBackdrop={onBackdrop} onSettle={onSettle} />,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: "The store declines this payment" }));
    fireEvent.click(screen.getByRole("button", { name: "Complete purchase" }));
    act(() => vi.advanceTimersByTime(CUSTOM_STORE_TIMING.processing));
    expect(sheetStep()).toBe("failed");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(onBackdrop).toHaveBeenLastCalledWith("failed");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("failed");
  });

  it("abandons on cancel", () => {
    const onSettle = vi.fn();
    render(<CustomStoreSheet sheet={sheetOf(ANNUAL)} onSettle={onSettle} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSettle).toHaveBeenCalledExactlyOnceWith("abandoned");
  });

  it("floats on iOS, concentric with the screen's corners", () => {
    render(<CustomStoreSheet sheet={sheetOf(ANNUAL)} screenRadius={54} onSettle={vi.fn()} />);
    const sheet = screen.getByTestId("custom-store-sheet");
    expect(sheet.style.borderRadius).toBe("36px 36px 46px 46px");
    expect(sheet.style.margin).toBe("8px");
  });

  it("is a bottom sheet above the navigation bar on Android", () => {
    render(
      <CustomStoreSheet
        sheet={{ ...sheetOf(ANNUAL), platform: "Android" }}
        bottomInset={24}
        screenRadius={26}
        onSettle={vi.fn()}
      />,
    );
    const sheet = screen.getByTestId("custom-store-sheet");
    expect(sheet.style.borderRadius).toBe("28px 28px 0 0");
    expect(sheet.style.paddingBottom).toBe("44px");
  });
});
