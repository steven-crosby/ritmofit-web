#!/usr/bin/env node
// iOS emitter — the second target promised by 08-ios-web-alignment and the web
// generator's header. Reads the SAME tokens.json source of truth and writes
// ios/RFTokens.swift (colors, type roles, spacing, radius, motion, tempo, and the
// intensity/segment/ribbon language). Web (build-tokens.mjs) and iOS stay in
// lockstep because both derive from tokens.json.
//
//   node scripts/build-tokens-ios.mjs
//
// The Swift file expects a `Color(hex:)` initializer in the host app (the Ritmo Studio
// iOS repo already provides one); this emitter intentionally does not redefine it.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tokens = JSON.parse(readFileSync(join(root, "tokens.json"), "utf8"));

// --- value resolution -------------------------------------------------------
const PRIM = /^\{color\.primitive\.(\w+)\.(\w+)\}$/;
const HEX = /^#[0-9a-f]{6}$/i;
const RGBA = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+(?:\.\d+)?|\.\d+)\s*\)$/;

// These names already appear in the generated Swift API. Check for them even
// when the source group also allows additional entries.
const REQUIRED_PRIMITIVES = {
  ink: [500, 600, 700, 800, 850, 900, 950],
  bone: [0, 50, 100, 200, 300, 400, 500],
  copper: [200, 300, 400, 500, 600, 700],
  ember: [200, 300, 400, 500, 600],
  cyan: [300, 400, 500, 600, 700],
  plasma: [400, 500, 600],
  amber: [400, 500, 600],
  violet: [400, 500],
};
const REQUIRED_SEMANTIC_ROLES = {
  bg: ["base", "raised", "overlay", "sunken", "live"],
  text: ["primary", "secondary", "tertiary", "on-accent"],
  state: ["positive", "caution", "danger", "info"],
  border: ["subtle", "default", "strong"],
  live: ["text-supporting", "danger", "primary-from", "primary-to"],
};

function tokenError(path, reason) {
  console.error(
    `ERROR: ${reason} at tokens.json:${path}. Restore the token or update its emitter path, then run ` +
      "node scripts/build-tokens-ios.mjs and node scripts/build-tokens-ios.mjs --check from ritmofit_design_system.",
  );
  process.exit(1);
}

function requiredToken(path) {
  const value = path
    .split(".")
    .reduce((node, key) => (node != null && Object.hasOwn(node, key) ? node[key] : undefined), tokens);
  if (value == null) tokenError(path, "Missing required token");
  return value;
}

function tokenKeys(path, requiredKeys) {
  const group = requiredToken(path);
  if (typeof group !== "object" || Array.isArray(group)) tokenError(path, "Invalid token group");
  for (const key of requiredKeys) requiredToken(`${path}.${key}`);
  return Object.keys(group).filter((key) => !key.startsWith("$"));
}

function numberToken(path, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const value = requiredToken(path);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) {
    tokenError(path, "Invalid numeric token");
  }
  return value;
}

function textToken(path) {
  const value = requiredToken(path);
  if (typeof value !== "string" || !value.trim()) tokenError(path, "Invalid text token");
  return value;
}

function hexColor(value) {
  return `Color(hex: "${value.slice(1).toUpperCase()}")`;
}

function primitiveColor(path) {
  const value = requiredToken(path);
  if (typeof value !== "string" || !HEX.test(value)) tokenError(path, "Invalid primitive color token");
  return hexColor(value);
}

// Resolve a token value to a Swift Color expression.
function swiftColor(path) {
  const value = requiredToken(path);
  if (typeof value !== "string") tokenError(path, "Invalid required color token");
  const primitive = value.match(PRIM);
  if (primitive) return primitiveColor(`color.primitive.${primitive[1]}.${primitive[2]}`);
  if (HEX.test(value)) return hexColor(value);

  const rgba = value.match(RGBA);
  if (rgba) {
    const [red, green, blue, alpha] = rgba.slice(1).map(Number);
    const channels = [red, green, blue];
    if (channels.every((channel) => channel <= 255) && alpha <= 1) {
      const hex = channels.map((channel) => channel.toString(16).padStart(2, "0")).join("");
      return `${hexColor("#" + hex)}.opacity(${alpha})`;
    }
  }
  tokenError(path, "Invalid required color token");
}

// The existing stops define the minimum ramp size. Positions and added stops can vary.
function gradientStops(path, minimumStops) {
  const stops = requiredToken(path);
  if (!Array.isArray(stops)) tokenError(path, "Invalid gradient stops");
  if (stops.length < minimumStops) tokenError(path, `Expected at least ${minimumStops} gradient stops`);
  return stops.map((_, index) => {
    const position = numberToken(`${path}.${index}.at`, { min: 0, max: 1 });
    const color = swiftColor(`${path}.${index}.color`);
    return `        (${position}, ${color}),`;
  });
}

