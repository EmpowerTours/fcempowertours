/**
 * Pins `lib/sound-card.ts`: the page a licence carries forever.
 *
 * Run: `node --experimental-strip-types tools/verify-sound-card.ts`
 *
 * A licence's uri is written once — `LicenseRegistry` has no setter — so nothing here can be
 * fixed after a sale. The properties that must hold on the first try are therefore checked
 * offline, against a fake Pinata:
 *
 *   - the page loads nothing from the network, so it plays with every gateway gone;
 *   - an artist-chosen title cannot break out of the page's data block;
 *   - the edition's metadata keeps the audio in a field an <audio> can play;
 *   - any failure on the way returns "" — the sale goes ahead with the ordinary artwork —
 *     and in particular a player that does not read back from the gateway byte-for-byte as
 *     `text/html` is never written on-chain.
 *
 * It does not prove a marketplace renders the card. That needs a real edition, and is the
 * reason the feature sits behind SOUND_CARD_EDITIONS.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  MAX_AUDIO_BYTES,
  PLAYER_FILE_NAME,
  buildEditionMetadata,
  buildSoundCardHtml,
  ipfsGatewayUrl,
  sniffAudioMime,
  soundCardUri,
  type SoundCardDeps,
  type SoundCardInput,
} from "../lib/sound-card.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const failures: string[] = [];
let checks = 0;

function ok(name: string, cond: boolean, detail = "") {
  checks++;
  if (!cond) failures.push(detail ? `${name}\n     ${detail}` : name);
}

// ------------------------------------------------------------------ the page

const HOSTILE = `</script><img src=x onerror=alert(1)>&"'\u2028`;
const input: SoundCardInput = {
  title: HOSTILE,
  artist: "<b>Artist</b>",
  masterTokenId: "6",
  licenceId: "1000001",
  collector: true,
  audioBase64: "UklGRgAAAABXQVZF",
  audioMime: "audio/wav",
  coverDataUrl: "",
};
const html = buildSoundCardHtml(input);

ok("page starts as an HTML document", html.startsWith("<!DOCTYPE html>"));
ok(
  "page has exactly two script elements (data + code); a title cannot open a third",
  (html.match(/<script/g) ?? []).length === 2 &&
    (html.match(/<\/script>/g) ?? []).length === 2,
);
ok("hostile title does not appear raw", !html.includes("<img src=x"));
ok("artist markup does not appear raw", !html.includes("<b>Artist</b>"));
ok(
  "page never assigns innerHTML",
  !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(html),
);
ok(
  "page makes no network request",
  !/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|import\s*\(/.test(
    html,
  ),
);
ok(
  "page references no remote resource",
  !/(src|href)\s*=\s*["']?(https?:)?\/\//i.test(html) &&
    !/url\(\s*["']?https?:/i.test(html),
);

// The data block must survive a round trip, or the title a buyer sees is not the artist's.
const block =
  /<script id="d" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
const parsed = block ? (JSON.parse(block[1]) as Record<string, string>) : {};
ok("data block parses back to the title given", parsed.t === HOSTILE);
ok("data block carries the licence id", parsed.e === "1000001");
ok("data block carries the audio", parsed.a === input.audioBase64);

ok("same input gives the same bytes", buildSoundCardHtml(input) === html);
ok(
  "a different edition gives a different page",
  buildSoundCardHtml({ ...input, licenceId: "1000002" }) !== html,
);
ok(
  "page offers a play control that toggles to stop",
  html.includes('id="btn"') &&
    html.includes('"Stop"') &&
    html.includes('"Play"'),
);

// ------------------------------------------------------------- the metadata

const base = {
  name: "Ganado (Collector Edition)",
  image: "ipfs://QmCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
  animation_url: "ipfs://QmPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP",
  external_url: "ipfs://QmFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
  collector_token_uri: "ipfs://QmSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS",
  attributes: [
    { trait_type: "Type", value: "Collector Edition" },
    { trait_type: "Edition", value: "stale" },
  ],
};
const doc = buildEditionMetadata(base, {
  licenceId: "1000001",
  collector: true,
  playerUrl: "https://gw.example/ipfs/DIR/player.html",
});
ok(
  "animation_url is the player",
  doc.animation_url === "https://gw.example/ipfs/DIR/player.html",
);
ok(
  "preview audio moves to audio_url",
  doc.audio_url === "ipfs://QmPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP",
);
ok(
  "image and external_url are kept",
  doc.image === "ipfs://QmCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC" &&
    doc.external_url ===
      "ipfs://QmFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
);
ok("master-level pointer is dropped", !("collector_token_uri" in doc));
const editions = (
  doc.attributes as { trait_type: string; value: string }[]
).filter((a) => a.trait_type === "Edition");
ok(
  "exactly one Edition trait, and it is this licence",
  editions.length === 1 && editions[0].value === "1000001",
);
ok(
  "base document is not mutated",
  base.animation_url ===
    "ipfs://QmPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP" &&
    base.attributes.length === 2,
);

// A standard licence is not an "edition", and must not be labelled or traited as one.
const std = buildEditionMetadata(base, {
  licenceId: "1000002",
  collector: false,
  playerUrl: "https://gw.example/ipfs/DIR/player.html",
});
const stdTraits = (
  std.attributes as { trait_type: string; value: string }[]
).filter((a) => a.trait_type === "Licence");
ok(
  "a standard licence carries a Licence trait with its id",
  stdTraits.length === 1 && stdTraits[0].value === "1000002",
);
const stdHtml = buildSoundCardHtml({ ...input, collector: false });
const stdBlock =
  /<script id="d" type="application\/json">([\s\S]*?)<\/script>/.exec(stdHtml);
ok(
  "the page is told whether it is a collector edition",
  parsed.k === (true as unknown) &&
    (stdBlock ? JSON.parse(stdBlock[1]).k : null) === false,
);
ok(
  "the page labels the two kinds differently",
  html.includes('"ED. "') && html.includes('"NO. "'),
);

// ------------------------------------------------------------------ sniffing

const b = (s: string) => new TextEncoder().encode(s);
ok("wav", sniffAudioMime(b("RIFF0000WAVEfmt ")) === "audio/wav");
ok("mp3 with id3", sniffAudioMime(b("ID3\u0003")) === "audio/mpeg");
ok(
  "mp3 frame sync",
  sniffAudioMime(new Uint8Array([0xff, 0xf3, 0x44])) === "audio/mpeg",
);
ok("ogg", sniffAudioMime(b("OggS")) === "audio/ogg");
ok("m4a", sniffAudioMime(b("0000ftypM4A ")) === "audio/mp4");
ok("html is not audio", sniffAudioMime(b("<!DOCTYPE html>")) === "");

// ------------------------------------------------------------ the pipeline

const WAV = new Uint8Array([...b("RIFF0000WAVEfmt "), 1, 2, 3, 4]);

interface Fake {
  meta?: unknown;
  audio?: Uint8Array | null;
  pinFileStatus?: number;
  pinJsonStatus?: number;
  /** What Pinata says it pinned. A bare file is not a folder and has no `.html` address. */
  pinMime?: string;
  /** What the gateway's folder listing names, or a status when it does not answer 200. */
  listed?: string;
  listingStatus?: number;
  throwOn?: string;
}

