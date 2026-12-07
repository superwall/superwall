import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IOS_PALETTE,
  IOS_SHEET_INSET,
  IOS_SHEET_TOP_RADIUS,
  IosButton,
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

  it("springs the panel to its content's height as the content changes, with a pinned footer", () => {
    let observed: (() => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observed = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    let height = 600;
    const offset = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(() => height);
    const { unmount } = render(
      <IosPanel label="Apple Pay" palette={IOS_PALETTE.dark} footer={<span>Processing</span>}>
        body
      </IosPanel>,
    );
    const panel = screen.getByRole("dialog", { name: "Apple Pay" });
    expect(panel.className).toContain("sw-pay-resize");
    expect(panel.style.height).toBe("600px");
    height = 320;
    act(() => observed?.());
    expect(panel.style.height).toBe("320px");
    expect(screen.getByText("Processing").parentElement?.className).toContain("bottom-0");
    unmount();
    expect(disconnect).toHaveBeenCalled();
    offset.mockRestore();
  });

  it("draws the blue pill with the glass rim and presses it smoothly", () => {
    const onClick = vi.fn();
    render(
      <IosButton palette={IOS_PALETTE.light} width={194} height={41} onClick={onClick}>
        Pay with Passcode
      </IosButton>,
    );
    const button = screen.getByRole("button", { name: "Pay with Passcode" });
    expect(button.className).toContain("sw-pay-press");
    expect(button.style.boxShadow).toContain("inset");
    expect(button.style.width).toBe("194px");
    expect(button.style.padding).toBe("0px");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("pads a pill sized by its label", () => {
    render(
      <IosButton palette={IOS_PALETTE.dark} minWidth={122} height={44} onClick={vi.fn()}>
        Subscribe
      </IosButton>,
    );
    const button = screen.getByRole("button", { name: "Subscribe" });
    expect(button.style.padding).toBe("0px 24px");
    expect(button.style.minWidth).toBe("122px");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