// --- builder ----------------------------------------------------------------
const L = [];
const p = (s = "") => L.push(s);

p("// RFTokens.swift");
p("// GENERATED from tokens.json by scripts/build-tokens-ios.mjs — do not edit by hand.");
p("// Single source of truth shared with web (mockups/theme.css). Re-run the emitter");
p("// after changing tokens.json. Requires a `Color(hex:)` initializer in the host app.");
p("");
p("import SwiftUI");
p("");

// Primitives
p("/// Raw palette. Prefer the semantic RFColor roles below in product code.");
p("enum RFColorPrimitive {");
for (const family of tokenKeys("color.primitive", Object.keys(REQUIRED_PRIMITIVES))) {
  const path = `color.primitive.${family}`;
  const requiredSteps = Object.hasOwn(REQUIRED_PRIMITIVES, family) ? REQUIRED_PRIMITIVES[family] : [];
  for (const step of tokenKeys(path, requiredSteps)) {
    p(`    static let ${family}${step} = ${primitiveColor(`${path}.${step}`)}`);
  }
}
p("}");
p("");

// Semantic colors — emitted twice: RFColor (dark, default) + RFColorLight (opt-in).
const camel = (k) => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
function colorMembers(variant) {
  const out = [];
  const roles = (group) => tokenKeys(`color.semantic.${group}`, REQUIRED_SEMANTIC_ROLES[group]);
  const pick = (role) => swiftColor(`color.semantic.${role}.${variant}`);
  const add = (name, val) => out.push(`    static let ${name} = ${val}`);
  for (const k of roles("bg")) add(`bg${cap(k)}`, pick(`bg.${k}`));
  for (const k of roles("text")) add(`text${cap(camel(k))}`, pick(`text.${k}`));
  add("brandPrimary", pick("brand.primary"));
  add("brandStrong", pick("brand.primary-strong"));
  add("brandHover", pick("brand.primary-hover"));
  add("brandMuted", pick("brand.primary-muted"));
  add("interactive", pick("interactive.default"));
  add("interactiveHover", pick("interactive.hover"));
  add("interactivePressed", pick("interactive.pressed"));
  add("focusRing", pick("interactive.focus-ring"));
  out.push(`    static let peak = ${pick("peak.glow")} // plasma — peak affect only`);
  add("peakBright", pick("peak.bright"));
  for (const k of roles("state")) {
    out.push(`    static let state${cap(k)} = ${pick(`state.${k}`)} // icon: ${textToken(`color.semantic.state.${k}.icon`)}`);
  }
  for (const k of roles("border")) add(`border${cap(k)}`, pick(`border.${k}`));
  // Live-scoped re-maps: apply these onto the standard roles inside a Live screen
  // only (Live targets AAA on bgLive). Dark-equal, like bgLive itself.
  for (const k of roles("live")) {
    add(`live${cap(camel(k))}`, pick(`live.${k}`));
  }
  return out;
}

p("/// Semantic color roles. copper = identity, cyan = interaction, plasma = peak affect.");
p("/// RFColor is the default (dark). Adopt RFColorLight explicitly for the opt-in light theme.");
p("enum RFColor {");
colorMembers("dark").forEach((l) => p(l));
p("}");
p("");
p("/// Opt-in light theme. Live (bgLive) stays dark in both themes.");
p("/// RFGlass emits dark navigation colors. The source tokens also define headerLight and borderLight.");
p("/// Wire to the active color scheme at use site.");
p("enum RFColorLight {");
colorMembers("light").forEach((l) => p(l));
p("}");
p("");

// Radius
p("enum RFRadius {");
for (const key of tokenKeys("radius", ["sheet", "panel", "card", "input", "control", "pill"])) {
  p(`    static let ${key}: CGFloat = ${numberToken(`radius.${key}`, { min: 0 })}`);
}
p("}");
p("");

// Spacing (4pt grid; named by point value)
p("/// 4pt grid. Named by point value (RFSpace.x16 == 16pt).");
p("enum RFSpace {");
for (const key of tokenKeys("space", [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16])) {
  const points = numberToken(`space.${key}`, { min: 0, integer: true });
  p(`    static let x${points}: CGFloat = ${points}`);
}
p("}");
p("");

