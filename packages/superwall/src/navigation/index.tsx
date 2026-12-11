import * as React from "react";
import {
  checkoutModeOf,
  detectSuperwallHost,
  teleportOf,
  type SuperwallDeviceVariables,
  type SuperwallPlacementParams,
  type SuperwallUserVariables,
} from "@superwall/runtime";
import { readTeleportBoot, seedTeleportUrl } from "../checkout/teleport/boot";
import { teleportFor } from "../checkout/teleport/flow";
import { restoreTeleportSession } from "../checkout/teleport/page";
import {
  leavesInlineTeleport,
  provideInlineRouter,
  studioInterceptsReturn,
  studioShowsWebHalf,
  studioTakesBack,
} from "../checkout/teleport/studio";
import { flowQuery } from "../checkout/teleport/teleporter";
import { useHostStateArrived, useSuperwallSession } from "../provider/context";
import {
  freeze,
  remainingAnimationMs,
  stillness,
  thaw,
  TRANSITION_CAP,
  TRANSITION_MS,
} from "./animation";
import { readRouteAssets, warmAssets, whenIdle } from "./assets";
import { whileEntering } from "./replay";
import { createQueryStore, QueryStoreContext, type QueryHistory, type QueryStore } from "./query";
import type { StyleWithVariables } from "../css";
import "./routes.css";

export { TRANSITION_MS } from "./animation";

export {
  createParser,
  parseAsArrayOf,
  parseAsBoolean,
  parseAsFloat,
  parseAsInteger,
  parseAsString,
  parseAsStringEnum,
  useQueryState,
  type Parser,
  type ParserSpec,
  type ParserWithDefault,
  type QueryHistory,
  type QueryStateOptions,
  type QueryUpdate,
  type SetQueryState,
} from "./query";

export { replayStack } from "./replay";

export interface SuperwallRoutes {}

export type RouteName = keyof SuperwallRoutes extends never
  ? string
  : Extract<keyof SuperwallRoutes, string>;

type BuiltInTransition = "push" | "slide" | "fade" | "shift" | "none";

/**
 * A built-in, or any name you define yourself in CSS. The router only stamps
 * the name onto `data-sw-transition`; what it does is up to the stylesheet, and
 * how long it runs is read back off the running animations.
 */
export type Transition = BuiltInTransition | (string & {});

export type NavigateOptions = {
  /** The transition for this navigation, overriding the route's and the paywall's. */
  transition?: Transition;
  /**
   * Continue the flow on the web from this route: inside an iOS app the route
   * opens in the shopper's browser instead of being pushed. Needs `teleport`
   * in `definePaywall`; anywhere teleport can't run the route is pushed as
   * usual. A push to `teleport.route` teleports without it; `false` pushes
   * it in the app instead, such as when `useApplePay().available` is `false`.
   * Default: teleport only a push to `teleport.route`.
   */
  teleport?: boolean;
};

export type Router = {
  /** The route currently on top. */
  name: RouteName;
  /** How many routes are stacked underneath this one. */
  depth: number;
  /** Adds a route on top; the one below it stays mounted. */
  push: (route: RouteName, options?: NavigateOptions) => void;
  /** Swaps the top route, so going back skips the one it replaced. */
  replace: (route: RouteName, options?: NavigateOptions) => void;
  /**
   * Goes back one route. A no-op at the first, except on the web half of a
   * teleport, where it returns to the app.
   */
  back: () => void;
  /** Whether anything is underneath the current route, or, on the web half of a teleport, the app. */
  canGoBack: () => boolean;
  /** Goes back `count` routes, stopping at the first (on a teleport's web half, returning to the app). */
  dismiss: (count?: number) => void;
  /** Returns to the first route. */
  dismissAll: () => void;
  /** Goes back to `route` if it is in the stack, otherwise replaces the current one. */
  dismissTo: (route: RouteName, options?: NavigateOptions) => void;
  /**
   * Replaces the whole stack with `routes`, the last on top, without a
   * transition. Routes it shares with the current stack stay mounted, and
   * going back walks down the rest with their own transitions. An empty list
   * returns to the first route.
   */
  reset: (routes: readonly RouteName[]) => void;
};

