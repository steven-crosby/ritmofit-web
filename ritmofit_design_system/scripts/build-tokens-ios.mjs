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

function colorError(path, reason) {
  console.error(
    `ERROR: ${reason} at tokens.json:${path}. Restore the token or update its emitter path, then run ` +
      "node scripts/build-tokens-ios.mjs and node scripts/build-tokens-ios.mjs --check from ritmofit_design_system.",
  );
  process.exit(1);
}

function requiredToken(path) {
  const value = path.split(".").reduce((node, key) => node?.[key], tokens);
  if (value == null) colorError(path, "Missing required color token");
  return value;
}

function colorEntries(path, requiredKeys) {
  const group = requiredToken(path);
  if (typeof group !== "object" || Array.isArray(group)) colorError(path, "Invalid color token group");
  for (const key of requiredKeys) {
    if (group[key] == null) colorError(`${path}.${key}`, "Missing required color token");
  }
  return Object.entries(group).filter(([key]) => !key.startsWith("$"));
}

function hexColor(value) {
  return `Color(hex: "${value.slice(1).toUpperCase()}")`;
}

function primitiveColor(path) {
  const value = requiredToken(path);
  if (typeof value !== "string" || !HEX.test(value)) colorError(path, "Invalid primitive color token");
  return hexColor(value);
}

// Resolve a token value to a Swift Color expression.
function swiftColor(path) {
  const value = requiredToken(path);
  if (typeof value !== "string") colorError(path, "Invalid required color token");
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
  colorError(path, "Invalid required color token");
}

