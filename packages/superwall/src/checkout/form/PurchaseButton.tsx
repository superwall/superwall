import * as React from "react";
import { useCheckoutContext } from "./useCheckout";

export type PurchaseButtonProps = Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "onClick"
> & {
  /** Runs before the payment. Call `event.preventDefault()` to stop it. */
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /**
   * Where on the paywall the button sits, sent as `surface` on the `sw_purchase_*` placements.
   * Defaults to the form's `surface`, then what `purchase()` falls back to, such as its text.
   */
  surface?: string;
};

/**
 * A button that pays with the nearest checkout form, such as
 * `<StripeCheckout>`. It is disabled
 * until the form can take payment and while a payment is in flight, and sets
 * `data-status` to `useCheckout().status` and `aria-busy` while paying, so it
 * can be styled for each state. Every other prop goes to the `<button>`.
 *
 * ```tsx
 * <PurchaseButton className="cta">Subscribe</PurchaseButton>
 * ```
 */
export const PurchaseButton = ({
  disabled,
  onClick,
  surface,
  children,
  ...props
}: PurchaseButtonProps) => {
  const checkout = useCheckoutContext("<PurchaseButton>");
  return (
    <button
      {...props}
      type="button"
      disabled={disabled === true || !checkout.canSubmit}
      aria-busy={checkout.status === "paying"}
      data-status={checkout.status}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented)
          void (surface === undefined ? checkout.submit() : checkout.submit({ surface }));
      }}
    >
      {children}
    </button>
  );
};
