import * as React from "react";
import { toast, Toaster } from "sonner";
import type { HostDelegate, HostVariables, TOutgoingMessage } from "@superwall/host";
import {
  AlertTriangleIcon,
  BellIcon,
  BoltIcon,
  CartIcon,
  CheckCircleIcon,
  CompassIcon,
  ExternalIcon,
  InfoCircleIcon,
  RotateIcon,
  SmartphoneIcon,
  StarIcon,
  UserIcon,
  XIcon,
  type IconComponent,
} from "./icons";
import { InlineCode } from "./InlineCode";
import {
  NotificationPreview,
  type NotificationApp,
  type NotificationPlatform,
} from "./NotificationPreview";
import { DEFAULT_DEVICE_ID, deviceById, notificationScreenFor } from "../lib/devices";
import { noticeFor, type EventNotice, type PaywallMessageName } from "../lib/notices";
import { createPurchaseSheetStore, type PurchaseSheetStore } from "../lib/purchaseSheet";
import { createTeleportTracker, tappedProductOf, type TeleportTracker } from "../lib/teleport";
import { timeUntil } from "../lib/time";

const TINT: Record<EventNotice["tone"], string> = {
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
};

const ICON: Partial<Record<PaywallMessageName, IconComponent>> = {
  purchase: CartIcon,
  transaction_complete: CheckCircleIcon,
  freeTrial_start: CheckCircleIcon,
  transaction_abandon: AlertTriangleIcon,
  transaction_fail: AlertTriangleIcon,
  close: XIcon,
  restore: RotateIcon,
  restore_complete: CheckCircleIcon,
  restore_fail: AlertTriangleIcon,
  open_url: ExternalIcon,
  open_url_external: ExternalIcon,
  open_deep_link: ExternalIcon,
  initiate_web_checkout: CartIcon,
  open_payment_sheet: CartIcon,
  custom_placement: BoltIcon,
  custom: BoltIcon,
  request_permission: BoltIcon,
  request_callback: BoltIcon,
  request_store_review: StarIcon,
  user_attribute_updated: UserIcon,
};

const SURFACE = "rounded-sm border border-border bg-popover font-sans text-sm text-foreground";

export const ToastCard = ({
  icon: Icon,
  tone,
  children,
  description,
  actions,
}: React.PropsWithChildren<{
  icon: IconComponent;
  tone: EventNotice["tone"];
  description?: React.ReactNode;
  actions?: React.ReactNode;
}>) => (
  <div className={`w-90 max-w-[calc(100vw-2rem)] py-3 ps-[calc(--spacing(3)-1px)] pe-3 ${SURFACE}`}>
    <div className="grid grid-cols-[0.875rem_1fr] items-start gap-x-2">
      <span className={`flex h-5 items-center justify-center ${TINT[tone]}`}>
        <Icon />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium break-words">{children}</span>
        {description && <span className="break-words text-fg-secondary">{description}</span>}
      </span>
      {actions && <div className="col-start-2 mt-2 flex justify-end gap-2">{actions}</div>}
    </div>
  </div>
);

const Toast = ({
  action,
  tone,
  children,
  actions,
}: React.PropsWithChildren<{
  action: PaywallMessageName;
  tone: EventNotice["tone"];
  actions?: React.ReactNode;
}>) => (
  <ToastCard icon={ICON[action] ?? InfoCircleIcon} tone={tone} actions={actions}>
    {children}
  </ToastCard>
);

const Notice = ({ notice }: { notice: EventNotice }) => (
  <Toast action={notice.action} tone={notice.tone}>
    Tap triggered a <InlineCode>{notice.action}</InlineCode>
    {notice.subject ? (
      <>
        {" for "}
        <InlineCode>{notice.subject}</InlineCode>
      </>
    ) : (
      " action"
    )}
    .
  </Toast>
);

type Choice<T> = {
  label: string;
  value: T;
  primary?: boolean;
  action: PaywallMessageName;
  tone: EventNotice["tone"];
  done: string;
};

const Outcome = <T,>({ choice, subject }: { choice: Choice<T>; subject: string }) => (
  <Toast action={choice.action} tone={choice.tone}>
    <InlineCode>{subject}</InlineCode> {choice.done}
  </Toast>
);

const Ask = <T,>({
  action,
  verb,
  subject,
  choices,
  onAnswer,
}: {
  action: PaywallMessageName;
  verb: string;
  subject: string;
  choices: readonly Choice<T>[];
  onAnswer: (choice: Choice<T>) => void;
}) => (
  <Toast
    action={action}
    tone="info"
    actions={choices.map((choice) => (
      <button
        key={choice.label}
        type="button"
        className={choice.primary ? "sw-btn sw-btn--xs sw-btn--primary" : "sw-btn sw-btn--xs"}
        onClick={() => onAnswer(choice)}
      >
        {choice.label}
      </button>
    ))}
  >
    Tap triggered a <InlineCode>{verb}</InlineCode> for <InlineCode>{subject}</InlineCode>.
  </Toast>
);

