import { useCallback, useEffect, useState } from "react";

/** A yes/no remembered on this device (a side list folded away). */
export function useStoredFlag(key: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let saved = false;
    try {
      saved = window.localStorage.getItem(key) === "1";
    } catch {
      saved = false;
    }
    if (saved) void Promise.resolve().then(() => setOn(true));
  }, [key]);
  const set = useCallback(
    (next: boolean) => {
      setOn(next);
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
      } catch {
        /* private mode: lasts for this page */
      }
    },
    [key],
  );
  return [on, set];
}
