"use client";

import { useEffect } from "react";
import { forgetScreenData } from "./screen-store";

/**
 * Wipes what a kitchen screen kept on the device (screen-store.ts). Shown
 * wherever a browser is not, or no longer, the paired kitchen screen.
 */
export function ForgetScreenData() {
  useEffect(() => {
    void forgetScreenData();
  }, []);
  return null;
}
