declare const __SW_TELEPORT_ENABLED__: boolean;
declare const __SW_PAYMENT_UI_ENABLED__: boolean;

export const teleportEnabled =
  typeof __SW_TELEPORT_ENABLED__ === "undefined" || __SW_TELEPORT_ENABLED__;

export const paymentUiEnabled =
  typeof __SW_PAYMENT_UI_ENABLED__ === "undefined" || __SW_PAYMENT_UI_ENABLED__;