const DIR = "QmDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";

function fake(f: Fake) {
  const calls: { url: string; method: string; redirect?: string }[] = [];
  let pinnedHtml = "";
  let pinnedJson: Record<string, unknown> | null = null;
  const fetchImpl: SoundCardDeps["fetchImpl"] = async (url, init) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      redirect: init?.redirect,
    });
    if (f.throwOn && url.includes(f.throwOn)) throw new Error("network down");
    if (url.endsWith("/pinFileToIPFS")) {
      const form = init?.body as FormData;
      const file = form.get("file") as File;
      pinnedHtml = await file.text();
      ok(
        "player is uploaded under a directory path",
        file.name === `card/${PLAYER_FILE_NAME}`,
        file.name,
      );
      return new Response(
        JSON.stringify({
          IpfsHash: DIR,
          MimeType: f.pinMime ?? "directory",
        }),
        { status: f.pinFileStatus ?? 200 },
      );
    }
    if (url.endsWith("/pinJSONToIPFS")) {
      // A refused pin stored nothing, so it must not count as pinned here either.
      if ((f.pinJsonStatus ?? 200) === 200)
        pinnedJson = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ IpfsHash: "JSONCID" }), {
        status: f.pinJsonStatus ?? 200,
      });
    }
    if (url.endsWith("/ipfs/QmBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB")) {
      return new Response(JSON.stringify(f.meta ?? base), { status: 200 });
    }
    if (url.endsWith("/ipfs/QmPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP")) {
      if (f.audio === null) return new Response("", { status: 404 });
      return new Response(f.audio ?? WAV, { status: 200 });
    }
    if (url.endsWith("/ipfs/QmCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"))
      return new Response("", { status: 404 });
    // The page itself: the real gateway refuses HTML on a *.mypinata.cloud host. Nothing may
    // depend on fetching it.
    if (url.endsWith(`/ipfs/${DIR}/${PLAYER_FILE_NAME}`)) {
      return new Response("This content cannot be served", { status: 403 });
    }
    if (url.endsWith(`/ipfs/${DIR}/`)) {
      const name = f.listed ?? PLAYER_FILE_NAME;
      return new Response(
        `<table><tr><td><a href="/ipfs/${DIR}/${name}" rel="keep-params">${name}</a></td></tr></table>`,
        {
          status: f.listingStatus ?? 200,
          headers: { "content-type": "text/html" },
        },
      );
    }
    return new Response("", { status: 404 });
  };
  const deps: SoundCardDeps = {
    fetchImpl,
    pinataJwt: "jwt",
    gateway: "gw.example",
  };
  return {
    deps,
    calls,
    json: () => pinnedJson,
    html: () => pinnedHtml,
  };
}

