/**
 * A script error that is not ours must never replace the app.
 *
 * Run: `node --experimental-strip-types tools/verify-stray-errors-do-not-blank-the-app.ts`
 *
 * `app/ClientProviders.tsx` wraps every page. It once listened for `error` on `window` and,
 * on any event, swapped the whole tree for "Something went wrong. Please refresh." That event
 * fires for every uncaught exception on the page, including ones from scripts a wallet's
 * in-app browser injects, so the site went blank in the MetaMask browser while rendering
 * correctly everywhere it could be tested (reported 2026-12-21).
 *
 * The rule this pins: a `window` error listener may log, and nothing else. It may not set
 * state, and the provider wrapper may not render a fallback in place of its children. Render
 * failures in our own tree belong to `app/error.tsx`, which React calls only for those.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const failures: string[] = [];
let checks = 0;

function ok(name: string, cond: boolean) {
  checks++;
  if (!cond) failures.push(name);
}

const strip = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");

const providers = strip(
  readFileSync(join(root, "app/ClientProviders.tsx"), "utf8"),
);

ok(
  "ClientProviders keeps no state that a window error could flip",
  !/\buseState\b/.test(providers),
);
ok(
  "ClientProviders renders no fallback in place of the app",
  !/Something went wrong|Please refresh/i.test(providers),
);
ok(
  "ClientProviders always renders its children",
  /<StandaloneProviders>\{children\}<\/StandaloneProviders>/.test(providers),
);

// Every window "error" listener in the wrapper: its handler may only log.
const listeners = [
  ...providers.matchAll(
    /window\.addEventListener\(\s*["']error["']\s*,\s*(\w+)/g,
  ),
];
ok("the uncaught-error logger is still attached", listeners.length >= 1);
for (const [, handler] of listeners) {
  const body = new RegExp(
    `const ${handler} = \\([^)]*\\) => \\{([\\s\\S]*?)\\n    \\};`,
  ).exec(providers);
  ok(`handler ${handler} was found`, body !== null);
  ok(
    `handler ${handler} only logs`,
    body !== null &&
      /console\.(error|warn)\(/.test(body[1]) &&
      !/\bset[A-Z]\w*\(|location\.|reload\(|throw\b/.test(body[1]),
  );
}

// The real boundary has to exist, or removing the fake one leaves render errors unhandled.
const errorPage = join(root, "app/error.tsx");
ok("app/error.tsx exists", existsSync(errorPage));
if (existsSync(errorPage)) {
  const src = readFileSync(errorPage, "utf8");
  ok("app/error.tsx is a client component", /^\s*["']use client["']/.test(src));
  ok("app/error.tsx offers a retry", /\breset\(\)/.test(strip(src)));
  ok(
    "app/error.tsx does not show the raw error message to visitors",
    !/(?<!\$)\{\s*error\.message\s*\}/.test(strip(src)),
  );
}

console.log(`\n${checks} checks run`);
if (failures.length) {
  console.error(`\n✗ ${failures.length} FAILED:\n`);
  for (const f of failures) console.error(`  - ${f}\n`);
  process.exit(1);
}
console.log("✓ all passed\n");
