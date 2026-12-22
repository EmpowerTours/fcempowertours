/**
 * The sound card: a licence that plays its hook and draws a pattern nobody else has.
 *
 * ## What this produces
 *
 * One self-contained HTML page per licence, standard or collector — the 3-second preview embedded as bytes,
 * a loudness ring drawn from that audio, and engraved bands seeded by the licence id — plus a
 * metadata document whose `animation_url` points at it. Marketplaces that support HTML media
 * (OpenSea runs it in `<iframe sandbox="allow-scripts">`) show a playable card instead of a
 * still cover.
 *
 * ## Why it is built at purchase time, and why it needs no contract change
 *
 * `SalesController.purchase(masterId, isCollector, uri)` takes the licence's uri from the
 * buyer's call, and `LicenseRegistry` has no setter — a token's uri is written once, forever.
 * So the only moment a per-edition document can exist is just before the purchase is sent, and
 * it works for masters minted long before this file existed.
 *
 * ## Why every failure returns "" instead of throwing
 *
 * The uri is permanent and the buyer is paying. A broken card on a sold edition cannot be
 * repaired, and a card that blocks the sale is worse than no card. So anything short of a
 * player that was pinned AND seen listed in its folder under its name returns "", and the
 * caller sells the edition with the artwork uri it would have used anyway.
 *
 * ## Why the page makes no network requests
 *
 * The sandbox gives it an opaque origin, so a cross-origin fetch depends on a gateway's CORS
 * headers staying as they are today. Everything it needs is inlined; it plays with the
 * gateway that served it gone.
 *
 * ## Why the title is escaped twice over
 *
 * Track names are artist-supplied and end up inside a `<script>` on a page that marketplaces
 * serve from their own domains. The data block is JSON with `<` escaped, and the page writes
 * text with `textContent`, never `innerHTML`.
 *
 * No imports: `tools/verify-sound-card.ts` loads this file directly under
 * `node --experimental-strip-types`, which resolves neither `@/` aliases nor enums.
 */

const PINATA_FILE_URL = "https://api.pinata.cloud/pinning/pinFileToIPFS";
const PINATA_JSON_URL = "https://api.pinata.cloud/pinning/pinJSONToIPFS";

/** The upload route caps previews at 600KB; anything larger is not a preview. */
export const MAX_AUDIO_BYTES = 700 * 1024;
/** A cover above this is embedded only if it can be shrunk; raw, it would triple the page. */
export const MAX_COVER_BYTES = 300 * 1024;
/** Collector covers are multi-megabyte PNGs. Past this one is not worth downloading. */
export const MAX_COVER_SOURCE_BYTES = 8 * 1024 * 1024;
/** The whole budget for building a card. Past this the sale goes ahead without one. */
const DEADLINE_MS = 25_000;
const FETCH_TIMEOUT_MS = 8_000;
/** A metadata document is a few kilobytes. This is generous, and still a bound. */
const MAX_METADATA_BYTES = 256 * 1024;

export const PLAYER_FILE_NAME = "player.html";

export interface SoundCardInput {
  /** Track title as the artist wrote it. Untrusted. */
  title: string;
  /** Display name of the artist, or "" when unknown. Untrusted. */
  artist: string;
  masterTokenId: string;
  licenceId: string;
  /** Collector editions are labelled as editions; a standard licence as a numbered licence. */
  collector: boolean;
  audioBase64: string;
  audioMime: string;
  /** A complete `data:image/...;base64,` URL, or "" for no cover. */
  coverDataUrl: string;
}

/** JSON that is safe to place inside a `<script>` element. */
function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * The player page. Pure: same input, same bytes — which is what lets the invariant pin it.
 */
