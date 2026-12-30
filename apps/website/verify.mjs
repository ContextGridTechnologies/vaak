import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const siteRoot = new URL(".", import.meta.url);
const html = await readFile(new URL("index.html", siteRoot), "utf8");
const privacy = await readFile(new URL("privacy.html", siteRoot), "utf8");
// Git checks this file out with CRLF on Windows; the published asset hash uses LF.
const css = (await readFile(new URL("styles.css", siteRoot), "utf8")).replace(/\r\n/g, "\n");
const positioning = await readFile(new URL("../../docs/POSITIONING.md", siteRoot), "utf8");
const roadmap = await readFile(new URL("../../docs/ROADMAP.md", siteRoot), "utf8");

const requiredHtml = [
  "Open-source voice typing for Windows and macOS",
  'rel="canonical" href="https://vaak.dev/"',
  "Vaak-Windows-Setup.exe",
  "github.com/ContextGridTechnologies/vaak",
  "aria-label=\"Main navigation\"",
  "alt=\"Vaak",
  "Type with your voice.",
  "wherever your cursor is",
  'class="voice-demo"',
  'class="voice-wave"',
  'aria-label="Replay example"',
  "<kbd>Ctrl</kbd> + <kbd>Win</kbd>",
  "<kbd>Control</kbd> + <kbd>Command</kbd>",
  'class="proof-bar"',
  "Open source",
  "No Vaak account",
  "Windows SHA-256 checksum",
  "These early builds are unsigned",
  'id="faq"',
  "What does local-first mean?",
  "Does audio leave my computer?",
  "Is Vaak free to use?",
  "What happens if managed credits run out?",
  "Which operating systems are available?",
  "https://github.com/ContextGridTechnologies/vaak/releases/latest/download/Vaak-Windows-Setup.exe",
  "https://github.com/ContextGridTechnologies/vaak/releases/latest/download/Vaak-Windows-Setup.exe.sha256",
  "https://github.com/ContextGridTechnologies/vaak/releases/latest/download/Vaak-macOS-AppleSilicon-Preview.dmg",
  "https://github.com/ContextGridTechnologies/vaak/releases/latest/download/Vaak-macOS-Intel-Preview.dmg",
  "id=\"pricing\"",
  "Pay as you go.",
  "Keep the app.",
  "No monthly subscription",
  "If you stop topping up",
  "continue with your own provider",
  "No monthly plan. No automatic renewal.",
  "1 credit per minute",
  "USD for 500 credits",
  "Bring your own provider",
  "Top-ups coming soon",
];

for (const text of requiredHtml) {
  if (!html.includes(text)) throw new Error(`Missing website requirement: ${text}`);
}

if (!html.includes("href=\"privacy.html\"")) throw new Error("Homepage footer must link to the privacy policy");

const stylesheetHref = `styles.css?v=${createHash("sha256").update(css).digest("hex").slice(0, 12)}`;
const pages = { index: html, privacy };
for (const name of ["terms", "refunds", "support"]) {
  pages[name] = await readFile(new URL(name + ".html", siteRoot), "utf8");
}
for (const [page, source] of Object.entries(pages)) {
  const footer = source.split("<footer>")[1] ?? "";
  for (const name of ["privacy", "terms", "refunds", "support"]) {
    if (!footer.includes(`href="${name}.html"`)) throw new Error(`${page} must link to ${name}`);
  }
  if (!source.includes(`href="${stylesheetHref}"`)) {
    throw new Error(`${page} must use the current versioned stylesheet`);
  }
}

for (const text of [
  "<title>Privacy Policy — Vaak</title>",
  "Effective December 27, 2026",
  "Website and hosting data",
  "Local desktop data",
  "Speech and rewrite providers",
  "Optional product telemetry",
  "Cloudflare",
  "PostHog",
  "We do not sell",
  "Your privacy rights",
  "Contact",
  "Both controls default to off",
  "Dictation records—including transcript text and local audio artifacts",
  "full destination window title",
  "Focused-field contents are not retained",
  "Managed transcription is an optional private pilot",
  "Public purchases, billing, and sync are not available in this pilot",
  "cached for 15 minutes",
  "Database backups can retain prior cached text",
  "do not place audio, transcripts, API keys, personal identifiers, or other sensitive information in a public GitHub issue",
]) {
  if (!privacy.includes(text)) throw new Error(`Missing privacy policy requirement: ${text}`);
}

