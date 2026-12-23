/**
 * The token page must work for a visitor who is not in a Farcaster client.
 *
 * Run: `node --experimental-strip-types tools/verify-token-page-works-in-a-browser.ts`
 *
 * `/nft/<id>` is where every shared link and every marketplace visitor lands. Until
 * 2026-12-22 it read `useFarcasterContext` directly: its "Connect Wallet" button called
 * `requestWallet()`, which returns at once when there is no Farcaster user, and whether the
 * buy button appeared was decided from Farcaster's address alone. In a plain browser the
 * button did nothing and a connected wallet was ignored, so nobody arriving from outside
 * Farcaster could buy. Nothing failed and nothing was logged.
 *
 * The rule: the page takes its identity from `useWalletContext` (Farcaster or browser wallet),
 * offers the shared connect button, and buys through the same route as the main page.
 */

import { readFileSync } from "node:fs";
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

const page = strip(
  readFileSync(join(root, "app/nft/[tokenId]/page.tsx"), "utf8"),
);

ok(
  "identity comes from useWalletContext",
  /=\s*useWalletContext\(\)/.test(page),
);
ok(
  "the page does not read the Farcaster-only context itself",
  !/useFarcasterContext/.test(page),
);
ok(
  "nothing on the page calls the Farcaster-only requestWallet",
  !/requestWallet/.test(page),
);
ok(
  "the shared connect button is what a visitor without a wallet is offered",
  /<ConnectWalletButton\b/.test(page),
);
ok(
  "it buys through the route the main page uses",
  /fetch\(\s*["']\/api\/execute-delegated["']/.test(page) &&
    /action:\s*["']buy_music["']/.test(page),
);
ok(
  "it does not buy through the older command route",
  !/useBotCommand|\/api\/bot-command/.test(page),
);
ok(
  "the delegation is repaired before the purchase, as on the main page",
  page.indexOf("ensureDelegationCovers(") !== -1 &&
    page.indexOf("ensureDelegationCovers(") <
      page.indexOf('"/api/execute-delegated"'),
);

// The two pages must agree on the request, or one of them drifts into a dead button again.
const oracle = strip(readFileSync(join(root, "app/oracle/page.tsx"), "utf8"));
for (const piece of [
  'authFor("execute-delegated:buy_music"',
  'action: "buy_music"',
  "params: { tokenId }",
]) {
  ok(
    `both pages send ${piece}`,
    page.includes(piece) && oracle.includes(piece),
  );
}

console.log(`\n${checks} checks run`);
if (failures.length) {
  console.error(`\n✗ ${failures.length} FAILED:\n`);
  for (const f of failures) console.error(`  - ${f}\n`);
  process.exit(1);
}
console.log("✓ all passed\n");
