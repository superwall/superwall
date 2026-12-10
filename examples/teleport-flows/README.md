# teleport-flows

Every way an app-to-web purchase can go, one paywall per case, so you can walk
each one in the studio before it reaches a phone.

```bash
superwall create --example teleport-flows
superwall dev
```

| Paywall          | What it covers                                                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app-to-web`     | Get started opens `checkout` in Safari. Paying there ends on "You're all set" with Return to App, and the app shows its alert once you are back.                             |
| `direct-return`  | The same with `teleport.completion: "direct"`: paying opens the app at once instead of the success screen.                                                                   |
| `app-or-web`     | Two ways to pay from the first page: the App Store in the app, or Stripe in Safari, which teleports with the plan picked.                                                    |
| `in-app-abandon` | Closing the App Store sheet opens an exit survey; each answer offers a checkout that fits it.                                                                                |
| `safari-abandon` | Closing Apple Pay in Safari offers a way back that tells the app why (`returnToApp({ data })`); back in the app the purchase resolves `abandoned` and the same survey opens. |

## How the app gets back from Safari

Safari can only reopen your app through a link your app owns. What a shopper
sees depends on how the app is set up on Superwall, so the studio reads it from
the bound iOS app and lets you switch it under **Variables › App ›
`returnLink`**:

- **Universal link** (an Apple team ID and bundle ID are set): Return to App
  and Back open the app straight away. With `completion: "direct"` Safari still
  asks "Open this page in “Your App”?" after paying, because no tap opened the
  link.
- **URL scheme only**: Safari asks "Open this page in “Your App”?" first.
  Cancel keeps the shopper on the page; with `completion: "direct"` the success
  screen shows then.
- **None**: nothing can open the app. The success screen says "You can go back
  to the app now." with no button, and Back stays on the page. Only iOS's
  breadcrumb in the status bar leads back.

If you expect one of these and see another, the app's settings are what to fix.
**Variables › App › `paymentDomains`** does the same for Stripe: pick "Not set
up", "No Stripe keys" or "Couldn't check" to see the warning each one gives.
Whether the universal link really opens the app also depends on the
`apple-app-site-association` file, which only a device can check.

## Products

`trial` and `monthly` are Stripe products, the rest are App Store products, all
from the Superwall app the example is bound to. Point them at products in your
own dashboard; until they match, prices render as "—".
