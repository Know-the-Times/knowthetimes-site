// Link preview for the Watch Log (tools.knowthetimes.com/watch/).
// Given a story link, it reads the page and returns the headline, source,
// date, and a short summary, so you don't have to type them.
//
// Only you can use it: the request must carry your Watch Log sign-in.
// It needs two Netlify environment variables (Site configuration >
// Environment variables): SUPABASE_URL and SUPABASE_ANON_KEY.

import dns from "node:dns/promises";
import net from "node:net";

const ALLOWED_ORIGINS = new Set([
  "https://tools.knowthetimes.com",
  "https://knowthetimes.com",
  "https://www.knowthetimes.com",
]);

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 9000;
const MAX_REDIRECTS = 5;

const KNOWN_SOURCES = {
  "apnews.com": "AP News",
  "reuters.com": "Reuters",
  "bbc.com": "BBC",
  "bbc.co.uk": "BBC",
  "nytimes.com": "The New York Times",
  "wsj.com": "The Wall Street Journal",
  "washingtonpost.com": "The Washington Post",
  "axios.com": "Axios",
  "politico.com": "POLITICO",
  "politico.eu": "POLITICO Europe",
  "foxnews.com": "Fox News",
  "cnn.com": "CNN",
  "nbcnews.com": "NBC News",
  "cbsnews.com": "CBS News",
  "abcnews.go.com": "ABC News",
  "theguardian.com": "The Guardian",
  "timesofisrael.com": "The Times of Israel",
  "jpost.com": "The Jerusalem Post",
  "israelhayom.com": "Israel Hayom",
  "aljazeera.com": "Al Jazeera",
  "bloomberg.com": "Bloomberg",
  "ft.com": "Financial Times",
  "zerohedge.com": "ZeroHedge",
  "reason.com": "Reason",
  "therecord.media": "The Record",
  "bleepingcomputer.com": "BleepingComputer",
  "x.com": "X",
  "twitter.com": "X",
  "youtube.com": "YouTube",
  "youtu.be": "YouTube",
  "substack.com": "Substack",
};

// ---------- helpers ----------

function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.has(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin || "");
  return allow
    ? {
        "access-control-allow-origin": origin,
        "access-control-allow-headers": "authorization, content-type",
        "access-control-allow-methods": "GET, OPTIONS",
        "access-control-max-age": "86400",
        vary: "origin",
      }
    : { vary: "origin" };
}

function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...corsHeaders(origin) },
  });
}

export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === "::" || v === "::1") return true;
    if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
    return v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") ||
      v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
  }
  return true;
}

async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error("That doesn't look like a link."); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Only web links can be previewed.");
  if (u.username || u.password) throw new Error("Links with passwords can't be previewed.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    throw new Error("That address can't be previewed.");
  }
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error("That address can't be previewed.");
  }
  return u;
}

async function readLimited(res) {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  try { await reader.cancel(); } catch {}
  const out = new Uint8Array(Math.min(size, MAX_BYTES));
  let offset = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, out.length - offset);
    out.set(c.subarray(0, take), offset);
    offset += take;
    if (offset >= out.length) break;
  }
  return out;
}

function decodeBytes(bytes, contentType = "") {
  const head = new TextDecoder("utf-8").decode(bytes.subarray(0, 4096));
  const charset =
    (contentType.match(/charset=([\w-]+)/i) || [])[1] ||
    (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] ||
    "utf-8";
  try { return new TextDecoder(charset.toLowerCase()).decode(bytes); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}

async function fetchPage(startUrl) {
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; KnowTheTimesLinkPreview/1.0; +https://knowthetimes.com)",
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
          "accept-language": "en-US,en;q=0.8",
        },
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location"), url).toString();
      continue;
    }
    const type = res.headers.get("content-type") || "";
    if (!/html|xml/i.test(type)) return { finalUrl: url, html: "", status: res.status };
    const bytes = await readLimited(res);
    return { finalUrl: url, html: decodeBytes(bytes, type), status: res.status };
  }
  throw new Error("That link redirects too many times.");
}

