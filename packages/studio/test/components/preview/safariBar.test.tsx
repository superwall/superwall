import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  SAFARI_HOST,
  SafariBottomBar,
  SafariScreen,
} from "../../../src/components/preview/SafariBar";

describe("SafariBottomBar", () => {
  it("lays out back, the address and tabs as Safari does on an iPhone", () => {
    render(<SafariBottomBar />);
    const bar = screen.getByTestId("browser-bottom-bar");
    expect(bar.style.bottom).toBe("34px");
    expect(bar.style.height).toBe("48px");
    expect(bar.style.paddingLeft).toBe("34px");
    expect(bar.style.gap).toBe("7px");
    expect(bar.style.color).toBe("rgb(0, 0, 0)");
    expect(screen.getByText(SAFARI_HOST)).toBeTruthy();
  });

  it("draws the address in white in dark mode", () => {
    render(<SafariBottomBar host="stripe.com" theme="dark" />);
    expect(screen.getByTestId("browser-bottom-bar").style.color).toBe("rgb(255, 255, 255)");
    expect(screen.getByText("stripe.com")).toBeTruthy();
  });
});

describe("SafariScreen", () => {
  it("shows the page at once, under Safari's bar, with no loading state", () => {
    render(
      <SafariScreen host="stripe.com">
        <p>Page</p>
      </SafariScreen>,
    );
    expect(screen.getByText("Page")).toBeTruthy();
    expect(screen.getByText("stripe.com")).toBeTruthy();
    expect(screen.queryByTestId("safari-blank")).toBeNull();
    expect(screen.queryByTestId("safari-progress")).toBeNull();
  });
});