export type RouteModule = {
  /** The route component, the default export of a file in `app/`. */
  default: React.ComponentType;
  /** This route's own transition, overriding the paywall's. */
  transition?: Transition;
};

export type RouteMap = Record<string, RouteModule>;

/** What the host has told the paywall by its first render, for `entry` to decide on. */
export type EntryVariables = {
  /** The user's attributes, as `useUser()` returns them. Read one with `readAttribute`. */
  user: SuperwallUserVariables;
  /** The device variables the host sent (platform, locale, osVersion, …). */
  device: SuperwallDeviceVariables;
  /** The params the app passed to the placement that presented this surface. */
  params: SuperwallPlacementParams;
};

/**
 * The stack a surface opens on, bottom to top, or a single route. Exported as
 * `entry` from `app/layout.tsx` and called once before the first render, with
 * the host's first state already in: a surface with `entry` renders nothing
 * until that state arrives, or `HOST_STATE_TIMEOUT_MS` passes. Return `[]` or
 * `"index"` to open as usual.
 */
export type Entry = (variables: EntryVariables) => RouteName | readonly RouteName[];

export const INITIAL_ROUTE = "index";

type Direction = "forward" | "back";

type StackEntry = {
  key: number;
  name: RouteName;
  transition?: Transition;
};

type Nav = {
  entries: StackEntry[];
  exiting?: StackEntry;
  direction: Direction;
  transition?: Transition;
  sync: QueryHistory | "skip";
  hold?: boolean;
  interrupted?: boolean;
  /** The `reset` this state came from; page views wait for the latest one to commit. */
  reset?: number;
};

export const NAV_KEY = "sw_nav";

const isRoute = (routes: RouteMap, name: string): name is RouteName => Object.hasOwn(routes, name);

const parseStack = (value: string | null, routes: RouteMap): RouteName[] | undefined => {
  if (value === null || value === "") return [INITIAL_ROUTE];
  const names: RouteName[] = [];
  for (const name of value.split(",")) {
    if (!isRoute(routes, name)) return undefined;
    names.push(name);
  }
  return names;
};

const askedStack = (routes: RouteMap): RouteName[] | undefined => {
  const value = new URLSearchParams(window.location.search).get(NAV_KEY);
  return value ? parseStack(value, routes) : undefined;
};

const variablesOf = (session: ReturnType<typeof useSuperwallSession>): EntryVariables => {
  const { user, device, params } = session.getSnapshot();
  return { user, device, params };
};

const enteredStack = (
  entry: Entry | undefined,
  routes: RouteMap,
  variables: EntryVariables,
): RouteName[] => {
  if (!entry) return [INITIAL_ROUTE];
  let chosen: unknown;
  try {
    chosen = whileEntering(Object.keys(routes), () => entry(variables));
  } catch (error) {
    console.error(`The layout's entry() threw, so the paywall opens on "${INITIAL_ROUTE}":`, error);
    return [INITIAL_ROUTE];
  }
  const names: readonly unknown[] | undefined =
    typeof chosen === "string" ? [chosen] : Array.isArray(chosen) ? chosen : undefined;
  if (names?.length === 0) return [INITIAL_ROUTE];
  if (
    names?.every((name): name is RouteName => typeof name === "string" && isRoute(routes, name))
  ) {
    return [...names];
  }
  console.warn(
    `The layout's entry() returned ${JSON.stringify(chosen)}, which is not a stack of routes, so the paywall opens on "${INITIAL_ROUTE}". Available routes: ${Object.keys(routes).join(", ")}`,
  );
  return [INITIAL_ROUTE];
};

const serializeStack = (entries: readonly StackEntry[]): string | null =>
  entries.length === 1 && entries[0].name === INITIAL_ROUTE
    ? null
    : entries.map((entry) => entry.name).join(",");

const sameStack = (entries: readonly StackEntry[], names: readonly string[]): boolean =>
  entries.length === names.length && entries.every((entry, index) => entry.name === names[index]);

