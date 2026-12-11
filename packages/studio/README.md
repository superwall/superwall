<p align="center">
  <a href="https://superwall.com/">
    <img src="https://user-images.githubusercontent.com/3296904/158817914-144c66d0-572d-43a4-9d47-d7d0b711c6d7.png" alt="Superwall" height="100" />
  </a>
</p>

<h1 align="center">@superwall/studio</h1>

<p align="center">
  The studio <code>superwall dev</code> opens: every paywall and funnel as a
  live card, and a device-frame editor with theme, locale, and variable
  overrides.
</p>

## Install

```bash
npm install @superwall/studio
```

You will not usually install this directly: the
[`superwall`](https://www.npmjs.com/package/superwall) framework depends on
it and `superwall dev` serves it. It is a standalone vite + React + Tailwind
app that is also a component library — one codebase, two hosts:

- **`superwall dev`** serves the BUILT app (`dist/`, assets under
  `/__studio/`) plus the data endpoint and preview mounts — the local studio.
- **The hosted studio** in the dashboard imports the component library
  (`dist/lib/`, the package's `.` export, plus the compiled
  `@superwall/studio/studio.css`) and renders `SurfaceEditor` over published
  snapshots and platform data. See [Hosting](#hosting).

## Package layout

```
packages/studio/
├── index.html            the app shell (fonts, favicon)
├── vite.config.ts        vite + react + tailwind; /__studio/ base for builds
├── vite.lib.config.ts    the library build: dist/lib/index.js + studio.css
├── tsconfig.lib.json     declarations for the library build
├── src/
│   ├── main.tsx          entry: fetch /__studio/project.json → <StudioApp/>
│   ├── index.ts          the component-library barrel a hosted studio imports
│   ├── StudioApp.tsx     URL-driven router (list ⇄ editor)
│   ├── screens/          SurfaceList, SurfaceEditor
│   ├── components/       StudioShell, TopBar, Toolbar, DeviceFrame, VariablesPanel,
│   │                     ActionMenu, CompareMenu, SidePanel, controls, icons, …
│   ├── lib/              project.ts (wire-format parser, untrusted JSON,
│   │                     cast-free), preview.ts (preview URL builder),
│   │                     devices.ts (viewport + mock-device catalog),
│   │                     actions.ts (the dev server's shipping seam),
│   │                     promotion.ts (promote vs roll back), steps.ts,
│   │                     events.ts, time.ts, types.ts
│   └── styles.css        tailwind @theme tokens + stateful primitives
└── dist/                 built by the workspace postinstall: the app, and
                          the library under dist/lib/
```

## Data seam

Everything renders from a `StudioSource` — `{ title, surfaces, diagnostics?,
samples?, previewUrl, actions? }`. Locally that's
`/__studio/project.json` (the dev server evaluates configs server-side and
ships sample device/user/params/product data alongside) plus
`devServerActions`, the `/__studio/action`, `/__studio/status` and
`/__studio/samples/<project>/<kind>/<id>?platform=` implementation of the
shipping seam. `SurfaceEditor` asks `actions.samples(surface, platform)` for
the open surface and the selected device's platform (`ios`, `android`, none
for Responsive and Desktop) and asks again when the device changes, so the
catalogue comes from the app that surface ships to on that platform. Until
the answer arrives the samples stay empty and pending, never another app's.
A host without `samples` passes them in `StudioSource.samples` instead. A hosted studio swaps the fetch and the
seam, nothing else. `previewUrl(surface)` decides what the preview
iframes load: `/preview/<kind>/<id>` mounts locally, published snapshot URLs
in the dashboard. Both carry `?transport=editor`, which makes the paywall
talk to its parent window, and the studio is that parent.

The studio is a paywall host in the SDK's sense, through `@superwall/host`.
Each `DeviceFrame` answers its paywall's `ping` with the same burst the web
host sends (`template_variables`, `experiment`, `products`,
`template_substitutions_prefix`, `paywall_open`), built from the host state
`SurfaceEditor` assembles: the API's device and user samples (or the host
package's defaults), the selected device frame's `platform`/`deviceModel`/
`osVersion`, the theme as `interfaceStyle`, the chosen locale as
`deviceLocale`, one product per slot with the catalogue's variables (or the
visual editor's example prices for a slot the catalogue cannot price), and
whatever the Variables panel edits on top. Every edit re-sends only what
changed; nothing reloads. A purchase opens a simulated pay sheet inside the
device frame, the one a shopper on that device would see. A Stripe product
bought inside an iOS app goes to Stripe's hosted checkout in Safari on a
device, which the studio does not draw: it asks Abandon, Fail or Complete in
a toast instead. The studio draws only the native sheets: on a teleport page
Apple Pay (unless the surface's `checkout` is `sheet`), on a web surface
Apple Pay when `checkout` is `applePay`, the App Store sheet for a store
product on iOS and the Google Play sheet on Android. Everything else (Stripe's
embedded sheet, Apple Pay switched off or on Android, a Stripe elements form,
a `custom|` product) asks in the same toast, since those checkouts are the
customer's own or Stripe's web pages. A `<StripeCheckout>` form in the studio
is ready at once and its `<PurchaseButton>` hands the purchase to that toast;
Stripe's own fields render nothing there. Paying sends `transaction_complete`
(and `freeTrial_start` with a trial), closing the sheet `transaction_abandon`.
An abandoned or failed purchase also shows a toast naming the product.
Google Play's sheet can fail: tap its payment method for the declining test
card. Apple Pay and the App Store have no such control on a device, so they
never fail here. A purchase made in Safari (a teleport page or a web surface)
ends in that page's own state: the teleport success screen, or straight back
to the app with `completion: "direct"`. How Safari gets back to the app is
switchable under Variables › App › `returnLink` and starts on a universal
link: a tapped Return to App or Back opens the app at once through a
universal link, while `completion: "direct"` always shows Safari's "Open this
page in “App”?" prompt after paying, since no tap opened the link. A URL
scheme alone shows that prompt every time, and with neither the
success screen has no Return to App button and Back stays on the page. When
the bound iOS app's settings have only a URL scheme or nothing, the first
teleport purchase says so in a toast. Back in the app after a teleport
purchase, the "You’re all set." alert shows there. The "◀ App" breadcrumb
under the clock
in Safari goes back to the app, named after the bound app. Opening Apple
Pay or Stripe's sheet warns in a toast when the app's Stripe payment
domains are not set up, or could not be checked; Variables › App ›
`paymentDomains` stands in for what Stripe said (set up, not set up, no
Stripe keys, couldn't check) to see each warning. A completed in-app
purchase ends in the iOS "You’re all set." alert (Android's dialog on an
Android device); **OK** dismisses it and the paywall stays where it is. The
App Store sheet already ends in that alert, with StoreKit's sandbox line.
A reload, a device change or a new surface
closes an open sheet as abandoned and returns to the paywall. Each compare pane has its own sheet.
Every sheet is a drawing answered over the host protocol: nothing reaches
Stripe or a store. Restores, permissions and callbacks still come back as
prompts in the toasts. Nothing about this is specific to the studio: the
paywall cannot tell it from a device.

User attributes the paywall writes (`user_attribute_updated`) stay in the
editor, as the SDK keeps them on a device: every new frame (Reload preview, a
device switch, Compare) starts with them, layered over the samples and under
the Variables panel's edits, so a flow with `entry` resumes where its answers
left off. They live in memory for the open surface only; switching surface or
reloading the page drops them.

## Hosting

The dashboard opens a code-first paywall in this studio instead of the visual
editor. What the library gives a host:

- `snapshotPreviewUrl(urlOf)` — a `previewUrl` that resolves each surface to
  its published snapshot URL and adds `transport=editor`. Set
  `paywallId`, `paywallIdentifier`, `products` and `locales` on each
  `StudioSurface` from the paywall and version records; the studio hosts the
  snapshot from them. `hostStateFor` and `hostPatch` are exported for a host
  that wants to drive a `DeviceFrame` itself.
- One `StudioSurface` per version, told apart by `label` (`"v12 · Live"`)
  and carrying its `version`; `StudioSource.compareHint` names what the
  compare menu offers, and `SurfaceEditor`'s `actions` slot takes the host's
  own controls (a version switcher, say).
- `StudioSource.actions` is the shipping seam: `offered` names the actions
  the host can run (`push`, `promote`, `publish`), `run(surface, { action,
version? }, onStep)` performs one and streams its steps, `status(surface)`
  lists the pushed versions with the live one marked. With none, there is no
  push/promote UI. The pushed versions sit in a picker at the start of the
  action button group, and the studio labels the button **Promote** or
  **Roll back** by where the picked version sits against the live one
  (`promotionDirection`). A host that can only promote (the dashboard, which
  has no project on disk) offers `["promote"]` and a `pick` that switches the
  surface, so the menu collapses to the picker and one button; the local
  studio keeps its own pick and sends a `version` only when one was chosen.
- `Canvas` is the zoomable stage the studio previews on, with
  `useCanvasScale` for what it draws and a `CanvasHandle` ref (`fit`,
  `actualSize`, `zoomStep`, `zoomTo`, `zoom()`, `pan`, `hold`). `inset` sets
  the fit margin (48px by default). `contained` is for a stage inside a page
  that scrolls, such as a chat: a plain wheel scrolls the page, a pinch or
  ctrl-wheel zooms, a finger scrolls the page until the stage is zoomed in,
  and the zoom keys and Space reach it only while it is hovered or focused.
  Resizing the stage refits it, or re-centres it at the zoom it was left at.
  `percent` formats a scale for a zoom readout.
- `chromeFor`, `deviceVariablesFor`, `isWebOnly` and `webViewportFor` are the
  device rules the studio draws with: the frame chrome for a device (none on
  web), the `device` variables a paywall reads, whether a paywall targets only
  web, and the viewport a browser leaves on a device.
- `StudioShell` (`position="absolute"` when the host owns the viewport) is
  the ink stage every screen expects, and it carries the `sw-studio` class
  the stylesheet scopes its base rules to.
- `@superwall/studio/studio.css` is compiled Tailwind v4 output including a
  preflight. Mount it in a shadow root (or an iframe) rather than beside
  another design system — the dashboard does exactly that, and re-registers
  the sheet's `@property` rules at document level, where browsers expect them.
- `@superwall/studio/products` is the pure mapping from a dashboard product
  (the v2 API shape) to the variables a paywall reads (`price`, `periodly`,
  `trialPeriodDays`, `trialPeriodPrice`, …), with amounts in the currency's
  own minor units. `superwall dev` uses it; the dashboard builds its samples
  with its own pricing engine, so the two must be kept in step by hand.
- `@superwall/studio/contract` is a types-only entry: the action, status,
  per-surface samples and app-scheme shapes the CLI implements for the framework's
  preview server, importable from node without DOM types.
  `@superwall/studio/styles.css` is the Tailwind source for hosts that run
  their own v4 pipeline.

## Screens

- **SurfaceList** — every paywall and funnel as a card with a live,
  non-interactive miniature (a real preview at 393×852, scaled).
- **SurfaceEditor** — the paywall alone on an ink stage in one plain device
  frame, with a single bottom toolbar: device switching (`STUDIO_DEVICES`:
  nine devices, iPhone SE to iPad Pro to Pixel to Desktop — each switch also
  flips the mock SDK's platform/model/OS), light/dark simulation, locale
  switching, and a **Variables** button that slides in a right-hand panel of
  controls for the User, Device, Params and Products groups the SDK reports.
  The User group also lists the attributes the paywall wrote (marked
  "Written by the paywall", with **Clear written** to start over) and takes
  any new key through its **Add attribute** row.
  Override changes hot-swap: the next frame loads hidden and crossfades, so
  nothing ever flashes white. Shipping happens here too: an action menu runs
  Push, Publish and Promote beside a picker of the pushed versions, reading
  **Roll back** when the picked one is older than what is live, and a Compare
  menu splits the stage against any pushed version of the paywall (the live one
  marked) or another local one.

## Design

The Application register of the Superwall design system
(superwall.com/design.md): ink-dark chrome always (the _preview_ carries
light/dark, not the studio), hairline seams, mono chips, Manrope 500/400/600
with Roboto Mono micro-labels, teal accent, and paper-flat square geometry —
switches are the only carved-out rounded shape, device frames are plain
rectangles.

Tailwind v4 (`src/styles.css`): design tokens as `@theme` variables (so
`bg-ink`, `text-cream/55`, `border-cream/10` are utilities), layout inline in
components, and only stateful primitives (`.sw-btn`, `.sw-chip`,
`.sw-select`, `.sw-segmented`, `.sw-switch`, `.sw-input`) as component
classes. Runtime dependencies are React (a peer) and `sonner` for toasts —
icons are inlined Lucide-geometry SVGs.

## Develop

This package lives in the [`superwall/superwall`](https://github.com/superwall/superwall)
monorepo. **Read [AGENTS.md](https://github.com/superwall/superwall/blob/main/AGENTS.md)
first** - the conventions in it are decided, not suggested.

```bash
bun install
bun dev               # the studio alone on port 6200, proxied to a running
                      # `superwall dev` (port 6100) in any project — HMR against
                      # real paywalls
bun run build         # dist/ (what `superwall dev` serves) and dist/lib/ (the library)
bun run test
bun run typecheck
```

The workspace `postinstall` builds `dist/`, so a fresh clone of the monorepo
has a studio to serve from the first `superwall dev`.

## License

[Functional Source License](https://github.com/superwall/superwall/blob/main/packages/superwall/LICENSE)
(FSL-1.1-ALv2): use it, modify it, embed it, ship it — anything except
building a competing product with it — and every release becomes Apache 2.0
two years after publication.
