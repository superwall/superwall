export type StudioActionName = "push" | "promote" | "publish";

export type StudioActionRequest = { action: StudioActionName; version?: number };

export type StudioActionResult =
  | { ok: true; version: number; live: boolean }
  | { ok: false; error: string };

export type StudioActionProgress = (step: string, state: "start" | "done") => void;

export type StudioVersion = {
  version: number;
  url: string;
  live: boolean;
  pushedAt?: string;
};

export type StudioStatus = {
  paywallId?: string;
  identifier?: string;
  versions?: StudioVersion[];
  active?: boolean;
  updatedAt?: string;
  unreachable?: string;
};

export type ProductStore = "app-store" | "play-store" | "stripe" | "custom";

export type ProductListing = {
  name?: string;
  stores?: readonly ProductStore[];
};

export type PaymentDomain = {
  domain: string;
  livemode: boolean;
  ready: boolean;
  reason?: string;
};

export type PaymentDomains =
  | { stripe: "configured"; domains: PaymentDomain[] }
  | { stripe: "not_configured" }
  | { unreachable: string };

export type ReturnLink = "universal" | "scheme" | "none";

export type Samples = {
  device?: Record<string, unknown>;
  user?: Record<string, unknown>;
  products?: Record<string, Record<string, unknown>>;
  catalog?: Record<string, ProductListing>;
  appName?: string;
  appIcon?: string;
  returnLink?: ReturnLink;
  paymentDomains?: PaymentDomains;
  live?: { device: boolean; user: boolean };
  unreachable?: string;
};

export type AppScheme = {
  scheme?: string;
  source?: "dashboard" | "app";
  blocksLocalNetworking?: string;
};

export type StudioScreenshot = {
  label: string;
  url: string;
};

export type StudioUpdateKind = "patch" | "minor" | "major";

export type StudioUpdate = {
  current: string;
  latest: string;
  kind: StudioUpdateKind;
  command: string;
  notes: string;
};