const sharedDepth = (entries: readonly StackEntry[], names: readonly string[]): number => {
  let shared = 0;
  while (
    shared < names.length &&
    shared < entries.length &&
    names[shared] === entries[shared].name
  ) {
    shared++;
  }
  return shared;
};

const RouterContext = React.createContext<Router | null>(null);
const FocusContext = React.createContext<boolean>(true);

export const useRouter = (): Router => {
  const router = React.useContext(RouterContext);
  if (!router) {
    throw new Error("useRouter() must be used inside a paywall mounted by superwall");
  }
  return router;
};

export const useIsFocused = (): boolean => React.useContext(FocusContext);

export type PaywallRouterProps = {
  /** Every route in the surface, keyed by name. The build generates this. */
  routes: RouteMap;
  /** Wraps the whole stack, from the surface's `app/layout.tsx`. */
  Layout?: React.ComponentType<React.PropsWithChildren>;
  /**
   * The stack to open on, from the `entry` export of `app/layout.tsx`. When set, the router renders
   * nothing until the host's first state arrives (or `HOST_STATE_TIMEOUT_MS` passes); without it the
   * router renders at once. A `?sw_nav=` stack in the URL wins, and opens without waiting.
   */
  entry?: Entry;
  /** Names this stack in the `page_view` events the SDK receives. */
  navigationId?: string;
  /** The paywall's default transition. Defaults to `push`. */
  transition?: Transition;
  /** Keeps the stack and `useQueryState` in the URL. Defaults to on with web checkout. */
  queryState?: boolean;
  /** Called with each route the paywall lands on, after it is reported. */
  onNavigate?: (route: string) => void;
};

type LayerState = "active" | "behind" | "below" | "exiting";

export const PaywallRouter = (props: PaywallRouterProps) => {
  seedTeleportUrl(Object.keys(props.routes));
  const arrived = useHostStateArrived();
  if (props.entry && !arrived && !askedStack(props.routes)) return null;
  return <Router {...props} />;
};

