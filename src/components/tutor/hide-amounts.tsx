"use client";

import { useEffect, useSyncExternalStore } from "react";
import { Eye, EyeOff } from "lucide-react";

import { tutorButton } from "./chrome";

/**
 * "Hide amounts", for a tutor sharing their screen in a class. Blurs every
 * money figure on the dashboard (`.tu-money` and `[data-money]`, see
 * theme.css). Kept on this device only; nothing is sent anywhere.
 */
const KEY = "ibgram:tutor-hide-amounts";
const EVENT = "ibgram:tutor-hide-amounts";

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    // Storage blocked: amounts stay visible, which is the default anyway.
    return false;
  }
}

function apply(hidden: boolean) {
  document.querySelector(".tutor-ui")?.toggleAttribute("data-hide-amounts", hidden);
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** Called once by the shell, so the choice holds on every page and reload. */
export function useSavedHideAmounts() {
  useEffect(() => apply(read()), []);
}

export function HideAmounts() {
  const hidden = useSyncExternalStore(subscribe, read, () => false);

  const toggle = () => {
    const next = !hidden;
    try {
      localStorage.setItem(KEY, next ? "1" : "0");
    } catch {}
    apply(next);
    window.dispatchEvent(new Event(EVENT));
  };

  return (
    <button type="button" aria-pressed={hidden} onClick={toggle} {...tutorButton("ghost")}>
      {hidden ? <Eye className="size-4" aria-hidden /> : <EyeOff className="size-4" aria-hidden />}
      {hidden ? "Show amounts" : "Hide amounts"}
    </button>
  );
}
