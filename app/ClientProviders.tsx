"use client";

import { useEffect } from "react";
import StandaloneProviders from "./components/StandaloneProviders";
import { captureVia } from "@/lib/via-token";

/**
 * Logs uncaught script errors. It must never change what is on screen.
 *
 * This used to be an "ErrorBoundary" that replaced the whole app with "Something went wrong.
 * Please refresh." the moment `window` saw any `error` event. That event is not a React
 * failure: it fires for every uncaught exception on the page, including ones thrown by code
 * we did not write — a wallet's in-app browser injects its own scripts into every page, and
 * one of those throwing was enough to blank a site that had rendered correctly. It was
 * reported from the MetaMask browser on 2026-12-21 and could not be reproduced anywhere else,
 * which is exactly what an error in somebody else's injected script looks like.
 *
 * A component that genuinely fails to render is a different thing, and has its own handler:
 * `app/error.tsx`, which React calls only for errors in our own tree.
 *
 * `tools/verify-stray-errors-do-not-blank-the-app.ts` keeps the two from being merged again.
 */
function useLogUncaughtErrors() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      console.error(
        `[ClientProviders] uncaught: ${event.message} (${event.filename || "unknown source"}:${event.lineno})`,
      );
    };
    window.addEventListener("error", onError);
    return () => window.removeEventListener("error", onError);
  }, []);
}

export default function ClientProviders({
  children,
}: {
  children: React.ReactNode;
}) {
  // Capture a share token the moment anyone arrives, before any in-app navigation can
  // drop it from the URL. The player that credits it runs on a different route.
  useEffect(() => {
    captureVia();
  }, []);

  useLogUncaughtErrors();

  return <StandaloneProviders>{children}</StandaloneProviders>;
}
