import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  IOS_PALETTE,
  IOS_SHEET_INSET,
  IOS_SHEET_TOP_RADIUS,
  IosCloseButton,
  IosPanel,
  iosSheetBottomRadius,
} from "../../../src/components/sheets/ios";

describe("iOS sheet shape", () => {
  it("rounds the bottom concentric with the screen, the inset in from its corner", () => {
    expect(iosSheetBottomRadius(54)).toBe(54 - IOS_SHEET_INSET);
    expect(iosSheetBottomRadius(40)).toBe(32);
  });

  it("keeps the top radius on a screen with square or no corners", () => {
    expect(iosSheetBottomRadius(undefined)).toBe(IOS_SHEET_TOP_RADIUS);
    expect(iosSheetBottomRadius(0)).toBe(IOS_SHEET_TOP_RADIUS);
    expect(iosSheetBottomRadius(IOS_SHEET_INSET)).toBe(IOS_SHEET_TOP_RADIUS);
  });

  it("floats the panel with the top radius above and the screen's below", () => {
    render(
      <IosPanel label="Apple Pay" palette={IOS_PALETTE.light} screenRadius={54}>
        body
      </IosPanel>,
    );
    const panel = screen.getByRole("dialog", { name: "Apple Pay" });
    expect(panel.style.borderRadius).toBe("36px 36px 46px 46px");
    expect(panel.style.left).toBe(`${IOS_SHEET_INSET}px`);
    expect(panel.style.bottom).toBe(`${IOS_SHEET_INSET}px`);
  });

  it("dims a disabled close button unless the sheet keeps it dark", () => {
    const { unmount } = render(
      <IosCloseButton palette={IOS_PALETTE.light} disabled onClick={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Close" }).style.color).toBe("rgba(60, 60, 67, 0.6)");
    unmount();
    render(
      <IosCloseButton
        palette={IOS_PALETTE.light}
        disabled
        dimWhenDisabled={false}
        onClick={vi.fn()}
      />,
    );
    const close = screen.getByRole("button", { name: "Close" }) as HTMLButtonElement;
    expect(close.disabled).toBe(true);
    expect(close.style.color).toBe("rgb(0, 0, 0)");
  });
});