// Typography
const fonts = tokenKeys("typography.family.ios", ["display", "ui", "data"]);
const fontNames = new Set(fonts);
const WEIGHT = {
  100: ".ultraLight",
  200: ".thin",
  300: ".light",
  400: ".regular",
  500: ".medium",
  600: ".semibold",
  700: ".bold",
  800: ".heavy",
  900: ".black",
};
p("enum RFFontFamily: String {");
for (const key of fonts) {
  p(`    case ${key} = "${textToken(`typography.family.ios.${key}`)}"`);
}
p("}");
p("");
p("struct RFTextStyle {");
p("    let size: CGFloat");
p("    let lineHeight: CGFloat");
p("    let weight: Font.Weight");
p("    let trackingEm: CGFloat");
p("    let family: RFFontFamily");
p("    /// Letter spacing in points for this size (SwiftUI .tracking expects points).");
p("    var tracking: CGFloat { trackingEm * size }");
p("    /// Additive line spacing for SwiftUI .lineSpacing.");
p("    var lineSpacing: CGFloat { lineHeight - size }");
p("}");
p("");
p("enum RFType {");
const typeRoles = [
  "display-xl", "display-lg", "display", "title", "heading", "body", "body-strong",
  "label", "caption", "data-hero", "data-lg", "data",
];
for (const key of tokenKeys("typography.scale", typeRoles)) {
  const path = `typography.scale.${key}`;
  const size = numberToken(`${path}.size`, { min: 0 });
  const line = numberToken(`${path}.line`, { min: 0 });
  const weight = WEIGHT[numberToken(`${path}.weight`)];
  if (!weight) tokenError(`${path}.weight`, "Unsupported Swift font weight");
  const tracking = numberToken(`${path}.tracking`);
  const family = textToken(`${path}.family`);
  if (!fontNames.has(family)) tokenError(`${path}.family`, `Unknown Swift font family "${family}"`);
  p(
    `    static let ${camel(key)} = RFTextStyle(size: ${size}, lineHeight: ${line}, weight: ${weight}, trackingEm: ${tracking}, family: .${family})`,
  );
}
p("}");
p("");

// Motion
const ms = (x) => (x / 1000).toFixed(3).replace(/0+$/, "").replace(/\.$/, ".0");
p("enum RFMotion {");
p("    /// Durations in seconds.");
for (const key of tokenKeys("motion.duration", ["instant", "fast", "base", "slow"])) {
  p(`    static let ${key}: TimeInterval = ${ms(numberToken(`motion.duration.${key}`, { min: 0 }))}`);
}
p("    /// Cubic-bezier control points (x1, y1, x2, y2) — feed UnitCurve.bezier (iOS 17+).");
for (const key of tokenKeys("motion.easing", ["standard", "decelerate", "snap", "onBeat"])) {
  const path = `motion.easing.${key}`;
  const curve = /^cubic-bezier\(([^)]+)\)$/.exec(textToken(path));
  const points = curve?.[1].split(",").map((point) => point.trim());
  if (
    points?.length !== 4 ||
    points.some((point) => !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(point) || !Number.isFinite(Number(point))) ||
    [points[0], points[2]].some((point) => Number(point) < 0 || Number(point) > 1)
  ) {
    tokenError(path, "Invalid cubic-bezier easing token");
  }
  p(`    static let ease${cap(key)}: (CGFloat, CGFloat, CGFloat, CGFloat) = (${points.map(Number).join(", ")})`);
}
p("}");
p("");

// Tempo
p("/// The signature primitive — the interface keeps time. Beat derives from BPM.");
p("enum RFTempo {");
p(`    static let defaultBPM: Double = ${numberToken("tempo.default-bpm", { min: 0 })}`);
p("    /// Seconds per beat at a given BPM. Pulse animations repeat on this duration.");
p("    static func beatDuration(bpm: Double) -> Double { 60.0 / bpm }");
p("    /// On-beat pulse amplitude — subtle in planning's selected track, pronounced in Live.");
p(`    static let pulseScaleMax: CGFloat = ${numberToken("tempo.pulse.scale-max", { min: 0 })}`);
p(`    static let pulseLiveScaleMax: CGFloat = ${numberToken("tempo.pulse.live-scale-max", { min: 0 })}`);
p("}");
p("");

