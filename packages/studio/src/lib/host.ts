import {
  createHostState,
  DEFAULT_PARAMS,
  DEFAULT_USER,
  defaultDevice,
  type HostProduct,
  type HostState,
  type HostVariables,
} from "@superwall/host";
import type { Samples, StudioSurface } from "./surfaces";
import type { SampleDefaults, VariableOverrides } from "./variables";

export type HostInputs = {
  surface: StudioSurface;
  defaults: SampleDefaults;
  sourceSamples?: SampleDefaults;
  samples: Samples;
  written?: HostVariables;
  frame?: Record<string, unknown>;
  theme: "light" | "dark";
  locale?: string;
  edited: VariableOverrides;
  applePayPlatform?: unknown;
};

export const studioDefaults = (): SampleDefaults => ({
  device: defaultDevice(),
  user: DEFAULT_USER,
  params: DEFAULT_PARAMS,
});

export const previewDevice = (device: HostVariables): HostVariables => {
  const { publicApiKey: _key, localResourceIds: _localResourceIds, ...rest } = device;
  return rest;
};

const PRESET_OWNED = ["simulatorModel", "safeAreaInsets", "interfaceType", "isMac"] as const;

const sampledDevice = (
  device: HostVariables | undefined,
  frame: Record<string, unknown> | undefined,
): HostVariables | undefined => {
  if (device === undefined || frame === undefined) return device;
  const rest = { ...device };
  for (const key of PRESET_OWNED) delete rest[key];
  return rest;
};

export const applePayOn = (platform: unknown, edited: unknown): boolean =>
  typeof edited === "boolean" ? edited : platform !== "Android";

export const withApplePayOverride = (
  device: HostVariables,
  edited: HostVariables | undefined,
  platform: unknown = device.platform,
): HostVariables => ({
  ...device,
  isApplePayAvailable: applePayOn(platform, edited?.isApplePayAvailable),
});

const deviceProductId = (productId: string, catalog: Samples["catalog"]): string => {
  const stores =
    catalog !== undefined && Object.hasOwn(catalog, productId)
      ? catalog[productId]?.stores
      : undefined;
  const customOnly =
    stores !== undefined && stores.length > 0 && stores.every((store) => store === "custom");
  return customOnly ? `custom|${productId}` : productId;
};

export const hostStateFor = ({
  surface,
  defaults,
  sourceSamples,
  samples,
  written,
  frame,
  theme,
  locale,
  edited,
  applePayPlatform,
}: HostInputs): HostState => {
  const device: HostVariables = previewDevice({
    ...sampledDevice(defaults.device, frame),
    ...sampledDevice(sourceSamples?.device, frame),
    ...sampledDevice(samples.device, frame),
    ...frame,
    interfaceStyle: theme === "dark" ? "Dark" : "Light",
    ...(locale ? { deviceLocale: locale, deviceLanguageCode: locale.split(/[-_]/)[0] } : {}),
    ...edited.device,
  });
  const user: HostVariables = {
    ...defaults.user,
    ...sourceSamples?.user,
    ...samples.user,
    ...written,
    ...edited.user,
  };
  const params: HostVariables = {
    ...defaults.params,
    ...sourceSamples?.params,
    ...edited.params,
  };
  const products: HostProduct[] = Object.entries(surface.products ?? {}).map(
    ([reference, productId]) => ({
      reference,
      productId: deviceProductId(productId, samples.catalog),
      variables: {
        ...samples.products?.[productId],
        ...edited.products?.[reference],
      },
    }),
  );
  return createHostState({
    paywallId: surface.paywallId ?? "0",
    paywallIdentifier: surface.paywallIdentifier ?? surface.id,
    device: withApplePayOverride(device, edited.device, applePayPlatform ?? device.platform),
    user,
    params,
    products,
    introductoryOfferEligible: edited.introductoryOfferEligible,
  });
};
