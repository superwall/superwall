import type {
  TIncomingMessage,
  TIncomingMessageTemplateVariables,
  TIncomingMessageTransactionAbandon,
  TIncomingMessageTransactionComplete,
  TOutgoingMessage,
} from "@superwall/protocol";
import { decodeIncomingMessages } from "../bridge/base64";
import { createRuntimeTransport } from "../bridge/transport";
import {
  configFor,
  dismissesOnPurchase,
  normalizePlatform,
  productIdFor,
  type SuperwallConfig,
  type SuperwallPlatform,
} from "../config";
import { createTranslator, languageCandidates, resolveLocale } from "../localization";
import {
  createProductDeriver,
  createSuperwallProduct,
  findProductByStoreId,
  mergeIncomingProducts,
  mergeProductVariables,
  productReferenceFromInput,
  productVariablesFromTemplateVariables,
  productsByReference,
  type SuperwallProduct,
  type SuperwallProductInput,
} from "../products";
import { snapshotPatchFor } from "./incoming";
import { recordFromVariables } from "./variables";
import * as outgoing from "./outgoing";
import { createPurchaseTracker } from "./purchases";
import { createRestoreTracker } from "./restores";
import { callbackStateName, createRequestTracker } from "./requests";
import { trialReminderFor } from "./reminders";
import { buildSuperwallState } from "./state";
import type {
  SuperwallCallbackOptions,
  SuperwallCallbackResult,
  SuperwallEventMap,
  SuperwallEventName,
  SuperwallPurchaseFailure,
  SuperwallRuntimeSnapshot,
  SuperwallSession,
  SuperwallSessionOptions,
  SuperwallTransaction,
} from "./types";

const platformOfDevice = (device: SuperwallRuntimeSnapshot["device"]) =>
  normalizePlatform(typeof device.platform === "string" ? device.platform : undefined);

type HandlerSets = {
  [E in SuperwallEventName]?: Set<(payload: SuperwallEventMap[E]) => void>;
};

type TransactionMessage = TIncomingMessageTransactionComplete | TIncomingMessageTransactionAbandon;

