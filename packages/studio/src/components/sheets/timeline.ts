import * as React from "react";

export type Timeline = {
  run: (steps: readonly (readonly [number, () => void])[]) => void;
};

export const useTimeline = (): Timeline => {
  const timers = React.useRef<ReturnType<typeof setTimeout>[]>([]);
  React.useEffect(
    () => () => {
      for (const timer of timers.current) clearTimeout(timer);
      timers.current = [];
    },
    [],
  );
  return React.useMemo(
    () => ({
      run: (steps) => {
        for (const timer of timers.current) clearTimeout(timer);
        let at = 0;
        timers.current = steps.map(([after, step]) => {
          at += after;
          return setTimeout(step, at);
        });
      },
    }),
    [],
  );
};
