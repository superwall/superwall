import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VariablesPanel } from "../../src/components/panels/VariablesPanel";

const groups = {
  user: [{ path: "user.firstName", value: "Ada" }],
  device: [
    { path: "device.locale", value: "en_US" },
    { path: "device.osVersion", value: "26.0" },
  ],
};

describe("searching variables", () => {
  it("shows only the matching variables, with their groups opened", () => {
    render(<VariablesPanel overrides={{}} groups={groups} onChange={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search variables" }), {
      target: { value: "LOCALE" },
    });
    expect(screen.getByLabelText("device.locale")).toBeTruthy();
    expect(screen.queryByLabelText("device.osVersion")).toBeNull();
    expect(screen.queryByText("User")).toBeNull();
  });

  it("says when nothing matches", () => {
    render(<VariablesPanel overrides={{}} groups={groups} onChange={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search variables" }), {
      target: { value: "nope" },
    });
    expect(screen.getByText("No variables match.")).toBeTruthy();
  });
});

describe("a row with a hint", () => {
  const applePay = {
    device: [
      {
        path: "device.isApplePayAvailable",
        value: false,
        hint: "Simulates Apple Pay for useApplePay() and the pay sheets. On by default on iOS.",
      },
    ],
  };
  const open = () => fireEvent.click(screen.getByRole("button", { name: /Device/ }));

  it("shows the hint under the control, off and with no Reset while unset", () => {
    render(<VariablesPanel overrides={{}} groups={applePay} onChange={() => {}} />);
    open();
    expect(screen.getByText(/On by default on iOS/)).toBeTruthy();
    expect(
      screen
        .getByRole("switch", { name: "device.isApplePayAvailable" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.queryByRole("button", { name: "Reset device.isApplePayAvailable" })).toBeNull();
  });

  it("sets the override when turned on", () => {
    const onChange = vi.fn();
    render(<VariablesPanel overrides={{}} groups={applePay} onChange={onChange} />);
    open();
    fireEvent.click(screen.getByRole("switch", { name: "device.isApplePayAvailable" }));
    expect(onChange).toHaveBeenCalledWith({ device: { isApplePayAvailable: true } });
  });

  it("goes back to unset on Reset, even when set to off", () => {
    const onChange = vi.fn();
    render(
      <VariablesPanel
        overrides={{ device: { isApplePayAvailable: false } }}
        groups={applePay}
        onChange={onChange}
      />,
    );
    open();
    fireEvent.click(screen.getByRole("button", { name: "Reset device.isApplePayAvailable" }));
    expect(onChange).toHaveBeenCalledWith({ device: {} });
  });
});

describe("a row with options", () => {
  const returnLink = {
    app: [
      {
        path: "app.returnLink",
        value: "universal",
        options: [
          { value: "universal", label: "Universal link" },
          { value: "scheme", label: "URL scheme only" },
          { value: "none", label: "None" },
        ],
      },
    ],
  };
  const open = () => fireEvent.click(screen.getByRole("button", { name: /App/ }));

  it("picks an option, and unsets the override when it is the sampled one again", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <VariablesPanel overrides={{}} groups={returnLink} onChange={onChange} />,
    );
    open();
    const select = screen.getByRole("combobox", { name: "app.returnLink" });
    expect((select as HTMLSelectElement).value).toBe("universal");
    fireEvent.change(select, { target: { value: "scheme" } });
    expect(onChange).toHaveBeenLastCalledWith({ app: { returnLink: "scheme" } });

    rerender(
      <VariablesPanel
        overrides={{ app: { returnLink: "scheme" } }}
        groups={returnLink}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "app.returnLink" }), {
      target: { value: "universal" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ app: {} });
  });
});