const createSession = (options: SuperwallSessionOptions): SuperwallSession => {
  const transport = options.transport ?? createRuntimeTransport(options.transportKind);
  const listeners = new Set<() => void>();
  const handlers: HandlerSets = {};
  const purchases = createPurchaseTracker();
  const restores = createRestoreTracker();
  const requests = createRequestTracker();
  const derive = createProductDeriver();

  const inline = options.inlineProducts ?? {};
  let raw: readonly SuperwallProduct[] = Object.entries(inline).map(([reference, variables]) => {
    const slot = options.config?.products?.[reference];
    return createSuperwallProduct({
      reference,
      productId: slot === undefined ? undefined : productIdFor(slot),
      variables,
      source: "inline",
    });
  });
  let localeOverride: string | undefined;
  let translator = createTranslator(
    options.config?.localization,
    resolveLocale(undefined, options.config?.localization),
  );
  const seeded = derive(raw, languageCandidates(undefined));

  let authored = options.config;
  let resolvedFor: { config: SuperwallConfig | undefined; platform?: SuperwallPlatform } = {
    config: authored,
  };
  let resolved = authored;
  const resolveConfig = (platform: SuperwallPlatform | undefined) => {
    if (resolvedFor.config !== authored || resolvedFor.platform !== platform) {
      resolvedFor = { config: authored, platform };
      resolved = configFor(authored, platform);
    }
    return resolved;
  };

  let snapshot: SuperwallRuntimeSnapshot = {
    status: "idle",
    config: authored,
    products: seeded,
    productsByReference: productsByReference(seeded),
    variables: {},
    device: {},
    user: {},
    params: {},
    introductoryOffer: {},
    locale: translator.locale,
    permissionStatuses: {},
    callbackStates: {},
    state: buildSuperwallState({ variables: {}, products: [] }),
  };

  const commit = (patch: Partial<SuperwallRuntimeSnapshot>) => {
    if ("config" in patch) authored = patch.config;
    const next = { ...snapshot, ...patch };
    next.config = resolveConfig(platformOfDevice(next.device));
    const deviceLocale = next.device.deviceLocale ?? next.device.deviceLanguageCode;
    const requested =
      localeOverride ?? (typeof deviceLocale === "string" ? deviceLocale : undefined);
    const locale = resolveLocale(requested, next.config?.localization);
    if (locale !== translator.locale || next.config !== snapshot.config) {
      translator = createTranslator(next.config?.localization, locale);
    }

    const products = derive(raw, languageCandidates(requested));
    if (products !== next.products) {
      next.products = products;
      next.productsByReference = productsByReference(products);
    }

    snapshot = {
      ...next,
      locale,
      state: buildSuperwallState({
        variables: next.variables,
        products: next.products,
        paywall: next.paywall,
        lastTransaction: next.lastTransaction,
        permissionStatuses: next.permissionStatuses,
        callbackStates: next.callbackStates,
        introductoryOffer: next.introductoryOffer,
      }),
    };

    for (const listener of listeners) listener();
  };

  const mergeDeliveredProducts = (delivered: TIncomingMessageTemplateVariables["variables"]) => {
    const variables = productVariablesFromTemplateVariables(delivered);
    for (const [reference, values] of variables) {
      const baked = inline[reference];
      if (baked) variables.set(reference, { ...baked, ...values });
    }
    if (variables.size > 0) raw = mergeProductVariables(raw, variables);
  };

  if (options.variables !== undefined) mergeDeliveredProducts(options.variables);

  if (options.variables !== undefined || options.introductoryOffer !== undefined) {
    commit({
      ...(options.variables === undefined
        ? {}
        : {
            variables: options.variables,
            device: recordFromVariables(options.variables, "device"),
            user: recordFromVariables(options.variables, "user"),
            params: recordFromVariables(options.variables, "params"),
          }),
      ...(options.introductoryOffer === undefined
        ? {}
        : { introductoryOffer: options.introductoryOffer }),
    });
  }

  const post = (message: TOutgoingMessage) => {
    transport.postMessage(message);
  };

  const t: SuperwallSession["t"] = (key, values) => translator.t(key, values);

  const emit = <E extends SuperwallEventName>(event: E, payload: SuperwallEventMap[E]) => {
    handlers[event]?.forEach((handler) => handler(payload));
  };

  const devicePlatform = () => platformOfDevice(snapshot.device);

  const resolveProduct = (input: SuperwallProductInput): SuperwallProduct => {
    const reference = productReferenceFromInput(input);
    const existing = snapshot.productsByReference[reference];
    if (existing) return existing;

    const slot = snapshot.config?.products?.[reference];
    if (slot === undefined || typeof input !== "string") return createSuperwallProduct(input);
    return createSuperwallProduct({
      reference,
      productId: productIdFor(slot, devicePlatform()),
      source: "inline",
    });
  };

  const productOfTransaction = (message: TransactionMessage): SuperwallProduct => {
    if (message.product !== undefined) return resolveProduct(message.product);
    return (
      findProductByStoreId(snapshot.products, message.product_identifier) ??
      createSuperwallProduct(message.product_identifier ?? "unknown")
    );
  };

  const withoutPending = (reference: string) =>
    snapshot.pendingPurchase?.reference === reference ? undefined : snapshot.pendingPurchase;

  const recordFailure = (failure: SuperwallPurchaseFailure) => {
    commit({
      pendingPurchase: withoutPending(failure.product.reference),
      lastPurchaseFailure: failure,
    });
  };

  const settleTransaction = (message: TransactionMessage) => {
    const pending = purchases.take(message);
    const product = pending?.product ?? productOfTransaction(message);
    const result: SuperwallTransaction =
      message.event_name === "transaction_complete"
        ? { status: "completed", product, message }
        : { status: "abandoned", product, message };
    pending?.resolve(result);
    commit({
      pendingPurchase: pending
        ? withoutPending(pending.product.reference)
        : snapshot.pendingPurchase,
      lastTransaction: result,
      lastPurchaseFailure: undefined,
    });
  };

  let hostAnswered = false;
  let unconfirmed: Record<string, string> | undefined;

  const handleIncoming = (message: TIncomingMessage) => {
    if (message.event_name === "template_variables") hostAnswered = true;
    switch (message.event_name) {
      case "paywall_open":
        purchases.failAll("superseded");
        break;
      case "products":
        raw = mergeIncomingProducts(raw, message.products);
        break;
      case "template_variables":
        mergeDeliveredProducts(message.variables);
        break;
      case "freeTrial_start": {
        const reminder = trialReminderFor(snapshot.config, message, {
          products: raw,
          t,
          locale: snapshot.locale,
          paywallIdentifier: snapshot.paywall?.identifier,
        });
        if (reminder) post(reminder);
        break;
      }
      case "transaction_complete":
      case "transaction_abandon":
        settleTransaction(message);
        break;
      case "transaction_fail":
      case "transaction_timeout": {
        const pending = purchases.find(message);
        const failure = pending && purchases.fail(pending.product.reference, "unknown");
        if (failure) recordFailure(failure);
        break;
      }
      case "restore_complete":
        restores.settle("restored");
        break;
      case "restore_fail":
        restores.settle("failed");
        break;
      case "permission_result":
        requests.resolvePermission(message);
        break;
      case "callback_result": {
        const name = callbackStateName(requests.resolveCallback(message) ?? message.name);
        commit({
          callbackStates: {
            ...snapshot.callbackStates,
            [name]: { result: message.status, data: message.data },
          },
        });
        break;
      }
      default:
        break;
    }

    const patch = snapshotPatchFor(snapshot, message) ?? {};
    if (message.event_name === "template_variables" && unconfirmed) {
      const user = { ...patch.user, ...unconfirmed };
      unconfirmed = undefined;
      commit({ ...patch, user, variables: { ...patch.variables, user } });
    } else {
      commit(patch);
    }
    emit(message.event_name, message);
    emit("message", message);
  };

  transport.addListener(handleIncoming);

  const requestCallback = <TData extends Record<string, unknown>>(
    name: string,
    callbackOptions: SuperwallCallbackOptions = {},
  ): Promise<SuperwallCallbackResult<TData>> => {
    const behavior = callbackOptions.behavior ?? "blocking";
    const { requestId, result } = requests.callback(name, behavior);
    post(
      outgoing.requestCallback({ requestId, name, behavior, variables: callbackOptions.variables }),
    );
    // TData is the caller's claim about the SDK-owned payload — the same
    // unverifiable-claim seam as `createSuperwallSession`.
    return result as Promise<SuperwallCallbackResult<TData>>;
  };

  return {
    on: (event, handler) => {
      const set = handlers[event] ?? new Set<typeof handler>();
      if (!handlers[event]) Object.assign(handlers, { [event]: set });
      set.add(handler);
      return () => {
        set.delete(handler);
      };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    t,
    setLocale: (locale) => {
      localeOverride = locale;
      commit({});
    },
    configure: (config) => {
      if (config !== authored) commit({ config });
    },
    start: (startOptions = {}) => {
      if (snapshot.status !== "listening") {
        transport.startListening();
        commit({ status: "listening" });
      }
      if (startOptions.sendPing) post(outgoing.ping());
    },
    postMessage: post,
    accept: (messages) => {
      for (const message of messages) transport.accept(message);
    },
    accept64: (message) => {
      let decoded: TIncomingMessage[];
      try {
        decoded = decodeIncomingMessages(message);
      } catch (error) {
        options.onDecodeError?.(error);
        return;
      }
      for (const entry of decoded) transport.accept(entry);
    },
    close: () => post(outgoing.close()),
    restore: () => {
      const result = restores.begin();
      post(outgoing.restore());
      return result;
    },
    openUrl: (url, urlOptions = {}) => post(outgoing.openUrl(url, urlOptions.browserType)),
    openExternalUrl: (url) => post(outgoing.openExternalUrl(url)),
    openDeepLink: (link) => post(outgoing.openDeepLink(link)),
    customAction: (name) => post(outgoing.custom(name)),
    customPlacement: (name, params = {}) => post(outgoing.customPlacement(name, params)),
    setUserAttributes: (attributes) => {
      const entries = Object.entries(attributes).map(([key, value]) => ({
        key,
        value: String(value),
      }));
      if (entries.length === 0) return;
      post(outgoing.userAttributeUpdated(entries));
      const written = Object.fromEntries(entries.map(({ key, value }) => [key, value]));
      if (!hostAnswered) unconfirmed = { ...unconfirmed, ...written };
      const user = { ...snapshot.user, ...written };
      commit({ user, variables: { ...snapshot.variables, user } });
    },
    requestStoreReview: (reviewType) => post(outgoing.requestStoreReview(reviewType)),
    pageView: (input) => post(outgoing.pageView(input)),
    hapticFeedback: (hapticType) => post(outgoing.hapticFeedback(hapticType)),
    requestPermission: (permissionType) => {
      const { requestId, result } = requests.permission(permissionType);
      post(outgoing.requestPermission(permissionType, requestId));
      return result;
    },
    requestCallback,
    purchase: (input, purchaseOptions = {}) => {
      const product = resolveProduct(input);
      const result = purchases.begin(product);
      commit({
        pendingPurchase: { reference: product.reference, product },
        lastPurchaseFailure: undefined,
      });
      post(
        outgoing.purchase(
          product,
          dismissesOnPurchase(purchaseOptions.postPurchase ?? snapshot.config?.postPurchase),
        ),
      );
      return result;
    },
  };
};

// TProduct is the caller's claim about what host-delivered products look like;
// the host owns the values, so the claim is applied here, once.
export const createSuperwallSession = <TProduct extends SuperwallProduct = SuperwallProduct>(
  options: SuperwallSessionOptions = {},
): SuperwallSession<TProduct> => {
  const session: SuperwallSession = createSession(options);
  return session as SuperwallSession<TProduct>;
};

export { PING_VERSION, type PageViewInput } from "./outgoing";
export type { CallbackBehavior } from "./requests";
export {
  buildSuperwallState,
  type BuildSuperwallStateOptions,
  type SuperwallCallbackState,
  type SuperwallCallbackStates,
  type SuperwallPermissionStatuses,
  type SuperwallSdkState,
} from "./state";
export * from "./types";
export {
  recordFromVariables,
  type SuperwallCapability,
  type SuperwallCustomerInfo,
  type SuperwallDeviceEntitlement,
  type SuperwallDeviceTransaction,
  type SuperwallDeviceVariables,
  type SuperwallExperiment,
  type SuperwallPlacementParams,
  type SuperwallSafeAreaInsets,
  type SuperwallUserVariables,
} from "./variables";