const RESTORE: readonly Choice<"restored" | "failed">[] = [
  {
    label: "Nothing",
    value: "failed",
    action: "restore_fail",
    tone: "warning",
    done: "nothing to restore.",
  },
  {
    label: "Restore",
    value: "restored",
    primary: true,
    action: "restore_complete",
    tone: "success",
    done: "restored.",
  },
];

const PURCHASE: readonly Choice<"completed" | "abandoned" | "failed">[] = [
  {
    label: "Abandon",
    value: "abandoned",
    action: "transaction_abandon",
    tone: "warning",
    done: "purchase abandoned.",
  },
  {
    label: "Fail",
    value: "failed",
    action: "transaction_fail",
    tone: "warning",
    done: "purchase failed.",
  },
  {
    label: "Complete",
    value: "completed",
    primary: true,
    action: "transaction_complete",
    tone: "success",
    done: "purchase completed.",
  },
];

const PERMISSION: readonly Choice<"granted" | "denied">[] = [
  {
    label: "Deny",
    value: "denied",
    action: "request_permission",
    tone: "warning",
    done: "denied.",
  },
  {
    label: "Grant",
    value: "granted",
    primary: true,
    action: "request_permission",
    tone: "success",
    done: "granted.",
  },
];

const CALLBACK: readonly Choice<"success" | "failure">[] = [
  { label: "Fail", value: "failure", action: "request_callback", tone: "warning", done: "failed." },
  {
    label: "Succeed",
    value: "success",
    primary: true,
    action: "request_callback",
    tone: "success",
    done: "succeeded.",
  },
];

export type ReminderTarget = {
  platform: NotificationPlatform;
  screenWidth: number;
  app: NotificationApp;
};

const defaultScreen = notificationScreenFor(deviceById(DEFAULT_DEVICE_ID), false);

const DEFAULT_TARGET: ReminderTarget = {
  platform: defaultScreen.platform,
  screenWidth: defaultScreen.width,
  app: { name: "superwall" },
};

type ScheduledNotification = Extract<TOutgoingMessage, { event_name: "schedule_notification" }>;

const TOAST_FRAME = 26;

const ReminderToast = ({
  message,
  target,
  onDismiss,
}: {
  message: ScheduledNotification;
  target: ReminderTarget;
  onDismiss: () => void;
}) => (
  <div
    className={`relative left-1/2 -translate-x-1/2 p-3 ${SURFACE}`}
    style={{ width: target.screenWidth + TOAST_FRAME }}
  >
    <div className="mb-3 grid grid-cols-[0.875rem_1fr_auto] items-center gap-x-2">
      <span className={`flex h-5 items-center justify-center ${TINT.info}`}>
        <BellIcon />
      </span>
      <span className="min-w-0 font-medium">
        Trial reminder scheduled{" "}
        <span className="font-normal text-fg-secondary">· {timeUntil(message.delay)}</span>
      </span>
      <button
        type="button"
        aria-label="Dismiss"
        className="sw-btn sw-btn--xs sw-btn--icon sw-btn--ghost"
        onClick={onDismiss}
      >
        <XIcon />
      </button>
    </div>
    <NotificationPreview
      platform={target.platform}
      screenWidth={target.screenWidth}
      app={target.app}
      notification={{
        title: message.title,
        ...(message.subtitle === undefined ? {} : { subtitle: message.subtitle }),
        body: message.body,
      }}
    />
  </div>
);

const showReminder = (message: ScheduledNotification, target: ReminderTarget) => {
  const id = `reminder-${message.id}`;
  toast.custom(
    () => <ReminderToast message={message} target={target} onDismiss={() => toast.dismiss(id)} />,
    { id, duration: Number.POSITIVE_INFINITY },
  );
};

const showTeleported = (route: string | undefined) =>
  toast.custom(() => (
    <ToastCard
      icon={CompassIcon}
      tone="info"
      description={
        route === undefined ? (
          "The preview shows the paywall in Safari, as the shopper sees it."
        ) : (
          <>
            The preview shows <InlineCode>{route}</InlineCode> in Safari, as the shopper sees it.
          </>
        )
      }
    >
      Teleported to the browser
    </ToastCard>
  ));

const showReturned = () =>
  toast.custom(() => (
    <ToastCard
      icon={SmartphoneIcon}
      tone="success"
      description="The shopper went back from the first web route."
    >
      Back in the app
    </ToastCard>
  ));

