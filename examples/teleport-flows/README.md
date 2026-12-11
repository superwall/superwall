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

## Products

`trial` and `monthly` are Stripe products, the rest are App Store products, all
from the Superwall app the example is bound to. Point them at products in your
own dashboard; until they match, prices render as "—".
