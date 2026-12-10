import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = "scripts/build-tokens-ios.mjs";
const swift = "ios/RFTokens.swift";
const original = JSON.parse(readFileSync(join(root, "tokens.json"), "utf8"));
const expectedSwift = readFileSync(join(root, swift), "utf8");

function fixture(t, tokens, { existing = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "rf-ios-tokens-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, dirname(script)));
  copyFileSync(join(root, script), join(dir, script));
  writeFileSync(join(dir, "tokens.json"), JSON.stringify(tokens));
  const output = join(dir, swift);
  if (existing) {
    mkdirSync(dirname(output));
    writeFileSync(output, expectedSwift);
  }
  return {
    output,
    run: (...flags) => spawnSync(process.execPath, [script, ...flags], { cwd: dir, encoding: "utf8" }),
  };
}

function change(path, value) {
  const tokens = structuredClone(original);
  const keys = path.split(".");
  const key = keys.pop();
  const parent = keys.reduce((node, name) => node[name], tokens);
  if (value === undefined) delete parent[key];
  else parent[key] = value;
  return tokens;
}

const renamedSegment = change("color.segment.warmup");
renamedSegment.color.segment.warmupRenamed = original.color.segment.warmup;
const renamedGlass = change("surface.glass.header");
renamedGlass.surface.glass.headerRenamed = original.surface.glass.header;
const missingReference = change("surface.glass.header", "{color.primitive.copper.999}");
const renamedHeatPosition = change("surface.gradient.heat.stops.1.at");
renamedHeatPosition.surface.gradient.heat.stops[1].offset = original.surface.gradient.heat.stops[1].at;
const shortenedRibbon = structuredClone(original);
shortenedRibbon.color.ribbon.stops.splice(2, 1);
const renamedTypeRole = change("typography.scale.body");
renamedTypeRole.typography.scale.bodyRenamed = original.typography.scale.body;


for (const [name, path, tokens] of [
  ["deleted semantic role", "color.semantic.bg.base", change("color.semantic.bg.base")],
  ["deleted semantic group", "color.semantic.bg", change("color.semantic.bg")],
  ["invalid semantic group", "color.semantic.bg", change("color.semantic.bg", [])],
  ["deleted dark variant", "color.semantic.bg.base.dark", change("color.semantic.bg.base.dark")],
  ["deleted light variant", "color.semantic.bg.base.light", change("color.semantic.bg.base.light")],
  ["deleted fixed role", "color.semantic.brand.primary.dark", change("color.semantic.brand.primary")],
  ["renamed segment", "color.segment.warmup", renamedSegment],
  ["deleted segment group", "color.segment", change("color.segment")],
  ["deleted segment tint", "color.segment.climb.tint", change("color.segment.climb.tint")],
  ["deleted intensity role", "color.intensity.easy", change("color.intensity.easy")],
  ["deleted intensity color", "color.intensity.easy.value", change("color.intensity.easy.value")],
  ["deleted move tint", "color.move.tint", change("color.move.tint")],
  ["deleted ribbon stops", "color.ribbon.stops", change("color.ribbon.stops")],
  ["deleted ribbon stop color", "color.ribbon.stops.0.color", change("color.ribbon.stops.0.color")],
  ["deleted campaign gradient", "surface.gradient.heat.stops", change("surface.gradient.heat")],
  ["deleted campaign stop color", "surface.gradient.heat.stops.0.color", change("surface.gradient.heat.stops.0.color")],
  ["renamed glass header", "surface.glass.header", renamedGlass],
  ["deleted glass border", "surface.glass.border", change("surface.glass.border")],
  ["deleted glass group", "surface.glass.header", change("surface.glass")],
  ["missing primitive reference", "color.primitive.copper.999", missingReference],
  ["deleted primitive family", "color.primitive.ink", change("color.primitive.ink")],
  ["deleted primitive step", "color.primitive.ink.900", change("color.primitive.ink.900")],
  ["numeric primitive", "color.primitive.ink.900", change("color.primitive.ink.900", 123456)],
  ["malformed primitive hex", "color.primitive.ink.900", change("color.primitive.ink.900", "#gggggg")],
  ["malformed hex", "surface.glass.border", change("surface.glass.border", "#12345")],
  ["malformed rgba", "surface.glass.border", change("surface.glass.border", "rgba(999,0,0,1.2.3)")],
  ["out-of-range channel", "surface.glass.border", change("surface.glass.border", "rgba(256,0,0,1)")],
  ["out-of-range alpha", "surface.glass.border", change("surface.glass.border", "rgba(0,0,0,1.01)")],
  ["deleted ribbon position", "color.ribbon.stops.0.at", change("color.ribbon.stops.0.at")],
  ["renamed campaign position", "surface.gradient.heat.stops.1.at", renamedHeatPosition],
  ["removed ribbon stop", "color.ribbon.stops", shortenedRibbon],
  ["invalid stop", "color.ribbon.stops.0.at", change("color.ribbon.stops.0", {})],
  ["nonnumeric stop position", "color.ribbon.stops.0.at", change("color.ribbon.stops.0.at", "0")],
  ["out-of-range stop position", "surface.gradient.heat.stops.1.at", change("surface.gradient.heat.stops.1.at", 1.2)],
  ["missing heat angle", "surface.gradient.heat.angle", change("surface.gradient.heat.angle")],
  ["missing fill opacity", "color.ribbon.fill-opacity", change("color.ribbon.fill-opacity")],
  ["invalid line opacity", "color.ribbon.line-opacity", change("color.ribbon.line-opacity", -0.1)],
  ["missing state icon", "color.semantic.state.info.icon", change("color.semantic.state.info.icon")],
  ["missing intensity zone", "color.intensity.easy.zone", change("color.intensity.easy.zone")],
  ["missing intensity label", "color.intensity.easy.label", change("color.intensity.easy.label")],
  ["missing intensity bars", "color.intensity.easy.bars", change("color.intensity.easy.bars")],
  ["fractional intensity bars", "color.intensity.easy.bars", change("color.intensity.easy.bars", 1.5)],
  ["missing segment icon", "color.segment.warmup.icon", change("color.segment.warmup.icon")],
  ["missing segment label", "color.segment.warmup.label", change("color.segment.warmup.label")],
  ["missing move template", "color.move.template.cycle", change("color.move.template.cycle")],
  ["missing move icon", "color.move.template.cycle.icon", change("color.move.template.cycle.icon")],
  ["missing move label", "color.move.template.cycle.label", change("color.move.template.cycle.label")],
  ["missing radius group", "radius", change("radius")],
  ["missing radius role", "radius.card", change("radius.card")],
  ["invalid radius", "radius.card", change("radius.card", "16px")],
  ["missing spacing role", "space.4", change("space.4")],
  ["invalid spacing", "space.4", change("space.4", "16")],
  ["missing font group", "typography.family.ios", change("typography.family.ios")],
  ["missing font role", "typography.family.ios.ui", change("typography.family.ios.ui")],
  ["renamed type role", "typography.scale.body", renamedTypeRole],
  ["missing type size", "typography.scale.body.size", change("typography.scale.body.size")],
  ["missing type line height", "typography.scale.body.line", change("typography.scale.body.line")],
  ["missing type tracking", "typography.scale.body.tracking", change("typography.scale.body.tracking")],
  ["missing type weight", "typography.scale.body.weight", change("typography.scale.body.weight")],
  ["invalid type weight", "typography.scale.body.weight", change("typography.scale.body.weight", 450)],
  ["missing type family", "typography.scale.body.family", change("typography.scale.body.family")],
  ["unknown type family", "typography.scale.body.family", change("typography.scale.body.family", "unknown")],
  ["missing duration role", "motion.duration.fast", change("motion.duration.fast")],
  ["invalid duration", "motion.duration.fast", change("motion.duration.fast", "140")],
  ["missing easing role", "motion.easing.standard", change("motion.easing.standard")],
  ["malformed easing", "motion.easing.standard", change("motion.easing.standard", "cubic-bezier(0, nah, 1, 1)")],
  ["missing default tempo", "tempo.default-bpm", change("tempo.default-bpm")],
  ["missing pulse scale", "tempo.pulse.scale-max", change("tempo.pulse.scale-max")],
  ["missing live pulse scale", "tempo.pulse.live-scale-max", change("tempo.pulse.live-scale-max")],
]) {
  test(`${name} fails generation and check with its path`, (t) => {
    const { output, run } = fixture(t, tokens);
    for (const flags of [[], ["--check"]]) {
      const result = run(...flags);
      assert.equal(result.status, 1, result.stderr || result.stdout);
      assert.ok(result.stderr.includes(`at tokens.json:${path}.`), result.stderr);
      assert.ok(result.stderr.includes(`node ${script} and node ${script} --check`), result.stderr);
      assert.equal(readFileSync(output, "utf8"), expectedSwift);
    }
  });
}

test("clean generation reproduces the artifact and check leaves a missing output directory alone", (t) => {
  const { output, run } = fixture(t, original, { existing: false });
  const missing = run("--check");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /out of sync/);
  assert.equal(existsSync(dirname(output)), false);

  const generated = run();
  assert.equal(generated.status, 0, generated.stderr);
  assert.equal(readFileSync(output, "utf8"), expectedSwift);
  const checked = run("--check");
  assert.equal(checked.status, 0, checked.stderr);
});

