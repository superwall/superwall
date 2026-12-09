import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OpenAppPrompt, openAppTitle } from "../../../src/components/sheets/OpenAppPrompt";

describe("OpenAppPrompt", () => {
  it("asks to open the page in the app, as Safari words it", () => {
    expect(openAppTitle("Headless SW")).toBe("Open this page in “Headless SW”?");
    expect(openAppTitle(undefined)).toBe("Open this page in “Your App”?");
  });

  it("dims only the page between Safari's bars and answers Cancel or Open", () => {
    const onCancel = vi.fn();
    const onOpen = vi.fn();
    render(
      <OpenAppPrompt
        appName="Headless SW"
        top={62}
        bottom={98}
        onCancel={onCancel}
        onOpen={onOpen}
      />,
    );
    const dim = screen.getByTestId("open-app-prompt").firstElementChild as HTMLElement;
    expect(dim.style.top).toBe("62px");
    expect(dim.style.bottom).toBe("98px");
    expect(
      screen.getByRole("alertdialog", { name: "Open this page in “Headless SW”?" }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("draws in dark mode with Safari's dark alert", () => {
    render(<OpenAppPrompt theme="dark" top={0} bottom={0} onCancel={() => {}} onOpen={() => {}} />);
    expect(screen.getByRole("alertdialog").style.background).toBe("rgb(37, 37, 40)");
  });
});
