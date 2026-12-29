// Codec-aware iOS asset pack builder (web-dev/tools/build_ios_packs.py) and publisher (web-dev/ios/ci/publish_packs.sh).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BUILD_SCRIPT = fileURLToPath(new URL("../tools/build_ios_packs.py", import.meta.url));
const PUBLISH_SCRIPT = fileURLToPath(new URL("../ios/ci/publish_packs.sh", import.meta.url));

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeAsset(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function makeFixtureAssets() {
  const assets = makeTempDir("tsuki-assets-");
  const h264 = makeTempDir("tsuki-h264-");
  writeAsset(assets, "system.json", Buffer.from('{"ok":true}\n'));
  writeAsset(assets, "scripts/00_00.json", Buffer.from('{"script":"00_00"}\n'));
  writeAsset(assets, "img/bg01.avif", Buffer.alloc(64, 0x11));
  writeAsset(assets, "movie/op1_arc.mp4", Buffer.alloc(96, 0x22));
  writeAsset(assets, "movie/titlebg1.mp4", Buffer.alloc(48, 0x33));
  writeAsset(assets, "pack/index.json", Buffer.from("{}"));
  // Loose voice/se should be skipped because pack/ exists.
  writeAsset(assets, "voice/skip.ogg", Buffer.alloc(16, 0x99));
  writeAsset(assets, "se/skip.ogg", Buffer.alloc(16, 0x88));

  writeFileSync(join(h264, "op1_arc.mp4"), Buffer.alloc(120, 0x44));
  writeFileSync(join(h264, "titlebg1.mp4"), Buffer.alloc(52, 0x55));
  return { assets, h264 };
}

function runPython(args) {
  return spawnSync("python3", args, { encoding: "utf8" });
}

function extractPublishSnippet() {
  const script = readFileSync(PUBLISH_SCRIPT, "utf8");
  const match = script.match(/python3 -c '([\s\S]*?)' "\$dir\/index\.json"/);
  assert.ok(match, "publish_packs.sh must contain the Python part-listing snippet");
  return match[1];
}

test("build_ios_packs.py without --movie-h264 produces backward-compatible format 1 index with av1 movie tags", () => {
  const { assets, h264 } = makeFixtureAssets();
  const out = makeTempDir("tsuki-packs-av1-");
  try {
    const res = runPython([BUILD_SCRIPT, "--assets", assets, "--out", out]);
    assert.equal(res.status, 0, res.stderr || res.stdout);

    const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8"));
    assert.equal(index.format, 1);
    assert.equal(index.variants, undefined);
    assert.ok(index.parts.length >= 2);

    const allFiles = index.parts.flatMap((p) => p.files.map((f) => f.p));
    assert.ok(allFiles.includes("system.json"));
    assert.ok(allFiles.includes("movie/op1_arc.mp4"));
    assert.ok(allFiles.includes("movie/titlebg1.mp4"));
    assert.ok(!allFiles.includes("voice/skip.ogg"));
    assert.ok(!allFiles.includes("se/skip.ogg"));
    assert.equal(index.fileCount, allFiles.length);
    assert.equal(index.totalBytes, index.parts.reduce((s, p) => s + p.size, 0));

    const movieParts = index.parts.filter((p) => p.files.some((f) => f.p.startsWith("movie/")));
    assert.ok(movieParts.length > 0);
    for (const mp of movieParts) {
      assert.equal(mp.codec, "av1");
      assert.ok(mp.files.every((f) => f.p.startsWith("movie/")));
    }
    const nonMovieParts = index.parts.filter((p) => !p.files.some((f) => f.p.startsWith("movie/")));
    for (const np of nonMovieParts) {
      assert.equal(np.codec, undefined);
    }

    // Verify part contents match SHA-256 on disk.
    for (const p of index.parts) {
      const buf = readFileSync(join(out, p.name));
      assert.equal(buf.length, p.size);
      assert.equal(sha256(buf), p.sha256);
    }

    // publish_packs.sh snippet lists all base parts.
    const snippet = extractPublishSnippet();
    const pub = runPython(["-c", snippet, join(out, "index.json")]);
    assert.equal(pub.status, 0, pub.stderr);
    const listed = pub.stdout.trim().split("\n").filter(Boolean);
    assert.deepEqual(new Set(listed), new Set(index.parts.map((p) => p.name)));
  } finally {
    rmSync(assets, { recursive: true, force: true });
    rmSync(h264, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("build_ios_packs.py with --movie-h264 keeps base parts backward compatible, emits variants.h264, verifies hashes, and cleans only stale parts", () => {
  const { assets, h264 } = makeFixtureAssets();
  const outBase = makeTempDir("tsuki-packs-base-");
  const outBoth = makeTempDir("tsuki-packs-both-");
  try {
    const rBase = runPython([BUILD_SCRIPT, "--assets", assets, "--out", outBase]);
    assert.equal(rBase.status, 0, rBase.stderr || rBase.stdout);
    const baseIndex = JSON.parse(readFileSync(join(outBase, "index.json"), "utf8"));

    // Plant a stale part file to confirm cleanup removes stale parts while keeping both AV1 and H.264 parts.
    const stale = join(outBoth, "assets-0000000000000000.part");
    writeFileSync(stale, Buffer.from("stale"));

    const rBoth = runPython([BUILD_SCRIPT, "--assets", assets, "--out", outBoth, "--movie-h264", h264]);
    assert.equal(rBoth.status, 0, rBoth.stderr || rBoth.stdout);
    const idx = JSON.parse(readFileSync(join(outBoth, "index.json"), "utf8"));

    // Backward compatibility: base index fields are identical.
    assert.equal(idx.format, 1);
    assert.equal(idx.id, baseIndex.id);
    assert.equal(idx.totalBytes, baseIndex.totalBytes);
    assert.equal(idx.fileCount, baseIndex.fileCount);
    assert.deepEqual(idx.parts, baseIndex.parts);

    // H.264 variant validation.
    assert.ok(idx.variants && idx.variants.h264, "index.json must include variants.h264");
    const v = idx.variants.h264;
    assert.equal(v.replaces, "movie");
    assert.equal(v.fileCount, 2);
    assert.equal(v.totalBytes, 120 + 52);
    assert.ok(v.parts.length >= 1);
    for (const p of v.parts) {
      assert.equal(p.codec, "h264");
      assert.ok(p.files.every((f) => f.p.startsWith("movie-h264/")));
      const buf = readFileSync(join(outBoth, p.name));
      assert.equal(buf.length, p.size);
      assert.equal(sha256(buf), p.sha256);
    }

    // Stale part removed, all base + variant parts retained.
    const diskParts = readdirSync(outBoth).filter((n) => n.endsWith(".part"));
    const expectedParts = new Set([
      ...idx.parts.map((p) => p.name),
      ...v.parts.map((p) => p.name),
    ]);
    assert.deepEqual(new Set(diskParts), expectedParts);

    // publish_packs.sh lists both AV1 base parts and H.264 variant parts with no duplicates.
    const snippet = extractPublishSnippet();
    const pub = runPython(["-c", snippet, join(outBoth, "index.json")]);
    assert.equal(pub.status, 0, pub.stderr);
    const listed = pub.stdout.trim().split("\n").filter(Boolean);
    assert.equal(listed.length, expectedParts.size);
    assert.deepEqual(new Set(listed), expectedParts);

    // Standalone --verify succeeds.
    const okVerify = runPython([BUILD_SCRIPT, "--out", outBoth, "--verify"]);
    assert.equal(okVerify.status, 0, okVerify.stderr || okVerify.stdout);

    // Corrupting a variant part fails --verify.
    const vPartPath = join(outBoth, v.parts[0].name);
    const original = readFileSync(vPartPath);
    const flipped = Buffer.from(original);
    flipped[0] ^= 0xff;
    writeFileSync(vPartPath, flipped);
    const badHash = runPython([BUILD_SCRIPT, "--out", outBoth, "--verify"]);
    assert.notEqual(badHash.status, 0);
    assert.match(badHash.stdout, /variant\[h264\].*size or hash differs/);

    // Removing a variant part fails --verify.
    unlinkSync(vPartPath);
    const missingPart = runPython([BUILD_SCRIPT, "--out", outBoth, "--verify"]);
    assert.notEqual(missingPart.status, 0);
    assert.match(missingPart.stdout, /variant\[h264\].*missing/);
  } finally {
    rmSync(assets, { recursive: true, force: true });
    rmSync(h264, { recursive: true, force: true });
    rmSync(outBase, { recursive: true, force: true });
    rmSync(outBoth, { recursive: true, force: true });
  }
});

test("build_ios_packs.py fails clearly when --movie-h264 is missing a movie file", () => {
  const { assets, h264 } = makeFixtureAssets();
  const out = makeTempDir("tsuki-packs-missing-");
  try {
    unlinkSync(join(h264, "titlebg1.mp4"));
    const res = runPython([BUILD_SCRIPT, "--assets", assets, "--out", out, "--movie-h264", h264]);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /titlebg1\.mp4/);
  } finally {
    rmSync(assets, { recursive: true, force: true });
    rmSync(h264, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});