export function buildSoundCardHtml(input: SoundCardInput): string {
  const data = scriptSafeJson({
    t: input.title,
    r: input.artist,
    s: input.masterTokenId,
    e: input.licenceId,
    k: input.collector,
    a: input.audioBase64,
    m: input.audioMime,
    c: input.coverDataUrl,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sound card</title>
<style>
html,body{height:100%;margin:0;background:#0a0f12;color:#f2eee6;overflow:hidden}
body{font-family:Georgia,"Times New Roman",Times,serif;display:flex;align-items:center;justify-content:center}
#card{position:relative;width:min(100vw,100vh);height:min(100vw,100vh);cursor:pointer;user-select:none;-webkit-user-select:none}
canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.k{position:absolute;font-family:"Courier New",Courier,monospace;font-size:max(9px,2.2vmin);letter-spacing:.08em;color:#8a9299;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:46%}
#tl{top:3%;left:3.5%}#tr{top:3%;right:3.5%;text-align:right}
#bl{bottom:3%;left:3.5%}#br{bottom:3%;right:3.5%;text-align:right}
#btn{position:absolute;left:50%;bottom:8.5%;transform:translateX(-50%);font:inherit;font-size:max(11px,2.8vmin);letter-spacing:.06em;background:#b08d57;color:#0a0f12;border:1px solid #d4b87f;padding:.5em 1.2em;cursor:pointer}
#btn:hover{background:#d4b87f}
#btn:focus-visible{outline:2px solid #d4b87f;outline-offset:2px}
</style>
</head>
<body>
<div id="card">
<canvas id="cv"></canvas>
<span class="k" id="tl"></span><span class="k" id="tr"></span>
<span class="k" id="bl"></span><span class="k" id="br"></span>
<button id="btn" type="button">Play</button>
</div>
<script id="d" type="application/json">${data}</script>
<script>
(function () {
  var D = JSON.parse(document.getElementById("d").textContent);
  var cv = document.getElementById("cv"), g = cv.getContext("2d"), btn = document.getElementById("btn");
  var N = 150, env = [], buffer = null, ctx = null, src = null, el = null;
  var playing = false, startedAt = 0, dur = 3, raf = 0, pos = 0;
  var still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (var i = 0; i < N; i++) env.push(0.12);

  function num(s) { return String(s).replace(/\\B(?=(\\d{3})+(?!\\d))/g, ","); }
  document.getElementById("tl").textContent = D.t;
  document.getElementById("tr").textContent = (D.k ? "ED. " : "NO. ") + num(D.e);
  document.getElementById("bl").textContent = D.r || ("MASTER " + D.s);

  var cover = null;
  if (D.c) { cover = new Image(); cover.onload = function () { if (!playing) draw(pos); }; cover.src = D.c; }

  function bytes() {
    var bin = atob(D.a), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }
  function measure(b) {
    buffer = b; dur = b.duration || 3;
    var ch = b.getChannelData(0), step = Math.floor(ch.length / N) || 1, peak = 0, out = [];
    for (var i = 0; i < N; i++) {
      var sum = 0, from = i * step, to = Math.min(ch.length, from + step);
      for (var j = from; j < to; j++) sum += ch[j] * ch[j];
      var v = Math.sqrt(sum / Math.max(1, to - from)); out.push(v); if (v > peak) peak = v;
    }
    for (var k = 0; k < N; k++) env[k] = peak ? out[k] / peak : 0;
    if (!playing) draw(pos);
  }
  // Decoding needs no user gesture on an offline context, so the ring is the real song at rest.
  try {
    var Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var off = new Off(1, 1, 44100);
    var p = off.decodeAudioData(bytes(), measure, function () {});
    if (p && p.catch) p.catch(function () {});
  } catch (e) {}

  function rng(seed) {
    var a = seed >>> 0;
    return function () { a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  // The licence id can exceed 2^32 in principle; fold every digit in so no two ids share a seed by truncation.
  var seed = 2166136261;
  for (var q = 0; q < String(D.e).length; q++) seed = Math.imul(seed ^ String(D.e).charCodeAt(q), 16777619);
  var r = rng(seed), bands = [];
  for (var b = 0; b < 3; b++) bands.push({ petals: 5 + Math.floor(r() * 11), inner: 2 + Math.floor(r() * 5), strands: 3 + Math.floor(r() * 3), amp: 0.022 + r() * 0.03, phase: r() * Math.PI * 2, spin: (r() - 0.5) * 0.5 });

  function draw(t) {
    var dpr = Math.min(window.devicePixelRatio || 1, 2), w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    var cx = w / 2, cy = h * 0.46, R = Math.min(w, h) * 0.43, prog = Math.min(1, t / dur);
    var level = playing ? env[Math.min(N - 1, Math.floor(prog * N))] : 0;
    g.clearRect(0, 0, w, h);
    var r0 = R * 0.78, maxBar = R * 0.16;
    g.lineWidth = Math.max(1, R * 0.008);
    for (var i = 0; i < N; i++) {
      var a = -Math.PI / 2 + (i / N) * Math.PI * 2, len = 2 + env[i] * maxBar;
      g.strokeStyle = t > 0 && i / N <= prog ? "#d4b87f" : "#6d5836";
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len)); g.stroke();
    }
    g.strokeStyle = "#23303a"; g.lineWidth = 1; g.beginPath(); g.arc(cx, cy, r0 - 4, 0, Math.PI * 2); g.stroke();
    var radii = [0.65, 0.52, 0.4];
    for (var bi = 0; bi < bands.length; bi++) {
      var B = bands[bi], base = R * radii[bi], amp = R * B.amp * (1 + level * 1.6), turn = still ? 0 : t * B.spin;
      for (var s = 0; s < B.strands; s++) {
        var ph = B.phase + (s / B.strands) * Math.PI * 2 + turn;
        g.strokeStyle = s === 0 ? "#b08d57" : "#6d5836"; g.globalAlpha = s === 0 ? 0.95 : 0.7; g.lineWidth = 0.9; g.beginPath();
        for (var k = 0; k <= 360; k++) {
          var th = (k / 360) * Math.PI * 2, rr = base + amp * Math.sin(B.petals * th + ph) * (1 + 0.35 * Math.sin(B.inner * th - ph));
          var x = cx + Math.cos(th) * rr, y = cy + Math.sin(th) * rr;
          if (k) g.lineTo(x, y); else g.moveTo(x, y);
        }
        g.closePath(); g.stroke();
      }
    }
    g.globalAlpha = 1;
    var rc = R * 0.26 * (1 + level * 0.04);
    g.save(); g.beginPath(); g.arc(cx, cy, rc, 0, Math.PI * 2); g.clip();
    if (cover && cover.complete && cover.naturalWidth) {
      var sz = Math.min(cover.naturalWidth, cover.naturalHeight);
      g.drawImage(cover, (cover.naturalWidth - sz) / 2, (cover.naturalHeight - sz) / 2, sz, sz, cx - rc, cy - rc, rc * 2, rc * 2);
    } else { g.fillStyle = "#141c22"; g.fillRect(cx - rc, cy - rc, rc * 2, rc * 2); }
    g.restore();
    g.strokeStyle = "#b08d57"; g.lineWidth = 1.2; g.beginPath(); g.arc(cx, cy, rc + 3, 0, Math.PI * 2); g.stroke();
    document.getElementById("br").textContent = Math.min(dur, t).toFixed(1) + " / " + dur.toFixed(1) + " s";
  }

  function now() { return el ? el.currentTime : ctx ? ctx.currentTime - startedAt : 0; }
  function tick() { pos = now(); draw(pos); if (playing) raf = requestAnimationFrame(tick); }
  function setState(on) { playing = on; btn.textContent = on ? "Stop" : "Play"; btn.setAttribute("aria-pressed", String(on)); }
  function finish() { cancelAnimationFrame(raf); el = null; src = null; setState(false); pos = dur; draw(dur); }
  function stop() {
    cancelAnimationFrame(raf);
    if (src) { src.onended = null; try { src.stop(); } catch (e) {} src = null; }
    if (el) { el.pause(); el = null; }
    setState(false); pos = 0; draw(0);
  }
  function viaElement() {
    el = new Audio("data:" + D.m + ";base64," + D.a);
    el.onended = finish;
    el.play().then(function () { setState(true); tick(); }, function () { el = null; btn.textContent = "Play"; });
  }
  function play() {
    if (playing) { stop(); return; }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !buffer) { viaElement(); return; }
    try {
      if (!ctx) ctx = new AC();
      var go = function () {
        src = ctx.createBufferSource(); src.buffer = buffer; src.connect(ctx.destination);
        src.onended = finish; startedAt = ctx.currentTime; src.start(); setState(true); tick();
      };
      if (ctx.state === "suspended") ctx.resume().then(go, viaElement); else go();
    } catch (e) { viaElement(); }
  }
  document.getElementById("card").addEventListener("click", play);
  window.addEventListener("resize", function () { if (!playing) draw(pos); });
  draw(0);
})();
</script>
</body>
</html>
`;
}

/** A metadata document as the upload route writes it. Unknown keys are carried through. */
export interface TokenMetadata {
  name?: unknown;
  image?: unknown;
  animation_url?: unknown;
  external_url?: unknown;
  attributes?: unknown;
  [key: string]: unknown;
}

/**
 * The edition's own metadata: the base document with the player as its `animation_url`.
 *
 * The preview the base document carried moves to `audio_url`. Parts of this app read a
 * licence's `animation_url` as playable audio; an HTML page there would be a dead player, so
 * the audio keeps a field of its own and those readers prefer it.
 */
export function buildEditionMetadata(
  base: TokenMetadata,
  opts: { licenceId: string; playerUrl: string; collector: boolean },
): TokenMetadata {
  const { collector_token_uri: _pointer, ...rest } = base;
  const trait = opts.collector ? "Edition" : "Licence";
  const attributes = Array.isArray(base.attributes)
    ? base.attributes.filter(
        (a) => (a as { trait_type?: unknown })?.trait_type !== trait,
      )
    : [];
  const doc: TokenMetadata = {
    ...rest,
    animation_url: opts.playerUrl,
    attributes: [...attributes, { trait_type: trait, value: opts.licenceId }],
  };
  if (typeof base.animation_url === "string" && base.animation_url) {
    doc.audio_url = base.animation_url;
  }
  return doc;
}

/** Audio type from the bytes themselves. An IPFS gateway's header is a guess from no filename. */
export function sniffAudioMime(bytes: Uint8Array): string {
  const tag = (o: number, s: string) =>
    bytes.length >= o + s.length &&
    [...s].every((c, i) => bytes[o + i] === c.charCodeAt(0));
  if (tag(0, "RIFF") && tag(8, "WAVE")) return "audio/wav";
  if (tag(0, "ID3")) return "audio/mpeg";
  if (bytes.length > 1 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
    return "audio/mpeg";
  if (tag(0, "OggS")) return "audio/ogg";
  if (tag(0, "fLaC")) return "audio/flac";
  if (tag(4, "ftyp")) return "audio/mp4";
  return "";
}

function sniffImageMime(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0x52 && bytes[8] === 0x57) return "image/webp";
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif";
  return "";
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SoundCardDeps {
  fetchImpl: FetchLike;
  pinataJwt: string;
  /** Host only, e.g. `example.mypinata.cloud`. */
  gateway: string;
  log?: (msg: string) => void;
  /**
   * Shrinks a cover to a small JPEG, or returns null if it cannot. Injected so this file
   * stays import-free; without it only covers already under {@link MAX_COVER_BYTES} appear.
   */
  shrinkCover?: (bytes: Uint8Array) => Promise<Uint8Array | null>;
}

export interface SoundCardRequest {
  /** The uri the licence would otherwise carry: collector artwork, or the master's own. */
  baseUri: string;
  masterTokenId: bigint;
  licenceId: bigint;
  collector: boolean;
  artistName?: string;
}

const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{20,})$/;
const IPFS_PATH = /^(\/[A-Za-z0-9._~-]+)*$/;

/**
 * The gateway URL for a piece of IPFS content, or null for anything else.
 *
 * Every address this file fetches comes out of metadata an artist wrote: the collector
 * pointer, the preview, the cover. Fetching whatever is written there would let a master's
 * metadata aim this server at any host it can reach, on a buyer's click. So the only things
 * fetched are IPFS content ids, and only through our own gateway; a full URL is accepted only
 * if it already is that gateway. Redirects are refused for the same reason.
 */
export function ipfsGatewayUrl(uri: string, gateway: string): string | null {
  if (!gateway || typeof uri !== "string") return null;
  let rest: string;
  const own = `https://${gateway}/ipfs/`;
  if (uri.startsWith("ipfs://")) rest = uri.slice("ipfs://".length);
  else if (uri.startsWith(own)) rest = uri.slice(own.length);
  else return null;
  const slash = rest.indexOf("/");
  const cid = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? "" : rest.slice(slash);
  if (!CID.test(cid) || !IPFS_PATH.test(path)) return null;
  // Dots are legal in a file name, so the pattern allows them; a segment made only of dots
  // would walk out from under the content id once the gateway normalised the URL.
  if (path.split("/").some((seg) => seg === "." || seg === "..")) return null;
  return `${own}${cid}${path}`;
}

/** The body, or null once it passes `maxBytes`. Stops reading there; a header can lie. */
async function readCapped(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > maxBytes || !res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  if (total === 0) return null;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

async function fetchBytes(
  deps: SoundCardDeps,
  uri: string,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const url = ipfsGatewayUrl(uri, deps.gateway);
  if (!url) return null;
  const res = await deps.fetchImpl(url, {
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  return readCapped(res, maxBytes);
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/**
 * Pin the page inside a folder and return the folder's content id, or "".
 *
 * A path, not a bare name: Pinata pins `card/player.html` as a folder holding `player.html`,
 * so the page has an address ending in `.html`. A bare content id has no name a marketplace
 * could recognise as a page. The reply must itself say it is a folder.
 */
async function pinPlayer(deps: SoundCardDeps, html: string, name: string) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([html], { type: "text/html" }),
    `card/${PLAYER_FILE_NAME}`,
  );
  form.append("pinataMetadata", JSON.stringify({ name }));
  const res = await deps.fetchImpl(PINATA_FILE_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${deps.pinataJwt}` },
    body: form,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 2),
  });
  if (!res.ok) return "";
  const body = (await res.json()) as { IpfsHash?: unknown; MimeType?: unknown };
  if (typeof body.IpfsHash !== "string" || !CID.test(body.IpfsHash)) return "";
  if (body.MimeType !== "directory") return "";
  return body.IpfsHash;
}

/**
 * Whether the folder we pinned really lists the page under the name we are about to write
 * on-chain.
 *
 * ## Why the page itself is not fetched back
 *
 * It used to be, and the first real purchase with cards on (licence 1000008, 2026-12-22) got
 * no card because of it. Pinata refuses to serve HTML from a `*.mypinata.cloud` gateway:
 * "This content cannot be served through gateways with a *.mypinata.cloud subdomain. Please
 * add a custom domain." The pin was correct; the read-back could never succeed, and an https
 * link to that gateway could never have played anywhere.
 *
 * So the licence points at `ipfs://<folder>/player.html`, which no single gateway owns, and
 * the check asks the one question still open after pinning: is the file in that folder under
 * that name. The bytes need no second look — the content id is a hash of them. The folder
 * listing is the gateway's own page (not our HTML), so it is served, and it links each entry
 * as `/ipfs/<folder>/<name>`.
 */
async function folderListsPlayer(deps: SoundCardDeps, dirCid: string) {
  const res = await deps.fetchImpl(`https://${deps.gateway}/ipfs/${dirCid}/`, {
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return `listing answered ${res.status}`;
  const listing = await readCapped(res, 256 * 1024);
  if (!listing) return "listing was empty or too large";
  const text = new TextDecoder().decode(listing);
  return text.includes(`href="/ipfs/${dirCid}/${PLAYER_FILE_NAME}"`)
    ? ""
    : "listing does not name the page";
}

async function pinJson(deps: SoundCardDeps, doc: TokenMetadata) {
  const res = await deps.fetchImpl(PINATA_JSON_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${deps.pinataJwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(doc),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return "";
  const body = (await res.json()) as { IpfsHash?: unknown };
  return typeof body.IpfsHash === "string" ? body.IpfsHash : "";
}

async function build(
  req: SoundCardRequest,
  deps: SoundCardDeps,
): Promise<string> {
  const log = deps.log ?? (() => {});
  if (!deps.pinataJwt || !deps.gateway || !req.baseUri) return "";

  const metaBytes = await fetchBytes(deps, req.baseUri, MAX_METADATA_BYTES);
  if (!metaBytes) return "";
  const base = JSON.parse(new TextDecoder().decode(metaBytes)) as TokenMetadata;
  if (!base || typeof base !== "object" || Array.isArray(base)) return "";

  const previewUri =
    typeof base.animation_url === "string" ? base.animation_url : "";
  if (!previewUri) {
    log("no preview audio in the base metadata; edition sells without a card");
    return "";
  }
  const audio = await fetchBytes(deps, previewUri, MAX_AUDIO_BYTES);
  if (!audio) return "";
  const audioMime = sniffAudioMime(audio);
  if (!audioMime) {
    log("preview is not a recognised audio format; no card");
    return "";
  }

  // The cover is decoration. Its absence, size or type never costs the edition its card.
  let coverDataUrl = "";
  if (typeof base.image === "string" && base.image) {
    try {
      const raw = await fetchBytes(deps, base.image, MAX_COVER_SOURCE_BYTES);
      const small =
        raw && deps.shrinkCover ? await deps.shrinkCover(raw) : null;
      const img = small ?? (raw && raw.length <= MAX_COVER_BYTES ? raw : null);
      const mime = img ? sniffImageMime(img) : "";
      if (img && mime) coverDataUrl = `data:${mime};base64,${toBase64(img)}`;
    } catch {
      // no cover
    }
  }

  const licenceId = req.licenceId.toString();
  const title =
    typeof base.name === "string"
      ? base.name.replace(/\s*\(Collector Edition\)\s*$/i, "").trim()
      : "";
  const html = buildSoundCardHtml({
    title: title || `Track ${req.masterTokenId}`,
    artist: req.artistName ?? "",
    masterTokenId: req.masterTokenId.toString(),
    licenceId,
    collector: req.collector,
    audioBase64: toBase64(audio),
    audioMime,
    coverDataUrl,
  });

  const dirCid = await pinPlayer(deps, html, `sound-card-${licenceId}`);
  if (!dirCid) return "";
  const playerUrl = `ipfs://${dirCid}/${PLAYER_FILE_NAME}`;

  // Nothing becomes permanent until the folder is seen to hold the page under that name.
  const problem = await folderListsPlayer(deps, dirCid);
  if (problem) {
    log(`pinned player could not be confirmed in ${dirCid}: ${problem}`);
    return "";
  }

  const jsonCid = await pinJson(
    deps,
    buildEditionMetadata(base, {
      licenceId,
      playerUrl,
      collector: req.collector,
    }),
  );
  return jsonCid ? `ipfs://${jsonCid}` : "";
}

/**
 * The uri a licence should be minted with, or "" to use the caller's own.
 *
 * Never throws and never runs past {@link DEADLINE_MS}.
 */
export async function soundCardUri(
  req: SoundCardRequest,
  deps: SoundCardDeps,
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      build(req, deps),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve(""), DEADLINE_MS);
      }),
    ]);
  } catch (err) {
    (deps.log ?? (() => {}))(
      `card build failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return "";
  } finally {
    if (timer) clearTimeout(timer);
  }
}