// Intensity
p("struct RFIntensityZone {");
p("    let enumValue: String");
p("    let zone: Int");
p("    let label: String");
p("    let bars: Int");
p("    let color: Color");
p("}");
p("");
p("/// Intensity ramp. ALWAYS render zone number + bar count + label; color reinforces only.");
p("/// all_out additionally earns the plasma peak glow (affect only).");
p("enum RFIntensity {");
p("    static let zones: [RFIntensityZone] = [");
for (const key of tokenKeys("color.intensity", ["none", "easy", "mod", "hard", "all_out"])) {
  const path = `color.intensity.${key}`;
  const tint = swiftColor(`${path}.value`);
  const zone = numberToken(`${path}.zone`, { min: 0, integer: true });
  const bars = numberToken(`${path}.bars`, { min: 0, integer: true });
  const label = textToken(`${path}.label`);
  p(`        RFIntensityZone(enumValue: "${key}", zone: ${zone}, label: "${label}", bars: ${bars}, color: ${tint}),`);
}
p("    ]");
p("    static let peakGlow = RFColor.peak // layered on all_out only");
p("}");
p("");

// Segments
p("/// Class sections — identified by icon + label first; tint is a soft reinforcing dot.");
p("enum RFSegment {");
for (const k of tokenKeys("color.segment", ["warmup", "climb", "sprint", "recovery", "cooldown"])) {
  const path = `color.segment.${k}`;
  p(`    static let ${camel(k)}Tint = ${swiftColor(`${path}.tint`)} // ${textToken(`${path}.icon`)} · ${textToken(`${path}.label`)}`);
}
p("}");
p("");

// Moves
p("/// Movement vocabulary. Placed moves reference the moves library, user_moves, or a freeform name.");
p("/// Grouped by the real moves.template enum. Identity = icon + label; moves stay color-neutral.");
p("enum RFMove {");
p(`    static let tint = ${swiftColor("color.move.tint")} // neutral; icon + label carry move identity`);
for (const k of tokenKeys("color.move.template", ["cycle", "hiit", "sculpt", "tread"])) {
  const path = `color.move.template.${k}`;
  p(`    static let ${k} = (icon: "${textToken(`${path}.icon`)}", label: "${textToken(`${path}.label`)}")`);
}
p("}");
p("");

// Ribbon
p("/// Energy ribbon gradient ramp (height encodes zone; color reinforces).");
p("enum RFRibbon {");
p("    static let stops: [(at: CGFloat, color: Color)] = [");
gradientStops("color.ribbon.stops", 4).forEach((stop) => p(stop));
p("    ]");
p(`    static let fillOpacity: CGFloat = ${numberToken("color.ribbon.fill-opacity", { min: 0, max: 1 })}`);
p(`    static let lineOpacity: CGFloat = ${numberToken("color.ribbon.line-opacity", { min: 0, max: 1 })}`);
p("}");
p("");

// Campaign heat gradient — brand-front affect only (copper→ember→plasma). Mirrors RFRibbon's shape.
// The ambient bloom is a web backdrop treatment; on iOS, heat shows via this gradient + RFColor.peak.
p("/// Campaign heat gradient — brand-front affect only (copper→ember→plasma). Never a control and");
p("/// never on a working surface. Build a LinearGradient from these stops at heatAngleDegrees.");
p("enum RFGradient {");
const heatStops = gradientStops("surface.gradient.heat.stops", 2);
p(`    static let heatAngleDegrees: Double = ${numberToken("surface.gradient.heat.angle")}`);
p("    static let heatStops: [(at: CGFloat, color: Color)] = [");
heatStops.forEach((stop) => p(stop));
p("    ]");
p("}");
p("");

// Glass — navigation surfaces only (tokens.surface.glass). The Mac's top bar is a planning
// header, which the web draws opaque in glass.header with the glass hairline (iOS RF-1214).
p("/// Glass navigation surfaces (dark theme). Planning headers are opaque, so content scrolling");
p("/// under them never muddies the boundary; the hairline under them is the glass border.");
p("enum RFGlass {");
p(`    static let header = ${swiftColor("surface.glass.header")}`);
p(`    static let border = ${swiftColor("surface.glass.border")}`);
p("}");
p("");

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const outDir = join(root, "ios");
const outPath = join(outDir, "RFTokens.swift");
const nextSwift = L.join("\n") + "\n";
const currentSwift = existsSync(outPath) ? readFileSync(outPath, "utf8") : null;
// `--check` (CI/verify): never write; exit non-zero if RFTokens.swift has drifted.
const checkOnly = process.argv.includes("--check");
if (currentSwift === nextSwift) {
  console.log("ios/RFTokens.swift already in sync.");
} else if (checkOnly) {
  console.error("ERROR: ios/RFTokens.swift is out of sync with tokens.json — run: node scripts/build-tokens-ios.mjs");
  process.exit(1);
} else {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(outPath, nextSwift);
  console.log(`Wrote ${outPath}`);
}
