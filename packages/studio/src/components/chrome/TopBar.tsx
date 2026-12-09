import * as React from "react";
import { useStudioHome } from "../../lib/studio-host";
import { ControlSizeContext } from "../controls";
import { SuperwallLogo } from "../SuperwallLogo";
import { Tooltip } from "../Tooltip";

const CLEARANCE = 16;
const MIN_KEPT = 6;

export type TopBarTitle = { name: string; label?: string; slug?: string };

export const joinTitle = ({ name, label, slug }: TopBarTitle) =>
  `${name}${label === undefined ? "" : ` / ${label}`}${slug === undefined ? "" : ` · ${slug}`}`;

export const middleTruncate = (text: string, kept: number) => {
  const chars = Array.from(text);
  return kept >= chars.length
    ? text
    : `${chars
        .slice(0, Math.ceil(kept / 2))
        .join("")
        .trimEnd()}…${chars
        .slice(chars.length - Math.floor(kept / 2))
        .join("")
        .trimStart()}`;
};

export const titleRoom = (bar: HTMLElement, left: HTMLElement, right: HTMLElement) => {
  const centre = bar.clientWidth / 2;
  const leftEnd = left.offsetLeft + left.offsetWidth;
  return 2 * Math.min(centre - leftEnd - CLEARANCE, right.offsetLeft - CLEARANCE - centre);
};

export const fitTitle = (
  parts: TopBarTitle,
  room: number,
  width: (text: string) => number,
): string | undefined => {
  const full = joinTitle(parts);
  if (width(full) <= room) return full;
  const bare = { name: parts.name, label: parts.label };
  const withoutSlug = joinTitle(bare);
  if (width(withoutSlug) <= room) return withoutSlug;
  const cut = Array.from(bare.label ?? "").length > Array.from(bare.name).length ? "label" : "name";
  const text = bare[cut] ?? "";
  const at = (kept: number) => joinTitle({ ...bare, [cut]: middleTruncate(text, kept) });
  let low = MIN_KEPT;
  let high = Array.from(text).length - 1;
  if (high < low || width(at(low)) > room) return undefined;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (width(at(mid)) <= room) low = mid;
    else high = mid - 1;
  }
  return at(low);
};

export const TopBar = ({
  title,
  actions,
  label = "Studio",
}: {
  title?: string | TopBarTitle;
  actions?: React.ReactNode;
  label?: string;
}) => {
  const home = useStudioHome();
  const [bar, setBar] = React.useState<HTMLDivElement | null>(null);
  const [left, setLeft] = React.useState<HTMLAnchorElement | null>(null);
  const [right, setRight] = React.useState<HTMLDivElement | null>(null);
  const [measurer, setMeasurer] = React.useState<HTMLSpanElement | null>(null);
  const parts = typeof title === "string" ? { name: title } : title;
  const full = parts && joinTitle(parts);
  const [shown, setShown] = React.useState<string | undefined>(full);

  const { name, label: partLabel, slug } = parts ?? { name: "" };
  React.useLayoutEffect(() => {
    if (!bar || !left || !right || !measurer || full === undefined) return undefined;
    const width = (text: string) => {
      measurer.textContent = text;
      return measurer.scrollWidth;
    };
    const measure = () => {
      setShown(fitTitle({ name, label: partLabel, slug }, titleRoom(bar, left, right), width));
      measurer.textContent = "";
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    for (const element of [bar, left, right]) observer.observe(element);
    return () => observer.disconnect();
  }, [bar, left, right, measurer, full, name, partLabel, slug, actions]);

  const shortened = shown !== undefined && shown !== full;

  return (
    <header className="relative z-20 flex h-12 flex-none items-center border-b border-border bg-background">
      <div className="relative flex h-full w-full items-center ps-4 pe-2.5" ref={setBar}>
        <a
          ref={setLeft}
          className="relative flex items-center gap-4 text-sm before:pointer-events-none before:absolute before:-inset-x-1 before:-inset-y-0.5 before:rounded-sm before:border before:border-transparent before:transition-colors before:duration-hover focus-visible:before:border-primary"
          href={home.href}
          onClick={(event) => {
            if (event.button !== 0) return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            home.navigate();
          }}
        >
          <SuperwallLogo className="flex whitespace-nowrap" />
          <span className="h-4 w-px bg-border max-sm:hidden" />
          <span className="text-fg-secondary max-sm:hidden">{label}</span>
        </a>
        {full !== undefined && (
          <>
            <span
              aria-hidden
              className="invisible absolute text-sm font-medium whitespace-nowrap"
              ref={setMeasurer}
            />
            <div
              className={`absolute left-1/2 flex -translate-x-1/2 ${shown === undefined ? "invisible" : ""}`}
              aria-hidden={shown === undefined ? true : undefined}
            >
              <Tooltip hint={shortened ? full : undefined} align="center">
                <span
                  className="text-sm font-medium whitespace-nowrap"
                  aria-hidden={shortened ? true : undefined}
                >
                  {shown ?? full}
                </span>
                {shortened && <span className="sr-only">{full}</span>}
              </Tooltip>
            </div>
          </>
        )}
        <div className="ml-auto flex items-center gap-2" ref={setRight}>
          <ControlSizeContext.Provider value="sm">{actions}</ControlSizeContext.Provider>
        </div>
      </div>
    </header>
  );
};
