# apple-pay

Apple Pay on the web: three Stripe plans, a promo code, and a sheet that opens
on the first tap.

```bash
superwall create --example apple-pay
superwall dev
```

## Products

The identifiers in `config.ts` are placeholders. Point them at Stripe products
in your Superwall dashboard — that is the only place product data comes from,
so until they match, the studio says which are missing, every price renders
undefined, and publishing stays disabled.

Web identifiers carry the Stripe price inside them,
`{environment}:{priceId}:{offer}` — the offer suffix is Superwall's, so one
Stripe price is sold here three ways: `3days-free`, `intro_349_3days` and
`no-trial`.

## What this shows

```ts
checkout: { mode: "applePay", prefetch: "trial" },
```

**One key goes straight to Apple Pay.** Where the device offers it the native
Apple Pay sheet opens; everywhere else Stripe's in-page sheet does. `prefetch`
warms the session before the tap, so the wallet opens with nothing to wait
for. `purchase(selected)` is the same call a native paywall makes.

**The studio plays the checkout.** `superwall dev` shows this paywall on an
iPhone inside the app, where Continue would open Stripe's hosted checkout in
Safari on a device; the studio does not draw that page and asks Abandon,
Fail or Complete in a toast. Pick the desktop device to see it on the web,
where Continue opens the Apple Pay sheet. A completed purchase there ends in
the page's own state, and closing abandons it.
Switching Apple Pay off in Variables sends the purchase through Stripe's
in-page checkout, which the studio answers with the same Abandon, Fail or
Complete toast. No Stripe call is made.

**The button says whether Apple Pay opens.** `useApplePay(selected)` is
`{ available }`, Apple's answer on whether Apple Pay is set up with a card on
this device, the same on every host, the iOS SDK included: the check to make
before sending a shopper to a teleport page. With a product it also says
whether the wallet is ready for it, so on the web the line under the button
reads "opens on tap" once the prefetch has prepared it; in the app it says the
store takes the purchase.

**Trials are quoted to Apple.** A free trial or a paid intro offer is sent as a
recurring payment with a trial line, so the sheet reads "3-Day Free Trial" and
names the price that follows it.

**A promo code re-prices the paywall.** `useDiscount().redeem(code)` validates
a Stripe promotion code and `getDiscountedProduct(reference)` hands back the
old and new price per plan, so the rows show a strikethrough and the sheet
charges the discounted amount. `onDropped` fires if the code stops being
valid, and `redeem` resolves with a reason the catalog turns into one line.

**Discount copy is assembled, not shipped.** The hook returns parts —
`percentOff`, `duration`, `durationInMonths` — never a sentence, so "15% off
forever" is built from this paywall's own messages and translates with it.

**`purchase()` resolves with the outcome.** `completed` gets a success haptic,
`failed` one line of copy with the button still enabled, `abandoned` nothing.
`restore()` is awaited and both outcomes get copy.

## Next

- [`web-funnel`](../web-funnel) — the in-page sheet, prefetch per selection, answers in the URL
- [`product-selection`](../product-selection) — plan rows on a native paywall