if (!css.includes("@media (max-width: 700px)")) {
  throw new Error("Missing mobile layout");
}

for (const rule of [
  ":focus-visible",
  "prefers-reduced-motion: reduce",
  ".voice-demo",
  "@keyframes voice-level",
  "@keyframes text-cleanup",
  '.menu-toggle[aria-expanded="true"]',
  ".voice-demo * { animation: none !important; }",
  ".proof-bar",
  ".faq-list",
]) {
  if (!css.includes(rule)) throw new Error(`Missing website style requirement: ${rule}`);
}

for (const name of ["email", "chat", "notes"]) {
  const example = html.split(`<div id="${name}"`)[1]?.split("</div>")[0];
  if (!html.includes(`aria-controls="${name}"`) || !example?.includes('class="spoken"') || !example.includes('class="typed"')) {
    throw new Error(`Missing speech and text example for ${name}`);
  }
}
for (const [, id] of html.matchAll(/(?:href="#|aria-controls=")([^"]+)"/g)) {
  if (!html.includes(`id="${id}"`)) throw new Error(`Missing homepage target: ${id}`);
}
for (const [, asset] of (html + css).matchAll(/(?:src(?:set)?="|url\(")\/?(public\/[^"]+)"/g)) {
  await readFile(new URL(asset, siteRoot));
}

if (html.includes("analytics-live.png")) {
  throw new Error("Hero must demonstrate voice insertion instead of showing the analytics dashboard");
}

if (html.includes("class=\"principles\"")) {
  throw new Error("Repeated principles section should be replaced by answers to buyer questions");
}

const byoPricing = html.match(/<article class="pricing-option">([\s\S]*?)<\/article>/)?.[1] ?? "";
const managedPricing = html.match(/<article class="pricing-option pricing-option-managed">([\s\S]*?)<\/article>/)?.[1] ?? "";

for (const text of ["Bring your own provider", "Free", "pay your speech provider directly", "switch providers whenever you want"]) {
  if (!byoPricing.includes(text)) throw new Error(`Missing BYO pricing requirement: ${text}`);
}

if (html.includes("vaak://account/credits") || !pages.terms.includes('id="credits"')) {
  throw new Error("Public top-ups are closed. Link to the credit terms instead.");
}
for (const text of ['href="/terms#credits"', "Public purchases are not open yet", "$5", "USD for 500 credits", "$10", "USD for 1,100 credits", "+10% credits", "$20", "USD for 2,500 credits", "+25% credits", "1 credit per minute", "0.5 credits", "No monthly plan", "refunds.html", "terms.html"]) {
  if (!managedPricing.includes(text)) throw new Error(`Missing managed pricing requirement: ${text}`);
}

if (!pages.refunds.includes("applicable law") || !pages.refunds.includes("cannot cancel")) {
  throw new Error("Explain final purchases and consumer protections");
}
if (!pages.support.includes("vaak/issues/new/choose") || !pages.support.includes("GitHub issues are public")) {
  throw new Error("Provide a working support route with a privacy warning");
}
const pricingSources = [html, positioning, roadmap].join("\n");
if (/credits never expire/i.test(pricingSources)) throw new Error("Pricing must not promise non-expiring credits");
if (/Pro plan with fair-use limits/i.test(roadmap)) throw new Error("Roadmap still describes managed usage as a subscription plan");

const blog = await readFile(new URL("blog/index.html", siteRoot), "utf8");
const posts = (await readdir(new URL("blog/", siteRoot), { withFileTypes: true })).filter(entry => entry.isDirectory());
if (!html.includes('href="/blog/"') || !posts.length) {
  throw new Error("The homepage must link to a blog with at least one article");
}
const blogPaths = ["/blog/", ...posts.map(entry => `/blog/${entry.name}/`).sort()];
const lastmod = new Map();
for (const path of blogPaths) {
  const source = path === "/blog/" ? blog : await readFile(new URL(path.slice(1) + "index.html", siteRoot), "utf8");
  if (!source.includes(`rel="canonical" href="https://vaak.dev${path}"`) ||
      !source.includes(`href="/${stylesheetHref}"`)) {
    throw new Error(`Check the canonical URL and versioned stylesheet for ${path}`);
  }
  if (!source.includes('href="/#download"')) throw new Error(`Missing download link on ${path}`);
  pages[path] = source;
  if (path === "/blog/") continue;
  if (!blog.includes(`href="${path}"`)) throw new Error(`Missing blog link to ${path}`);
  const metadata = JSON.parse(source.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? "null");
  const headline = source.match(/<h1>(.*?)<\/h1>/)?.[1].replace(/<[^>]*>/g, "");
  if (metadata?.["@type"] !== "BlogPosting" || !headline || metadata.headline !== headline ||
      metadata.image !== `https://vaak.dev${path}preview.jpg` ||
      metadata.mainEntityOfPage !== `https://vaak.dev${path}` || !metadata.inLanguage ||
      !source.includes(`<html lang="${metadata.inLanguage}">`)) {
    throw new Error(`Check the article headline, URL and language metadata for ${path}`);
  }
  const { datePublished, dateModified = datePublished } = metadata;
  for (const date of [datePublished, dateModified]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date) {
      throw new Error(`Invalid blog date on ${path}`);
    }
  }
  if (dateModified < datePublished || !source.includes(`<time datetime="${datePublished}">`)) {
    throw new Error(`Check publication and update dates on ${path}`);
  }
  lastmod.set(path, dateModified);
  if (datePublished > (lastmod.get("/blog/") ?? "")) lastmod.set("/blog/", datePublished);
}

const notFound = await readFile(new URL("404.html", siteRoot), "utf8");
if (!notFound.includes('content="noindex"') || !notFound.includes('href="/blog/"') ||
    !notFound.includes(`href="/${stylesheetHref}"`)) throw new Error("Check the Pages 404 fallback");
const robots = await readFile(new URL("robots.txt", siteRoot), "utf8");
if (!robots.includes("Sitemap: https://vaak.dev/sitemap.xml") || robots.includes("<html")) {
  throw new Error("Check the sitemap directive in robots.txt");
}
const paths = [];
for (const [key, source] of Object.entries({ ...pages, "404": notFound })) {
  if (!source.split("</head>")[0].includes('<script src="/site-analytics.js"></script>')) {
    throw new Error(`Missing early analytics preference check on ${key}`);
  }
  if (key === "404") continue;
  const path = key === "index" ? "/" : key.startsWith("/") ? key : "/" + key;
  if (!source.includes(`rel="canonical" href="https://vaak.dev${path}"`)) {
    throw new Error(`Invalid canonical URL on ${path}`);
  }
  paths.push(path);
  if (path === "/" || path.startsWith("/blog/")) {
    if (!source.includes(`property="og:image" content="https://vaak.dev${path}preview.jpg"`) ||
        !source.includes('name="twitter:card" content="summary_large_image"')) {
      throw new Error(`Missing social card on ${path}`);
    }
    await readFile(new URL(path.slice(1) + "preview.jpg", siteRoot));
  }
}

await readFile(new URL("site-analytics.js", siteRoot));
if (!privacy.includes('id="analytics-toggle"')) throw new Error("Missing website analytics control");
const installers = {
  "Vaak-Windows-Setup.exe": "windows",
  "Vaak-macOS-AppleSilicon-Preview.dmg": "mac-apple-silicon",
  "Vaak-macOS-Intel-Preview.dmg": "mac-intel",
};
for (const [link, file] of html.matchAll(/<a [^>]*href="[^"]+\/releases\/latest\/download\/([^"]+)"/g)) {
  const platform = installers[file];
  if (platform) await readFile(new URL(`signals/download/${platform}.txt`, siteRoot));
  if (link.match(/data-installer="([^"]+)"/)?.[1] !== platform) {
    throw new Error(`Check installer click measurement on ${file}`);
  }
}

const sitemap = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...paths.sort().map(path => {
    const date = lastmod.get(path);
    const modified = date ? `<lastmod>${date}</lastmod>` : "";
    return `  <url><loc>https://vaak.dev${path}</loc>${modified}</url>`;
  }),
  "</urlset>",
  "",
].join("\n");
const output = new URL("sitemap.xml", siteRoot);
if (process.argv.includes("--write-sitemap")) await writeFile(output, sitemap);
if ((await readFile(output, "utf8")).replace(/\r\n/g, "\n") !== sitemap) {
  throw new Error("Refresh the sitemap with node apps/website/verify.mjs --write-sitemap");
}
console.log(`Website structure check passed (${paths.length} canonical URLs in sitemap).`);
