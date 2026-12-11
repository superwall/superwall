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

describe("the User group", () => {
  const user = {
    user: [
      { path: "user.firstName", value: "Ada" },
      { path: "user.onboarding_focus", value: "sleep", origin: "written" as const },
      { path: "user.plan_hint", value: undefined, origin: "added" as const },
    ],
  };
  const open = () => fireEvent.click(screen.getByRole("button", { name: /User/ }));

  it("marks the keys the paywall wrote and the keys added here", () => {
    render(<VariablesPanel overrides={{}} groups={user} onChange={() => {}} />);
    open();
    expect(screen.getByText("Written by the paywall")).toBeTruthy();
    expect(screen.getByText("Added here")).toBeTruthy();
    expect(
      (screen.getByRole("textbox", { name: "user.onboarding_focus" }) as HTMLInputElement).value,
    ).toBe("sleep");
  });

  it("overrides a written key, and Reset goes back to the written value", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <VariablesPanel overrides={{}} groups={user} onChange={onChange} />,
    );
    open();
    fireEvent.change(screen.getByRole("textbox", { name: "user.onboarding_focus" }), {
      target: { value: "focus" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ user: { onboarding_focus: "focus" } });

    rerender(
      <VariablesPanel
        overrides={{ user: { onboarding_focus: "focus" } }}
        groups={user}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Reset user.onboarding_focus" }));
    expect(onChange).toHaveBeenLastCalledWith({ user: {} });
  });

  it("adds a key with a typed value, and only once the key is named", () => {
    const onChange = vi.fn();
    render(<VariablesPanel overrides={{ user: { a: 1 } }} groups={user} onChange={onChange} />);
    open();
    const add = screen.getByRole("button", { name: "Add" });
    expect((add as HTMLButtonElement).disabled).toBe(true);

    const key = screen.getByRole("textbox", { name: "New attribute key" }) as HTMLInputElement;
    fireEvent.change(key, { target: { value: "  sessions " } });
    fireEvent.change(screen.getByRole("textbox", { name: "New attribute value" }), {
      target: { value: "3" },
    });
    fireEvent.click(add);
    expect(onChange).toHaveBeenLastCalledWith({ user: { a: 1, sessions: 3 } });
    expect(key.value).toBe("");
  });

  it("keeps an added key while its value is emptied, and Reset removes it", () => {
    const onChange = vi.fn();
    render(
      <VariablesPanel overrides={{ user: { plan_hint: "x" } }} groups={user} onChange={onChange} />,
    );
    open();
    fireEvent.change(screen.getByRole("textbox", { name: "user.plan_hint" }), {
      target: { value: "" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ user: { plan_hint: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset user.plan_hint" }));
    expect(onChange).toHaveBeenLastCalledWith({ user: {} });
  });

  it("clears the written keys, offered only when there are some", () => {
    const onClearWritten = vi.fn();
    const { rerender } = render(
      <VariablesPanel
        overrides={{}}
        groups={user}
        onChange={() => {}}
        onClearWritten={onClearWritten}
      />,
    );
    open();
    fireEvent.click(screen.getByRole("button", { name: "Clear written" }));
    expect(onClearWritten).toHaveBeenCalledOnce();

    rerender(
      <VariablesPanel
        overrides={{}}
        groups={{ user: [{ path: "user.firstName", value: "Ada" }] }}
        onChange={() => {}}
        onClearWritten={onClearWritten}
      />,
    );
    expect(screen.queryByRole("button", { name: "Clear written" })).toBeNull();
  });

  it("offers Add attribute even when the paywall has no user keys", () => {
    render(<VariablesPanel overrides={{}} groups={{}} onChange={() => {}} />);
    open();
    expect(screen.getByRole("textbox", { name: "New attribute key" })).toBeTruthy();
    expect(screen.queryByText("Nothing here for this paywall.")).toBeNull();
  });
});
