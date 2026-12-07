import * as React from "react";
import {
  LinkAuthenticationElement as StripeLinkAuthenticationElement,
  type LinkAuthenticationElementProps,
} from "@stripe/react-stripe-js";

export type EmailHandlers = {
  knownEmail: string | undefined;
  setEmail: (email: string | undefined) => void;
  register: () => () => void;
};

export const EmailContext = React.createContext<EmailHandlers | null>(null);

/**
 * Stripe's email field, which also signs a Link shopper in, collecting the
 * email for the nearest `<StripeCheckout>`. A card payment needs an email
 * for the subscription's customer, for the receipt, redemption and the
 * billing portal; render this field unless the paywall already knows the
 * shopper's email from its user attributes, which it is filled in with.
 * An email the paywall learns after the field appeared fills it in too,
 * until the shopper types into it.
 */
export const LinkAuthenticationElement = (props: LinkAuthenticationElementProps) => {
  const email = React.useContext(EmailContext);
  if (email === null) {
    throw new Error("<LinkAuthenticationElement> must be rendered inside <StripeCheckout>.");
  }
  const { onChange, options } = props;
  const known = email.knownEmail;
  const { register } = email;
  React.useEffect(() => register(), [register]);
  const own = options?.defaultValues?.email;
  const typed = React.useRef(false);
  const shown = React.useRef(known);
  const [generation, setGeneration] = React.useState(0);
  React.useEffect(() => {
    if (shown.current !== undefined || known === undefined) return;
    shown.current = known;
    if (!typed.current && !own) setGeneration((current) => current + 1);
  }, [known, own]);
  const merged = React.useMemo(() => {
    const defaults = options?.defaultValues;
    return known === undefined || defaults?.email
      ? options
      : { ...options, defaultValues: { ...defaults, email: known } };
  }, [options, known]);
  return (
    <StripeLinkAuthenticationElement
      key={generation}
      {...props}
      {...(merged ? { options: merged } : {})}
      onChange={(event) => {
        if (event.value.email) typed.current = true;
        email.setEmail(event.complete ? event.value.email : undefined);
        onChange?.(event);
      }}
    />
  );
};