test("valid extensions regenerate and pass check", (t) => {
  const tokens = structuredClone(original);
  tokens.color.primitive.ink[750] = "#123abc";
  tokens.color.primitive.test = { 100: "#ABCDEF", $comment: "New palette family" };
  tokens.color.semantic.bg.extra = { dark: "#123abc", light: "{color.primitive.test.100}" };
  tokens.color.segment.extra = { tint: "rgba(255,0,128,.5)", icon: "dot", label: "Extra" };
  tokens.surface.gradient.heat.stops.splice(1, 0, { at: 0.5, color: "{color.primitive.ink.750}" });
  tokens.color.ribbon.stops.splice(2, 0, { at: 0.75, color: "#ABCDEF" });
  tokens.radius.extra = 14;
  tokens.space[7] = 28;
  tokens.typography.family.ios.extra = "Extra Font";
  tokens.typography.scale.extra = { size: 13, line: 16, weight: 300, tracking: 0, family: "extra" };
  tokens.motion.duration.extra = 100;
  tokens.motion.easing.extra = "cubic-bezier(.25, 0, .75, 1)";
  const { output, run } = fixture(t, tokens);

  const stale = run("--check");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /out of sync/);
  assert.equal(readFileSync(output, "utf8"), expectedSwift);

  const generated = run();
  assert.equal(generated.status, 0, generated.stderr);
  const contents = readFileSync(output, "utf8");
  assert.match(contents, /static let ink750 = Color\(hex: "123ABC"\)/);
  assert.match(contents, /static let bgExtra = Color\(hex: "123ABC"\)/);
  assert.match(contents, /static let bgExtra = Color\(hex: "ABCDEF"\)/);
  assert.match(contents, /static let extraTint = Color\(hex: "FF0080"\).opacity\(0.5\)/);
  assert.match(contents, /\(0.5, Color\(hex: "123ABC"\)\)/);

  assert.match(contents, /\(0.75, Color\(hex: "ABCDEF"\)\)/);
  assert.match(contents, /static let extra: CGFloat = 14/);
  assert.match(contents, /static let x28: CGFloat = 28/);
  assert.match(contents, /case extra = "Extra Font"/);
  assert.match(contents, /static let extra = RFTextStyle\(size: 13, lineHeight: 16, weight: \.light, trackingEm: 0, family: \.extra\)/);
  assert.match(contents, /static let extra: TimeInterval = 0.1/);
  assert.match(contents, /static let easeExtra:.* = \(0.25, 0, 0.75, 1\)/);

  const checked = run("--check");
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(readFileSync(output, "utf8"), contents);
});
