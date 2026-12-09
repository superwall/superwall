import * as React from "react";
import {
  createWindowHost,
  diffHostState,
  type HostDelegate,
  type HostState,
  type PaywallHost,
} from "@superwall/host";

type Hosted = { host: PaywallHost; detach: () => void; sent: HostState };

const useHostedWindow = (hostState: HostState, delegate: HostDelegate, backs: number) => {
  const hosted = React.useRef<Hosted | undefined>(undefined);
  const initial = React.useRef({ hostState, delegate });
  const sentBacks = React.useRef(backs);
  const latestBacks = React.useRef(backs);
  latestBacks.current = backs;

  const ref = React.useCallback((node: HTMLIFrameElement | null) => {
    hosted.current?.detach();
    hosted.current = undefined;
    if (!node?.contentWindow) return;
    const { host, detach } = createWindowHost({
      target: node.contentWindow,
      state: initial.current.hostState,
      delegate: initial.current.delegate,
    });
    hosted.current = { host, detach, sent: initial.current.hostState };
    sentBacks.current = latestBacks.current;
  }, []);

  React.useEffect(() => {
    initial.current = { hostState, delegate };
    const current = hosted.current;
    if (!current) return;
    current.host.update(diffHostState(current.sent, hostState));
    current.sent = hostState;
  }, [hostState, delegate]);

  React.useEffect(() => {
    if (backs === sentBacks.current) return;
    sentBacks.current = backs;
    hosted.current?.host.send([{ event_name: "back_button_input" }]);
  }, [backs]);

  return ref;
};

export type HostedIframeProps = React.ComponentPropsWithoutRef<"iframe"> & {
  hostState: HostState;
  delegate: HostDelegate;
  backs?: number;
};

export const HostedIframe = ({ hostState, delegate, backs = 0, ...iframe }: HostedIframeProps) => (
  <iframe {...iframe} ref={useHostedWindow(hostState, delegate, backs)} />
);