const Router = ({
  routes,
  Layout,
  entry: chooseStack,
  navigationId = "paywall",
  transition: fallback = "push",
  queryState,
  onNavigate,
}: PaywallRouterProps) => {
  const session = useSuperwallSession();
  const [store] = React.useState<QueryStore>(() =>
    createQueryStore(
      (queryState ??
        (checkoutModeOf(session.getSnapshot().config?.checkout) !== undefined ||
          readTeleportBoot() !== undefined)) &&
        !detectSuperwallHost(),
      readTeleportBoot()?.query,
    ),
  );

  const [nav, setNav] = React.useState<Nav>(() => ({
    entries: (askedStack(routes) ?? enteredStack(chooseStack, routes, variablesOf(session))).map(
      (name, key) => ({ key, name }),
    ),
    direction: "forward",
    sync: "replace",
  }));

  const { entries, exiting, direction } = nav;

  const known = React.useRef(routes);
  known.current = routes;
  const choose = React.useRef(chooseStack);
  choose.current = chooseStack;
  const [presentation, setPresentation] = React.useState(() => ({
    open: !detectSuperwallHost() || session.getSnapshot().paywall !== undefined,
    opens: 0,
  }));
  const notify = React.useRef(onNavigate);
  notify.current = onNavigate;
  const nextKey = React.useRef(entries.length);
  const layers = React.useRef<HTMLDivElement>(null);
  const resets = React.useRef(0);
  const landing = React.useRef<number | undefined>(undefined);
  const inTransition = React.useRef(false);

  const top = entries[entries.length - 1];

  const router = React.useMemo<Router>(() => {
    const resolve = (name: string): RouteName => {
      if (isRoute(known.current, name)) return name;
      throw new Error(
        `Unknown route "${name}". Available routes: ${Object.keys(known.current).join(", ")}`,
      );
    };

    const go = (name: string, options: NavigateOptions | undefined, keep: number | undefined) => {
      const target = resolve(name);
      const { teleport, ...navigation } = options ?? {};
      const teleporter = teleportFor(session);
      const teleportRoute = teleportOf(session.getSnapshot().config?.teleport)?.route;
      if (
        (teleport ?? target === teleportRoute) &&
        teleporter.kind === "app" &&
        teleporter.available()
      ) {
        void teleporter.begin({ route: target, query: flowQuery(store) });
        return;
      }
      const key = nextKey.current++;
      const interrupted = inTransition.current;
      landing.current = undefined;
      freeze(layers.current);
      setNav((current) => {
        const kept = keep === undefined ? current.entries : current.entries.slice(0, keep);
        return {
          entries: [...kept, { key, name: target, ...navigation }],
          exiting:
            kept.length === current.entries.length
              ? undefined
              : current.entries[current.entries.length - 1],
          direction: "forward",
          sync: keep === undefined ? "push" : "replace",
          interrupted,
        };
      });
    };

    const popBy = (count: number) => {
      const teleporter = teleportFor(session);
      if (entries.length === 1 && teleporter.kind === "page") {
        teleporter.returnToApp("closed");
        return;
      }
      const removing = Math.min(Math.max(Math.trunc(count), 1), entries.length - 1);
      if (removing >= 1 && studioInterceptsReturn(session, entries.length - removing - 1)) return;
      landing.current = undefined;
      freeze(layers.current);
      setNav((current) => {
        const removed = Math.min(Math.max(Math.trunc(count), 1), current.entries.length - 1);
        if (removed < 1) return current;
        const depth = current.entries.length - removed - 1;
        return {
          entries: current.entries.slice(0, current.entries.length - removed),
          exiting: current.entries[current.entries.length - 1],
          direction: "back",
          sync: "replace",
          ...(leavesInlineTeleport(session, depth) ? { transition: "none", hold: true } : {}),
        };
      });
    };

    return {
      name: top.name,
      depth: entries.length - 1,
      push: (name, options) => go(name, options, undefined),
      replace: (name, options) => go(name, options, entries.length - 1),
      back: () => popBy(1),
      canGoBack: () => entries.length > 1 || readTeleportBoot() !== undefined,
      dismiss: (count = 1) => popBy(count),
      dismissAll: () => popBy(Number.MAX_SAFE_INTEGER),
      dismissTo: (name, options) => {
        const target = resolve(name);
        const at = entries.findIndex((entry) => entry.name === target);
        if (at === entries.length - 1) return;
        if (at === -1) go(target, options, entries.length - 1);
        else popBy(entries.length - 1 - at);
      },
      reset: (names) => {
        const targets: RouteName[] = names.length === 0 ? [INITIAL_ROUTE] : names.map(resolve);
        const keys = targets.map(() => nextKey.current++);
        const reset = ++resets.current;
        landing.current = reset;
        setNav((current) => {
          if (sameStack(current.entries, targets)) return { ...current, reset };
          const shared = sharedDepth(current.entries, targets);
          return {
            entries: [
              ...current.entries.slice(0, shared),
              ...targets.slice(shared).map((name, index) => ({ key: keys[shared + index], name })),
            ],
            direction: targets.length < current.entries.length ? "back" : "forward",
            transition: "none",
            sync: "replace",
            reset,
          };
        });
      },
    };
  }, [entries, top, session, store]);

  const current = React.useRef(router);
  current.current = router;

  React.useEffect(() => {
    const knownRoute = (route: string): RouteName => {
      if (!isRoute(known.current, route))
        throw new Error(
          `Unknown route "${route}". Available routes: ${Object.keys(known.current).join(", ")}`,
        );
      return route;
    };
    return provideInlineRouter(session, {
      check: (route) => {
        knownRoute(route);
      },
      push: (route) =>
        current.current.push(knownRoute(route), { transition: "none", teleport: false }),
      back: (count) => current.current.dismiss(count),
    });
  }, [session]);

  React.useLayoutEffect(() => {
    if (!detectSuperwallHost()) return;
    const offOpen = session.on("paywall_open", () =>
      setPresentation((was) => (was.open ? was : { open: true, opens: was.opens + 1 })),
    );
    const offClose = session.on("paywall_close", () => {
      setPresentation((was) => (was.open ? { ...was, open: false } : was));
      current.current.reset(
        askedStack(known.current) ??
          enteredStack(choose.current, known.current, variablesOf(session)),
      );
    });
    return () => {
      offOpen();
      offClose();
    };
  }, [session]);

  React.useEffect(
    () =>
      session.on("back_button_input", () => {
        if (inTransition.current) return;
        if (studioTakesBack(session)) return;
        if (!current.current.canGoBack()) {
          session.close();
          return;
        }
        inTransition.current = true;
        current.current.back();
      }),
    [session],
  );

  React.useEffect(() => {
    const teleporter = teleportFor(session);
    if (teleporter.kind === "app") teleporter.landed(top.name, entries.length - 1);
  }, [session, top.name, entries.length]);

  React.useEffect(() => {
    if (readTeleportBoot() === undefined) return;
    const follow = () => {
      const query = readTeleportBoot()?.query ?? {};
      const changed = Object.entries(query).filter(([key, value]) => store.get(key) !== value);
      if (changed.length > 0) store.set(Object.fromEntries(changed), "replace");
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [store]);

  React.useEffect(() => {
    const boot = readTeleportBoot();
    if (!boot?.loadSession) return;
    let pending = true;
    let mounted = true;
    let stopFilling: (() => void) | undefined;
    const load = () => {
      const key = session.getSnapshot().device.publicApiKey;
      if (!pending || typeof key !== "string" || key === "") return;
      pending = false;
      void restoreTeleportSession(boot, key, store, session).then((stop) => {
        if (mounted) stopFilling = stop;
        else stop();
      });
    };
    const unsubscribe = session.subscribe(load);
    load();
    return () => {
      pending = false;
      mounted = false;
      unsubscribe();
      stopFilling?.();
    };
  }, [session, store]);

  React.useEffect(() => {
    if (nav.sync === "skip") return;
    store.set({ [NAV_KEY]: serializeStack(nav.entries) }, nav.sync);
  }, [nav, store]);

  const navParam = React.useSyncExternalStore(
    store.subscribe,
    () => store.get(NAV_KEY),
    () => store.get(NAV_KEY),
  );

  React.useEffect(() => {
    const names = parseStack(store.get(NAV_KEY), known.current) ?? [INITIAL_ROUTE];
    if (sameStack(entries, names)) return;
    const shared = sharedDepth(entries, names);
    const added = names.slice(shared).map((name) => ({ key: nextKey.current++, name }));
    landing.current = undefined;
    freeze(layers.current);
    setNav({
      entries: [...entries.slice(0, shared), ...added],
      exiting: shared < entries.length ? entries[entries.length - 1] : undefined,
      direction: names.length < entries.length ? "back" : "forward",
      sync: "skip",
    });
  }, [navParam, entries, store]);

  const name = router.name;
  const depth = router.depth;
  const previous = React.useRef<{ name: string; depth: number; at: number } | undefined>(undefined);

  const reported = React.useRef<number | undefined>(undefined);
  const announced = React.useRef<number | undefined>(undefined);

  React.useEffect(() => {
    if (!presentation.open) return;
    if (landing.current !== undefined && landing.current !== nav.reset) return;
    landing.current = undefined;
    const fresh = announced.current !== presentation.opens;
    if (!fresh && reported.current === top.key) return;
    announced.current = presentation.opens;
    reported.current = top.key;
    notify.current?.(name);

    const before = fresh ? undefined : previous.current;
    const now = Date.now();
    session.pageView({
      type: before ? direction : "entry",
      name,
      navigationId,
      position: depth,
      previousName: before?.name,
      previousPosition: before?.depth,
      timeOnPreviousMs: before ? now - before.at : undefined,
    });
    previous.current = { name, depth, at: now };
  }, [top.key, nav.reset, name, depth, direction, navigationId, session, presentation]);

  const warmed = React.useRef<Set<string>>(new Set());
  const opened = React.useRef(entries.map((entry) => entry.name));
  React.useEffect(() => {
    const map = readRouteAssets();
    const openedAssets = opened.current.flatMap((route) => map[route] ?? []);
    if (readTeleportBoot() !== undefined) {
      warmAssets(openedAssets, warmed.current);
      return;
    }
    warmAssets([...(map["*"] ?? []), ...openedAssets], warmed.current);
    return whenIdle(() => {
      for (const list of Object.values(map)) warmAssets(list, warmed.current);
    });
  }, []);

  const transitionOf = (entry: StackEntry): Transition =>
    entry.transition ?? routes[entry.name]?.transition ?? fallback;

  const hold = nav.hold === true;
  const moving =
    nav.transition ?? (direction === "back" && exiting ? transitionOf(exiting) : transitionOf(top));

  const [movement, setMovement] = React.useState(0);
  const [settled, setSettled] = React.useState(true);
  const animated = React.useRef(top.key);

  inTransition.current = !settled || animated.current !== top.key;

  React.useLayoutEffect(() => {
    if (animated.current === top.key) return;
    animated.current = top.key;
    setMovement((count) => count + 1);
    setSettled(false);
  }, [top.key]);

  React.useLayoutEffect(() => {
    if (settled) return;
    const container = layers.current;
    const done = () => {
      thaw(container);
      setSettled(true);
    };

    const teleporter = teleportFor(session);
    if (hold && teleporter.kind === "app" && studioShowsWebHalf(session)) {
      const stop = teleporter.subscribe(() => {
        if (studioShowsWebHalf(session)) return;
        stop();
        done();
      });
      return stop;
    }

    if (moving === "none" || stillness()) {
      done();
      return;
    }

    const started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      const elapsed = performance.now() - started;
      const remaining = remainingAnimationMs(container) ?? TRANSITION_MS - elapsed;
      timer = setTimeout(done, Math.max(0, Math.min(remaining, TRANSITION_CAP - elapsed)));
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [movement, settled, moving, hold, session]);

  const phaseOf = (state: LayerState): string | undefined => {
    if (settled) return undefined;
    if (state === "active") return direction === "back" ? "return" : "enter";
    if (state === "exiting") return direction === "back" ? "leave" : "recede";
    if (state === "behind") {
      return direction === "forward" && !(exiting && moving === "push" && !nav.interrupted)
        ? "recede"
        : undefined;
    }
    return undefined;
  };

  const render = (entry: StackEntry, state: LayerState, layer: number) => {
    const module = routes[entry.name];
    if (!module) return null;
    const Component = module.default;
    const focused = state === "active";
    return (
      <div
        key={entry.key}
        style={{ zIndex: layer }}
        data-sw-route={entry.name}
        data-sw-state={state}
        data-sw-direction={direction}
        data-sw-transition={state === "below" ? "none" : moving}
        data-sw-phase={phaseOf(state)}
        data-sw-settled={settled ? "" : undefined}
        inert={!focused}
      >
        <FocusContext.Provider value={focused}>
          <Component />
        </FocusContext.Provider>
      </div>
    );
  };

  const stateOf = (index: number): LayerState =>
    index === entries.length - 1 ? "active" : index === entries.length - 2 ? "behind" : "below";

  const layerStyle: StyleWithVariables = { "--sw-transition": `${TRANSITION_MS}ms` };

  const stack = (
    <div ref={layers} data-sw-routes="" style={layerStyle}>
      {[
        ...entries.map((entry, index) => render(entry, stateOf(index), index + 1)),
        exiting && !settled
          ? render(
              exiting,
              "exiting",
              direction === "back" ? entries.length + 1 : entries.length - 1,
            )
          : null,
      ]}
    </div>
  );

  return (
    <QueryStoreContext.Provider value={store}>
      <RouterContext.Provider value={router}>
        <div data-sw-root="">
          <div data-sw-content="">{Layout ? <Layout>{stack}</Layout> : stack}</div>
        </div>
      </RouterContext.Provider>
    </QueryStoreContext.Provider>
  );
};
