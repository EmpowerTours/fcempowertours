"use client";

/**
 * What a visitor sees when a page of ours fails to render.
 *
 * React calls this only for errors thrown inside our own component tree, which is the case
 * the old window-level handler in `app/ClientProviders.tsx` claimed to cover and did not: it
 * reacted to any script error on the page, ours or not. See the note there.
 *
 * It keeps the visitor inside the app. `reset` re-renders the page that failed, so a
 * transient failure — an RPC that timed out mid-render — costs one tap, not a reload that
 * drops a wallet session.
 */

import { useEffect } from "react";

interface ErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function ErrorPage({ error, reset }: ErrorPageProps) {
  useEffect(() => {
    console.error(
      `[ErrorPage] render failed: ${error.message}${error.digest ? ` (digest ${error.digest})` : ""}`,
    );
  }, [error]);

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-6">
      <div className="doc-panel max-w-md w-full p-6 space-y-4">
        <p className="doc-label">This page did not load</p>
        <p className="doc-value text-lg">
          Something on this page failed. Your wallet and anything you bought are
          not affected.
        </p>
        {error.digest ? (
          <p className="doc-mono text-xs text-muted">
            Reference {error.digest}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => reset()}
          className="w-full px-4 py-2.5 bg-foil hover:bg-foil-bright text-ink font-semibold tracking-wide transition-colors text-sm"
        >
          Try again
        </button>
      </div>
    </div>
  );
}