const req = {
  baseUri: "ipfs://QmBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  masterTokenId: 6n,
  licenceId: 1000001n,
  collector: true,
  artistName: "Earvin Gallardo",
};

{
  const f = fake({});
  const uri = await soundCardUri(req, f.deps);
  ok("happy path returns the metadata uri", uri === "ipfs://JSONCID", uri);
  ok(
    "the metadata pinned points at the player by ipfs:// address and file name",
    f.json()?.animation_url === `ipfs://${DIR}/${PLAYER_FILE_NAME}`,
    String(f.json()?.animation_url),
  );
  ok(
    "the page pinned strips the collector suffix from the title",
    f.html().includes('"t":"Ganado"'),
  );
  ok("the page pinned names the artist", f.html().includes("Earvin Gallardo"));
  // Licence 1000008 got no card because the build fetched the page back and Pinata's gateway
  // will not serve HTML. The build must work without ever asking for it.
  ok(
    "the page itself is never fetched back from the gateway",
    !f.calls.some((c) => c.url.endsWith(`/${PLAYER_FILE_NAME}`)),
  );
  ok(
    "the folder listing is read without following redirects",
    f.calls.some(
      (c) =>
        c.url === `https://gw.example/ipfs/${DIR}/` && c.redirect === "error",
    ),
  );
}

// ---------------------------------------------------- where it may fetch from
//
// Everything fetched is named by metadata an artist wrote. Only IPFS content, only through our
// own gateway, never following a redirect.

const GOOD = "Qm" + "P".repeat(44);
const gw = (u: string) => ipfsGatewayUrl(u, "gw.example");
ok(
  "ipfs:// resolves to our gateway",
  gw(`ipfs://${GOOD}`) === `https://gw.example/ipfs/${GOOD}`,
);
ok(
  "a path under a cid is kept",
  gw(`ipfs://${GOOD}/card/a.html`) ===
    `https://gw.example/ipfs/${GOOD}/card/a.html`,
);
ok(
  "our own gateway url is accepted",
  gw(`https://gw.example/ipfs/${GOOD}`) === `https://gw.example/ipfs/${GOOD}`,
);
for (const bad of [
  "https://169.254.169.254/latest/meta-data",
  "http://localhost:6379/",
  `https://evil.example/ipfs/${GOOD}`,
  `https://gw.example.evil.example/ipfs/${GOOD}`,
  `https://gw.example@evil.example/ipfs/${GOOD}`,
  "ipfs://not-a-cid",
  `ipfs://${GOOD}/../../etc/passwd`,
  `ipfs://${GOOD}?x=https://evil.example`,
  `ipfs://${GOOD}#frag`,
  "file:///etc/passwd",
  "",
]) {
  ok(`refuses ${bad || "(empty)"}`, gw(bad) === null, String(gw(bad)));
}
ok(
  "refuses everything with no gateway configured",
  ipfsGatewayUrl(`ipfs://${GOOD}`, "") === null,
);