const PURCHASE_OUTCOME = {
  abandoned: { action: "transaction_abandon", done: "purchase abandoned." },
  failed: { action: "transaction_fail", done: "purchase failed." },
} as const;

const showPurchaseOutcome = (outcome: keyof typeof PURCHASE_OUTCOME, productId: string) => {
  const { action, done } = PURCHASE_OUTCOME[outcome];
  toast.custom(() => (
    <Toast action={action} tone="warning">
      <InlineCode>{productId}</InlineCode> {done}
    </Toast>
  ));
};

let asked = 0;

const ask = <T,>(
  action: PaywallMessageName,
  verb: string,
  subject: string,
  choices: readonly Choice<T>[],
): Promise<T> =>
  new Promise((resolve) => {
    const id = `${action}-${(asked += 1)}`;
    toast.custom(
      () => (
        <Ask
          action={action}
          verb={verb}
          subject={subject}
          choices={choices}
          onAnswer={(choice) => {
            toast.dismiss(id);
            toast.custom(() => <Outcome choice={choice} subject={subject} />);
            resolve(choice.value);
          }}
        />
      ),
      { id, duration: Number.POSITIVE_INFINITY },
    );
  });

const showWarning = (warning: string) =>
  toast.custom(() => (
    <Toast action="purchase" tone="warning">
      {warning}
    </Toast>
  ));

export const createStudioDelegate = (
  reminderTarget: () => ReminderTarget = () => DEFAULT_TARGET,
  tracker: TeleportTracker = createTeleportTracker(),
  sheets: PurchaseSheetStore = createPurchaseSheetStore(),
  onUserAttributes: (attributes: HostVariables) => void = () => {},
): HostDelegate => {
  let teleporting: string | undefined;
  return {
    event: (message) => {
      if (message.event_name === "user_attribute_updated") {
        onUserAttributes(
          Object.fromEntries(message.attributes.map((entry) => [entry.key, entry.value])),
        );
      }
      const change = tracker.feed(message);
      if (change === "teleported") {
        teleporting = tappedProductOf(message);
        const place = tracker.getSnapshot();
        showTeleported(place.where === "browser" ? place.route : undefined);
        return;
      }
      if (change === "returned") {
        showReturned();
        if (teleporting !== undefined) showPurchaseOutcome("abandoned", teleporting);
        teleporting = undefined;
      }
      if (message.event_name === "schedule_notification") {
        showReminder(message, reminderTarget());
        return;
      }
      if (message.event_name === "open_deep_link" && tracker.getSnapshot().where === "browser") {
        sheets.askToOpenApp();
        return;
      }
      const notice = noticeFor(message);
      if (notice) toast.custom(() => <Notice notice={notice} />);
    },
    purchase: (product) => {
      if (tracker.getSnapshot().where === "browser") teleporting = undefined;
      const outcome = sheets.open(product);
      if (outcome === undefined) {
        const answer = ask("purchase", "purchase", product.reference, PURCHASE);
        for (const warning of sheets.getWarnings()) showWarning(warning);
        return answer;
      }
      for (const warning of sheets.getWarnings()) showWarning(warning);
      return outcome.then((settled) => {
        if (settled !== "completed") showPurchaseOutcome(settled, product.productId);
        return settled;
      });
    },
    restore: () => ask("restore", "restore", "purchases", RESTORE),
    close: () => {},
    openUrl: () => {},
    custom: () => {},
    customPlacement: () => {},
    permission: (type) => ask("request_permission", "permission", type, PERMISSION),
    callback: (name) =>
      ask("request_callback", "callback", name, CALLBACK).then((status) => ({ status })),
  };
};

export const useStudioDelegate = (
  reminderTarget?: ReminderTarget,
  tracker?: TeleportTracker,
  sheets?: PurchaseSheetStore,
  onUserAttributes?: (attributes: HostVariables) => void,
): HostDelegate => {
  const latest = React.useRef({ reminderTarget, onUserAttributes });
  latest.current = { reminderTarget, onUserAttributes };
  return React.useMemo(
    () =>
      createStudioDelegate(
        () => latest.current.reminderTarget ?? DEFAULT_TARGET,
        tracker,
        sheets,
        (attributes) => latest.current.onUserAttributes?.(attributes),
      ),
    [tracker, sheets],
  );
};

export const PaywallToasts = ({
  surfaceKey,
  raised = false,
}: {
  surfaceKey: string;
  raised?: boolean;
}) => {
  React.useEffect(() => {
    toast.dismiss();
  }, [surfaceKey]);

  return (
    <Toaster
      position="top-center"
      swipeDirections={["top"]}
      offset={raised ? 101 : 64}
      gap={12}
      visibleToasts={3}
      style={{ zIndex: 20 }}
      toastOptions={{ unstyled: true, classNames: { toast: "w-full" } }}
    />
  );
};
