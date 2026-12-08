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

test("valid palette, semantic, segment, and gradient extensions regenerate and pass check", (t) => {
  const tokens = structuredClone(original);
  tokens.color.primitive.ink[750] = "#123abc";
  tokens.color.primitive.test = { 100: "#ABCDEF", $comment: "New palette family" };
  tokens.color.semantic.bg.extra = { dark: "#123abc", light: "{color.primitive.test.100}" };
  tokens.color.segment.extra = { tint: "rgba(255,0,128,.5)", icon: "dot", label: "Extra" };
  tokens.surface.gradient.heat.stops.splice(1, 0, { at: 0.5, color: "{color.primitive.ink.750}" });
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

  const checked = run("--check");
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(readFileSync(output, "utf8"), contents);
});
