#!/usr/bin/env node
/**
 * Contrast check for the theme tokens.
 *
 *     node scripts/check-contrast.mjs
 *
 * Reads BOTH theme blocks out of src/theme.css, resolves every token — var(),
 * hex, rgba() and color-mix() in srgb or oklab — composites translucent colours
 * over the surface they sit on, and checks each text/background pair the UI
 * renders. Exits non-zero on any failure so it gates `npm run check`.
 *
 * Thresholds: 4.5:1 for text (WCAG AA), 3:1 for large text and UI boundaries.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "src/theme.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const TEXT = 4.5;
const LARGE = 3;

/* ── colour maths ─────────────────────────────────────────────────────────── */

const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function rgbToOklab([r, g, b]) {
  const [lr, lg, lb] = [r, g, b].map(toLin);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function oklabToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => Math.min(1, Math.max(0, toSrgb(c))));
}

/** A colour is [r, g, b, a] with channels 0..1 (sRGB, not premultiplied). */
function mix(space, c1, p1, c2) {
  const p2 = 1 - p1;
  const a = c1[3] * p1 + c2[3] * p2;
  if (a === 0) return [0, 0, 0, 0];
  const conv = space === "oklab" ? rgbToOklab : (x) => x;
  const back = space === "oklab" ? oklabToRgb : (x) => x;
  // A fully transparent side contributes no hue (premultiplied interpolation).
  const s1 = conv(c1.slice(0, 3));
  const s2 = conv(c2.slice(0, 3));
  const out = [0, 1, 2].map((i) => (s1[i] * c1[3] * p1 + s2[i] * c2[3] * p2) / a);
  return [...back(out), a];
}

const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
const lum = (c) => {
  const [r, g, b] = c.slice(0, 3).map(toLin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (c) =>
  "#" + c.slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");

/* ── token resolution ─────────────────────────────────────────────────────── */

function block(selector) {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`no such selector in theme.css: ${selector}`);
  const open = css.indexOf("{", start);
  const end = css.indexOf("}", open);
  const out = {};
  for (const decl of css.slice(open + 1, end).split(";")) {
    const m = decl.match(/^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Split on top-level commas only. */
function args(s) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function resolve(value, vars, seen = new Set()) {
  const v = value.trim();
  let m;
  if ((m = v.match(/^var\((--[\w-]+)\)$/))) {
    if (seen.has(m[1]) || !(m[1] in vars)) throw new Error(`unresolvable ${m[1]}`);
    return resolve(vars[m[1]], vars, new Set([...seen, m[1]]));
  }
  if (v === "transparent") return [0, 0, 0, 0];
  if ((m = v.match(/^#([0-9a-f]{6})$/i)))
    return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).concat(1);
  if ((m = v.match(/^rgba?\(([^)]*)\)$/))) {
    const [r, g, b, a = "1"] = m[1].split(/[\s,/]+/).filter(Boolean);
    return [r, g, b].map((x) => Number(x) / 255).concat(Number(a));
  }
  if ((m = v.match(/^color-mix\(in (srgb|oklab),([\s\S]*)\)$/))) {
    const [a, b] = args(m[2]);
    const pa = a.match(/^([\s\S]+?)\s+([\d.]+)%$/);
    const pb = b.match(/^([\s\S]+?)\s+([\d.]+)%$/);
    const p = pa ? Number(pa[2]) / 100 : pb ? 1 - Number(pb[2]) / 100 : 0.5;
    return mix(m[1], resolve(pa ? pa[1] : a, vars, seen), p, resolve(pb ? pb[1] : b, vars, seen));
  }
  throw new Error(`can't resolve colour: ${v}`);
}

const shared = block(":root {\n  --font-display");
const light = { ...shared, ...block(':root[data-theme="light"] {') };
const dark = { ...shared, ...block(':root[data-theme="light"] {'), ...block(':root[data-theme="dark"] {') };

/* ── the pairs ────────────────────────────────────────────────────────────── */

let failures = 0;
function check(theme, what, fgToken, bgToken, need, t) {
  const page = resolve("var(--bg)", t);
  const bg = over(resolve(bgToken, t), over(resolve("var(--bg-card)", t), page));
  const fg = over(resolve(fgToken, t), bg);
  const r = ratio(fg, bg);
  const pass = r >= need;
  if (!pass) failures++;
  console.log(
    `  ${pass ? "ok  " : "FAIL"} ${theme.padEnd(5)} ${what.padEnd(40)} ${hex(fg)} on ${hex(bg)}  ` +
      `${r.toFixed(2)}:1 (need ${need})`
  );
}

for (const [name, t] of [["light", light], ["dark", dark]]) {
  console.log(`\n${name}`);
  const surfaces = ["--bg", "--bg-card", "--bg-sunken", "--bg-hover"];
  for (const s of surfaces) {
    check(name, `text on ${s.slice(2)}`, "var(--text)", `var(${s})`, TEXT, t);
    check(name, `text-muted on ${s.slice(2)}`, "var(--text-muted)", `var(${s})`, TEXT, t);
  }
  check(name, "accent (links, eyebrows) on bg", "var(--accent)", "var(--bg)", TEXT, t);
  check(name, "accent on bg-card", "var(--accent)", "var(--bg-card)", TEXT, t);
  check(name, "accent on accent-tint", "var(--accent)", "var(--accent-tint)", TEXT, t);
  check(name, "on-accent label on accent fill", "var(--on-accent)", "var(--accent)", TEXT, t);
  check(name, "CTA label on CTA fill", "var(--cta-ink)", "var(--cta)", TEXT, t);
  check(name, "CTA label on CTA hover", "var(--cta-ink)", "var(--cta-hover)", TEXT, t);
  check(name, "lime-ink on lime", "var(--lime-ink)", "var(--lime)", TEXT, t);
  check(name, "headline emphasis (cta) on bg, large", "var(--cta)", "var(--bg)", LARGE, t);
  check(name, "stat number on bg-card", "var(--stat)", "var(--bg-card)", TEXT, t);
  check(name, "stat unit on bg-card, large", "var(--stat-unit)", "var(--bg-card)", LARGE, t);
  check(name, "control outline on bg-card (UI)", "var(--line-strong)", "var(--bg-card)", LARGE, t);
  check(name, "focus ring (accent) on bg (UI)", "var(--accent)", "var(--bg)", LARGE, t);
  for (const s of ["error", "warning", "success"]) {
    check(name, `${s}-ink on ${s}-bg`, `var(--state-${s}-ink)`, `var(--state-${s}-bg)`, TEXT, t);
    check(name, `${s}-ink on bg-card`, `var(--state-${s}-ink)`, "var(--bg-card)", TEXT, t);
  }
  // Skill-level chips: text on levels 1-2, on-accent on 3-5 (SkillGraph).
  for (const l of [1, 2]) check(name, `text on rating-${l}`, "var(--text)", `var(--rating-${l})`, TEXT, t);
  for (const l of [3, 4, 5]) check(name, `on-accent on rating-${l}`, "var(--on-accent)", `var(--rating-${l})`, TEXT, t);
  // Legacy aliases still used by existing CSS.
  for (const s of ["good", "warning", "serious", "critical"]) {
    check(name, `legacy status-${s}-ink on card`, `var(--status-${s}-ink)`, "var(--bg-card)", TEXT, t);
  }
}

console.log(
  failures === 0
    ? "\nAll pairs clear WCAG AA.\n"
    : `\n${failures} pair(s) below threshold — fix the token, do not lower the bar.\n`
);
process.exit(failures === 0 ? 0 : 1);