{
  const f = fake({});
  await soundCardUri(req, f.deps);
  const gets = f.calls.filter((c) => c.method === "GET");
  ok(
    "every GET goes to our gateway",
    gets.length >= 3 &&
      gets.every((c) => c.url.startsWith("https://gw.example/ipfs/")),
    gets.map((c) => c.url).join(", "),
  );
  ok(
    "no GET follows a redirect",
    gets.every((c) => c.redirect === "error"),
  );
}
{
  const f = fake({});
  const uri = await soundCardUri(
    { ...req, baseUri: "https://169.254.169.254/latest" },
    f.deps,
  );
  ok(
    "a non-IPFS base uri is never fetched",
    uri === "" && f.calls.length === 0,
    `${uri} after ${f.calls.length} calls`,
  );
}
{
  const f = fake({
    meta: { ...base, animation_url: "http://localhost:6379/" },
  });
  const uri = await soundCardUri(req, f.deps);
  ok(
    "a preview address outside IPFS is never fetched, and there is no card",
    uri === "" && !f.calls.some((c) => c.url.includes("localhost")),
  );
}
{
  const f = fake({
    meta: { ...base, image: "https://internal.example/admin.png" },
  });
  const uri = await soundCardUri(req, f.deps);
  ok(
    "a cover address outside IPFS is never fetched; the card is built without a cover",
    uri === "ipfs://JSONCID" &&
      !f.calls.some((c) => c.url.includes("internal.example")),
    uri,
  );
}

const refusals: [string, Fake, Partial<SoundCardDeps>?][] = [
  ["Pinata pinned a bare file, not a folder", { pinMime: "text/html" }],
  ["the folder lists some other file", { listed: "index.html" }],
  ["the folder listing does not answer", { listingStatus: 404 }],
  ["pinning the player fails", { pinFileStatus: 500 }],
  ["pinning the metadata fails", { pinJsonStatus: 401 }],
  [
    "base metadata has no preview",
    {
      meta: {
        name: "x",
        image: "ipfs://QmCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
      },
    },
  ],
  ["preview is missing", { audio: null }],
  ["preview is not audio", { audio: b("<!DOCTYPE html><html></html>") }],
  [
    "preview is larger than a preview",
    { audio: new Uint8Array(MAX_AUDIO_BYTES + 1) },
  ],
  ["the network throws", { throwOn: "pinFileToIPFS" }],
  ["no Pinata credential", {}, { pinataJwt: "" }],
  ["no gateway", {}, { gateway: "" }],
];
for (const [name, f, override] of refusals) {
  const k = fake(f);
  let uri = "threw";
  try {
    uri = await soundCardUri(req, { ...k.deps, ...override });
  } catch {
    // stays "threw"
  }
  ok(`no card when ${name}`, uri === "", `returned ${JSON.stringify(uri)}`);
  ok(`nothing permanent is pinned when ${name}`, k.json() === null);
}

// --------------------------------------------------------------- the wiring

const strip = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");
const route = strip(
  readFileSync(join(root, "app/api/execute-delegated/route.ts"), "utf8"),
);
const call = route.indexOf("await soundCardUri(");
ok("the purchase route builds a card", call > 0);
const guard = route.slice(Math.max(0, call - 400), call);
ok(
  'only behind SOUND_CARD_EDITIONS === "true"',
  /process\.env\.SOUND_CARD_EDITIONS\s*===\s*"true"/.test(guard),
);
ok(
  "for every licence of a track, not only collector editions",
  !/buyingCollector\s*&&/.test(guard),
);
ok(
  "the route tells the card which kind of licence it is",
  /collector:\s*buyingCollector/.test(route.slice(call, call + 400)),
);
ok("never for art", /!isPurchaseArtNFT/.test(guard));
ok(
  "the card replaces the uri only when one came back",
  /if\s*\(cardUri\)\s*\{[\s\S]{0,200}licenceUri\s*=\s*cardUri/.test(
    route.slice(call),
  ),
);

const playlist = strip(
  readFileSync(join(root, "app/components/oracle/MusicPlaylist.tsx"), "utf8"),
);
ok(
  "the playlist reads audio_url before animation_url",
  /metadata\.audio_url\s*\|\|\s*metadata\.animation_url/.test(playlist) &&
    !/metadata\.animation_url\s*\|\|\s*metadata\.audio_url/.test(playlist),
);

console.log(`\n${checks} checks run`);
if (failures.length) {
  console.error(`\n✗ ${failures.length} FAILED:\n`);
  for (const f of failures) console.error(`  - ${f}\n`);
  process.exit(1);
}
console.log("✓ all passed\n");