function gradientStops(path) {
  const stops = requiredToken(path);
  if (!Array.isArray(stops) || stops.length < 2) colorError(path, "Invalid gradient stops");
  return stops.map((stop, index) => {
    const color = swiftColor(`${path}.${index}.color`);
    return `        (${stop.at}, ${color}),`;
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
for (const [family] of colorEntries("color.primitive", Object.keys(REQUIRED_PRIMITIVES))) {
  const path = `color.primitive.${family}`;
  const requiredSteps = Object.hasOwn(REQUIRED_PRIMITIVES, family) ? REQUIRED_PRIMITIVES[family] : [];
  for (const [step] of colorEntries(path, requiredSteps)) {
    p(`    static let ${family}${step} = ${primitiveColor(`${path}.${step}`)}`);
  }
}
p("}");
p("");

// Semantic colors — emitted twice: RFColor (dark, default) + RFColorLight (opt-in).
const camel = (k) => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
function colorMembers(variant) {
  const out = [];
  const roles = (group) => colorEntries(`color.semantic.${group}`, REQUIRED_SEMANTIC_ROLES[group]);
  const pick = (role) => swiftColor(`color.semantic.${role}.${variant}`);
  const add = (name, val) => out.push(`    static let ${name} = ${val}`);
  for (const [k] of roles("bg")) add(`bg${cap(k)}`, pick(`bg.${k}`));
  for (const [k] of roles("text")) add(`text${cap(camel(k))}`, pick(`text.${k}`));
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
  for (const [k, node] of roles("state")) {
    out.push(`    static let state${cap(k)} = ${pick(`state.${k}`)} // icon: ${node.icon}`);
  }
  for (const [k] of roles("border")) add(`border${cap(k)}`, pick(`border.${k}`));
  // Live-scoped re-maps: apply these onto the standard roles inside a Live screen
  // only (Live targets AAA on bgLive). Dark-equal, like bgLive itself.
  for (const [k] of roles("live")) {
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
for (const [k, n] of Object.entries(tokens.radius)) {
  if (k.startsWith("$")) continue;
  p(`    static let ${k}: CGFloat = ${n}`);
}
p("}");
p("");

// Spacing (4pt grid; named by point value)
p("/// 4pt grid. Named by point value (RFSpace.x16 == 16pt).");
p("enum RFSpace {");
for (const [, n] of Object.entries(tokens.space)) {
  if (typeof n !== "number") continue;
  p(`    static let x${n}: CGFloat = ${n}`);
}
p("}");
p("");

// Typography
const FONT = tokens.typography.family.ios;
const WEIGHT = { 300: ".light", 400: ".regular", 500: ".medium", 600: ".semibold", 700: ".bold", 800: ".heavy" };
p("enum RFFontFamily: String {");
for (const [k, v] of Object.entries(FONT)) {
  if (k.startsWith("$")) continue; // skip the $comment metadata key
  p(`    case ${k} = "${v}"`);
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
for (const [k, s] of Object.entries(tokens.typography.scale)) {
  if (k.startsWith("$")) continue;
  const w = WEIGHT[s.weight] || ".regular";
  p(
    `    static let ${camel(k)} = RFTextStyle(size: ${s.size}, lineHeight: ${s.line}, weight: ${w}, trackingEm: ${s.tracking}, family: .${s.family})`,
  );
}
p("}");
p("");

// Motion
const ms = (x) => (x / 1000).toFixed(3).replace(/0+$/, "").replace(/\.$/, ".0");
p("enum RFMotion {");
p("    /// Durations in seconds.");
for (const [k, n] of Object.entries(tokens.motion.duration)) p(`    static let ${k}: TimeInterval = ${ms(n)}`);
p("    /// Cubic-bezier control points (x1, y1, x2, y2) — feed UnitCurve.bezier (iOS 17+).");
for (const [k, v] of Object.entries(tokens.motion.easing)) {
  const pts = v.match(/cubic-bezier\(([^)]+)\)/);
  if (pts) p(`    static let ease${cap(k)}: (CGFloat, CGFloat, CGFloat, CGFloat) = (${pts[1].replace(/\s+/g, " ").trim()})`);
}
p("}");
p("");

// Tempo
p("/// The signature primitive — the interface keeps time. Beat derives from BPM.");
p("enum RFTempo {");
p(`    static let defaultBPM: Double = ${tokens.tempo["default-bpm"]}`);
p("    /// Seconds per beat at a given BPM. Pulse animations repeat on this duration.");
p("    static func beatDuration(bpm: Double) -> Double { 60.0 / bpm }");
p("    /// On-beat pulse amplitude — subtle in planning's selected track, pronounced in Live.");
p(`    static let pulseScaleMax: CGFloat = ${tokens.tempo.pulse["scale-max"]}`);
p(`    static let pulseLiveScaleMax: CGFloat = ${tokens.tempo.pulse["live-scale-max"]}`);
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
for (const [k, z] of colorEntries("color.intensity", ["none", "easy", "mod", "hard", "all_out"])) {
  const tint = swiftColor(`color.intensity.${k}.value`);
  p(`        RFIntensityZone(enumValue: "${k}", zone: ${z.zone}, label: "${z.label}", bars: ${z.bars}, color: ${tint}),`);
}
p("    ]");
p("    static let peakGlow = RFColor.peak // layered on all_out only");
p("}");
p("");

// Segments
p("/// Class sections — identified by icon + label first; tint is a soft reinforcing dot.");
p("enum RFSegment {");
for (const [k, s] of colorEntries("color.segment", ["warmup", "climb", "sprint", "recovery", "cooldown"])) {
  p(`    static let ${camel(k)}Tint = ${swiftColor(`color.segment.${k}.tint`)} // ${s.icon} · ${s.label}`);
}
p("}");
p("");

// Moves
p("/// Movement vocabulary. Placed moves reference the moves library, user_moves, or a freeform name.");
p("/// Grouped by the real moves.template enum. Identity = icon + label; moves stay color-neutral.");
p("enum RFMove {");
p(`    static let tint = ${swiftColor("color.move.tint")} // neutral; icon + label carry move identity`);
for (const [k, t] of colorEntries("color.move.template", ["cycle", "hiit", "sculpt", "tread"])) {
  p(`    static let ${k} = (icon: "${t.icon}", label: "${t.label}")`);
}
p("}");
p("");

// Ribbon
p("/// Energy ribbon gradient ramp (height encodes zone; color reinforces).");
p("enum RFRibbon {");
p("    static let stops: [(at: CGFloat, color: Color)] = [");
gradientStops("color.ribbon.stops").forEach((stop) => p(stop));
p("    ]");
p(`    static let fillOpacity: CGFloat = ${requiredToken("color.ribbon.fill-opacity")}`);
p(`    static let lineOpacity: CGFloat = ${requiredToken("color.ribbon.line-opacity")}`);
p("}");
p("");

// Campaign heat gradient — brand-front affect only (copper→ember→plasma). Mirrors RFRibbon's shape.
// The ambient bloom is a web backdrop treatment; on iOS, heat shows via this gradient + RFColor.peak.
p("/// Campaign heat gradient — brand-front affect only (copper→ember→plasma). Never a control and");
p("/// never on a working surface. Build a LinearGradient from these stops at heatAngleDegrees.");
p("enum RFGradient {");
const heatStops = gradientStops("surface.gradient.heat.stops");
p(`    static let heatAngleDegrees: Double = ${requiredToken("surface.gradient.heat.angle")}`);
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