export function decodeEntities(text = "") {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘",
    rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", hellip: "…" };
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

function parseAttributes(tag) {
  const attrs = {};
  const re = /([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m;
  while ((m = re.exec(tag))) attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? "";
  return attrs;
}

function findInLd(node, keys, depth = 0) {
  if (!node || depth > 6) return undefined;
  if (Array.isArray(node)) {
    for (const n of node) {
      const v = findInLd(n, keys, depth + 1);
      if (v !== undefined) return v;
    }
    return undefined;
  }
  if (typeof node === "object") {
    for (const k of keys) {
      const v = node[k];
      if (typeof v === "string" && v) return v;
      if (v && typeof v === "object" && typeof v.name === "string") return v.name;
    }
    for (const v of Object.values(node)) {
      if (v && typeof v === "object") {
        const found = findInLd(v, keys, depth + 1);
        if (found !== undefined) return found;
      }
    }
  }
  return undefined;
}

function hostSource(url) {
  const host = new URL(url).hostname.replace(/^www\./, "").replace(/^m\./, "");
  for (const [domain, name] of Object.entries(KNOWN_SOURCES)) {
    if (host === domain || host.endsWith("." + domain)) {
      if (domain === "substack.com" && host !== "substack.com") break;
      return name;
    }
  }
  return host;
}

export function toEasternDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (isNaN(d)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return parts;
}

export function extractMeta(html, url) {
  const meta = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const a = parseAttributes(tag);
    const key = (a.property || a.name || a.itemprop || "").toLowerCase();
    if (key && a.content !== undefined && !(key in meta)) meta[key] = decodeEntities(a.content);
  }

  let ld = [];
  for (const block of html.match(/<script[^>]+application\/ld\+json[^>]*>[\s\S]*?<\/script>/gi) || []) {
    const body = block.replace(/^<script[^>]*>/i, "").replace(/<\/script>$/i, "");
    try { ld.push(JSON.parse(body)); } catch {}
  }

  const titleTag = decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
  const source =
    meta["og:site_name"] || meta["application-name"] ||
    findInLd(ld, ["publisher"]) || hostSource(url);

  let title = meta["og:title"] || meta["twitter:title"] || decodeEntities(findInLd(ld, ["headline"]) || "") || titleTag;
  // Drop a trailing " | Source" or " - Source" when it just repeats the source name.
  if (source && title) {
    const esc = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    title = title.replace(new RegExp(`\\s*[|\\-–—:]\\s*${esc}\\s*$`, "i"), "").trim();
  }

  const published =
    meta["article:published_time"] || meta["og:article:published_time"] || meta["datepublished"] ||
    meta["pubdate"] || meta["publish-date"] || meta["date"] || meta["dc.date"] || meta["sailthru.date"] ||
    findInLd(ld, ["datePublished", "dateCreated", "uploadDate"]) ||
    (html.match(/<time[^>]+datetime=["']([^"']+)["']/i) || [])[1];

  const summary = meta["og:description"] || meta["twitter:description"] || meta["description"] || "";

  let image = meta["og:image"] || meta["og:image:url"] || meta["twitter:image"] || null;
  if (image) {
    try { image = new URL(image, url).toString(); } catch { image = null; }
  }

  return {
    title: title.slice(0, 400),
    source: String(source).slice(0, 120),
    published_on: toEasternDate(published),
    summary: summary.slice(0, 600),
    image,
  };
}

async function signedIn(req) {
  const auth = req.headers.get("authorization") || "";
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!base || !key) return { ok: false, setup: true };
  if (!auth.toLowerCase().startsWith("bearer ")) return { ok: false };
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}/auth/v1/user`, {
      headers: { apikey: key, authorization: auth },
    });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}

// Some sites (Reuters, for one) block link readers and send back a
// "prove you're human" page. When that happens, build what we can from
// the link itself: most news links carry the headline and often the date.
const UPPER = new Set(["us", "usa", "uk", "ai", "un", "eu", "nato", "fbi", "cia", "nsa", "dhs", "doj", "dod", "fda",
  "cdc", "ftc", "sec", "irs", "imf", "gdp", "cbdc", "brics", "opec", "ice", "faa", "fema", "epa", "nasa", "ceo", "gop", "dc"]);

export function fromLink(rawUrl) {
  const u = new URL(rawUrl);
  const parts = decodeURIComponent(u.pathname).split("/").filter(Boolean);
  // Date: /2026/12/19/ or ...-2026-12-19 in the link.
  let date = null;
  const p = u.pathname;
  let m = p.match(/(20\d{2})[\/-](0[1-9]|1[0-2])[\/-](0[1-9]|[12]\d|3[01])/);
  if (m) date = `${m[1]}-${m[2]}-${m[3]}`;
  // Headline: the longest hyphenated piece of the path.
  const slug = parts.filter((x) => x.includes("-")).sort((a, b) => b.split("-").length - a.split("-").length)[0] || "";
  let words = slug.replace(/\.(s?html?|php|aspx?)$/i, "").split(/[-_]+/).filter(Boolean);
  // Drop trailing dates and ID codes like "2026-12-19" or "idUSKBN2X".
  while (words.length && (/^\d+$/.test(words.at(-1)) || /^id[a-z0-9]{6,}$/i.test(words.at(-1)) || /^[a-z0-9]{6,}$/i.test(words.at(-1)) && /\d/.test(words.at(-1)) && /[a-z]/i.test(words.at(-1)))) words.pop();
  const title = words.map((w, i) => {
    const lw = w.toLowerCase();
    if (UPPER.has(lw)) return lw.toUpperCase();
    return i === 0 ? lw.charAt(0).toUpperCase() + lw.slice(1) : lw;
  }).join(" ");
  return { title: words.length >= 3 ? title : "", published_on: date };
}

function looksBlocked(info, status, url) {
  const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  const t = (info.title || "").trim().toLowerCase();
  return status >= 400 || !t || t === host || t === "www." + host || /^[\w.-]+\.(com|org|net|co|io|news|media|gov|edu|uk)$/.test(t) ||
    /just a moment|access denied|attention required|are you a robot|verify you are human|captcha|forbidden|not found|subscribe to read/.test(t);
}

// ---------- handler ----------

export default async (req) => {
  const origin = req.headers.get("origin") || "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (req.method !== "GET") return json({ error: "Use GET." }, 405, origin);

  const who = await signedIn(req);
  if (who.setup) return json({ error: "The link preview isn't set up yet: add SUPABASE_URL and SUPABASE_ANON_KEY in Netlify." }, 500, origin);
  if (!who.ok) return json({ error: "Please sign in first." }, 401, origin);

  const target = new URL(req.url).searchParams.get("url") || "";
  try {
    const { finalUrl, html, status } = await fetchPage(target);
    let info = html ? extractMeta(html, finalUrl) : { title: "", source: hostSource(finalUrl), published_on: null, summary: "", image: null };
    if (looksBlocked(info, status, finalUrl)) {
      const guess = fromLink(target);
      info = { title: guess.title, source: hostSource(finalUrl), published_on: guess.published_on, summary: "", image: null, guessed: true };
    }
    return json({ ...info, url: target, final_url: finalUrl }, 200, origin);
  } catch (err) {
    // Couldn't reach the page at all: still try the link itself.
    try {
      await assertPublicUrl(target);
      const guess = fromLink(target);
      if (guess.title) return json({ title: guess.title, source: hostSource(target), published_on: guess.published_on, summary: "", image: null, guessed: true, url: target }, 200, origin);
    } catch {}
    const message = err?.name === "AbortError" ? "That site took too long to answer." : err?.message || "Couldn't read that page.";
    let source = "";
    try { source = hostSource(target); } catch {}
    return json({ error: message, source }, 200, origin);
  }
};

export const config = { path: "/api/link-preview" };
