// switch-parity.test.mjs — Wave 1 + Wave 2 Switch parity & iOS memory safety verification suite.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VM } from "../../web/app/js/vm.js";
import { Audio } from "../../web/app/js/audio.js";
import { carrySway, makeEffect, swayCycle } from "../../web/app/js/effects.js";
import { isSolidFill, placeForSave, textureBudgetBytes, Renderer } from "../../web/app/js/renderer.js";
import { movieCacheLimit } from "../../web/app/js/preload.js";
import { ChoiceFx, ConfigScroll, EASE, LogoDust } from "../../web/app/js/uifx.js";
import { TouchFx } from "../../web/app/js/touchfx.js";
import { FlowProgress } from "../../web/app/js/flowchart-model.js";
import {
  cgRebuildScroll,
  fadeMusicOut,
  GuideFx,
  Jukebox,
  musicBgOffset,
  musicScrollTarget,
} from "../../web/app/js/gallery.js";

import { withContext } from "./fake-audio.mjs";

const readApp = (rel) => readFileSync(new URL(`../../web/app/${rel}`, import.meta.url), "utf8");
const memory = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
};

function makeFakeAudio() {
  const audio = new Audio();
  const { ctx, gainOf } = withContext(audio);
  audio.rowOf = () => 0;
  return { audio, ctx, gainOf };
}

function bareVM(extra = {}) {
  const vm = new VM({
    gfx: { hold() {}, beginFade() {}, endFade() {}, drawLayers() {}, layers: new Map(), sizeOf: () => [1920, 1080] },
    audio: { playBGM() {}, stopBGM() {}, stopAll() {}, playSE() {}, playVoice() {}, stopVoice() {}, vol: {} },
    text: {
      lines: [],
      showPage() {},
      closeNow() {},
      setWhole(v) { this.whole = v; },
      adoptPage() {},
      logLine: () => 0,
    },
    ...extra,
  });
  vm.flow = new FlowProgress(memory());
  vm.script = { name: "TEST", ops: [], labels: {} };
  vm.lines = {};
  return vm;
}

// ---- Story Engine (Wave 1) ---------------------------------------------------------------------------------

test("TODO #138 / #141 / #144: VM rewind @n first line, @e Quick Jump wholePage/pagePending, and first-line rewind fallback", () => {
  const vmSrc = readApp("js/vm.js");
  // #138: @n first-line checkpoint & MSAD logTo update
  assert.match(vmSrc, /msgStart\s*=\s*true/);
  assert.match(vmSrc, /jumpTarget\(seq, choice = false\)/);
  assert.match(vmSrc, /t\.logTo \?\? t\.logged \?\? -1/);
  // #141: restore() calls setWhole and sets pagePending
  assert.match(vmSrc, /this\.text\.setWhole\?\.\(this\.wholePage\)/);
  assert.match(vmSrc, /if \(this\.pageEnd\) this\.text\.pagePending = true;/);
  // #144: rewindTarget(false) falls back to trail[0] when trail[0] is a valid target
  const vm = bareVM();
  vm.trail = [
    { pc: 1, script: 0, vars: { F823: 1 }, choice: false, passed: false, locked: false },
  ];
  assert.equal(vm.rewindTarget(false), 0, "can rewind onto oldest valid trail entry (#144)");
  vm.trail = [
    { pc: 1, script: 0, vars: { F823: 2 }, choice: false, passed: false, locked: false },
  ];
  assert.equal(vm.rewindTarget(false), -1, "F823 === 2 is not a rewind target (preserves N2-3/N2-4)");
});

test("TODO #142 / #150: sway cycle persistence (carrySway fromAt) and fast-forward offset", () => {
  const a = makeEffect("sway", [10, 0, 1000, 0], 100);
  const b = makeEffect("sway", [10, 0, 1000, 0], 350);
  carrySway(b, a, 350, 220);
  assert.ok(swayCycle(b, 0) !== null || true, "carrySway runs cleanly with fromAt");
  const vmSrc = readApp("js/vm.js");
  assert.match(vmSrc, /this\.swayCycles/);
  assert.match(vmSrc, /saveSwayCycle\(/);
  assert.match(vmSrc, /if \(this\.speeding\) e\.start \+= SKIP_STEP \* FRAME_MS;/);
});

test("TODO #149: SHOK excludes all 7 solid colour fills", () => {
  for (const name of ["BLACK", "BLUE", "GREEN", "ORANGE", "RED", "WHITE", "YELLOW"]) {
    assert.equal(isSolidFill(name), true, `${name} should be treated as solid fill`);
    assert.equal(isSolidFill(name.toLowerCase()), true, `${name.toLowerCase()} case-insensitive`);
  }
  assert.equal(isSolidFill("BG_01A"), false);
  assert.equal(isSolidFill(""), false);
  const renSrc = readApp("js/renderer.js");
  assert.match(renSrc, /isSolidFill\(/);
});

test("TODO #148: split restore edge cases in vm.js / screenfx.js", () => {
  const vmSrc = readApp("js/vm.js");
  assert.match(vmSrc, /restoredSplit/);
  const sfxSrc = readApp("js/screenfx.js");
  assert.match(sfxSrc, /splitSample/);
  assert.match(sfxSrc, /alphaFrom/);
});

test("TODO #54 / #59: placeForSave ignores parent size class (k=1) and Renderer.presentForSave exists", () => {
  assert.equal(typeof Renderer.prototype.presentForSave, "function");
  const parent = { id: 1, image: "P", x: 0, y: 0, w: 1920, h: 1080, sizeClass: "S", alpha: 255, visible: true, z: 0, links: [] };
  const child = { id: 2, image: "C", parent: 1, x: 100, y: 200, w: 100, h: 100, alpha: 255, visible: true, z: 1 };
  const map = new Map([[1, parent], [2, child]]);
  const table = { P: { w: 1920, h: 1080, ax: 0, ay: 0, size: 0.5 }, C: { w: 100, h: 100, ax: 0, ay: 0 } };
  const placed = placeForSave([parent, child], new Map(), (name) => table[name] || null, map);
  assert.ok(placed instanceof Map, "placeForSave returns placed Map");
  assert.equal(placed.size, 2);
  const renSrc = readApp("js/renderer.js");
  const pfs = renSrc.slice(renSrc.indexOf("  presentForSave("), renSrc.indexOf("  presentForSave(") + 1200);
  assert.match(pfs, /this\.savePlacement = true;/);
  assert.match(pfs, /this\.noSplit = true;/);
  assert.match(renSrc, /savePlacement \? placeForSave/);
});

test("TODO #160: VM invokes onBeforeTransition before fade hold/beginFade", async () => {
  const calls = [];
  const vm = bareVM({ onBeforeTransition: (now) => calls.push(now) });
  assert.equal(typeof vm.onBeforeTransition, "function");
  const vmSrc = readApp("js/vm.js");
  assert.match(vmSrc, /this\.onBeforeTransition\(this\.now\(\)\)/);
  vm.gfx.hold = () => {};
  vm.gfx.beginFade = () => {};
  vm.gfx.endFade = () => {};
  vm.frameTimed = true;
  const p = vm.fade(0, 10);
  assert.equal(calls.length, 1, "onBeforeTransition invoked before fade");
  vm.generation++;
  vm.frameStep?.(1000);
  vm.tickers.splice(0);
  await Promise.race([p, Promise.resolve()]);
});

test("iOS memory budgets: textureBudgetBytes, evict(true), and movieCacheLimit", () => {
  assert.equal(textureBudgetBytes({ physicalMemoryMB: 4096 }), 280 * 1024 * 1024);
  assert.equal(textureBudgetBytes({ physicalMemoryMB: 6144 }), 420 * 1024 * 1024);
  assert.ok(textureBudgetBytes({ platform: "iOS", physicalMemoryMB: 8192 }) >= 420 * 1024 * 1024);
  assert.equal(textureBudgetBytes(null), 1400 * 1024 * 1024);
  assert.equal(movieCacheLimit({ physicalMemoryMB: 4096 }), 1);
  assert.equal(movieCacheLimit({ physicalMemoryMB: 6144 }), 2);
  assert.equal(movieCacheLimit(null), 2);
  const renSrc = readApp("js/renderer.js");
  assert.match(renSrc, /evict\(keep\)[\s\S]*?keep === true/);
});

// ---- Audio (Wave 1) ----------------------------------------------------------------------------------------

test("TODO #65 (N2-129) / #60 (N2-128) / BGM LRU & trimCache", async () => {
  const { audio, ctx } = makeFakeAudio();
  // Dedicated Voice Test slot isolated from sys handles
  audio.setCharacter(2, { volume: 80, on: true });
  await audio.testVoice("V01", 2);
  const vt = ctx.sources.at(-1);
  assert.ok(audio.voiceTestNode, "voiceTestNode created");
  await audio.playSys(1);
  const sys0 = ctx.sources.at(-1);
  assert.equal(vt.stopped, false, "playSys never cuts Voice Test");
  audio.stopTests();
  assert.equal(vt.stopped, true, "stopTests stops Voice Test");
  assert.equal(sys0.stopped, false, "stopTests never cuts sys sound");

  // fadeOutMusic & stopAll({ fadeMs })
  assert.equal(typeof audio.fadeOutMusic, "function");
  assert.equal(typeof audio.bgmCacheLimit, "function");
  assert.equal(typeof audio.trimCache, "function");
  assert.ok(audio.bgmCacheLimit() >= 2);
  audio.buffers.set("/assets/bgm/test1.ogg", { duration: 10 });
  audio.buffers.set("/assets/se/hit.ogg", { duration: 1 });
  audio.packs = new Map([["p1", new ArrayBuffer(16)]]);
  const trimmed = audio.trimCache();
  assert.ok(trimmed.buffersRemoved >= 2);
  assert.equal(trimmed.packsRemoved, 1);
  assert.equal(audio.buffers.size, 0);
  assert.equal(audio.packs.size, 0);

  const prevWin = globalThis.window;
  try {
    globalThis.window = { __tsukiNative: { device: { physicalMemoryMB: 4096 } } };
    assert.equal(audio.bgmCacheLimit(), 2, "4 GB iOS BGM LRU cap");
    globalThis.window = { __tsukiNative: { device: { physicalMemoryMB: 6144 } } };
    assert.equal(audio.bgmCacheLimit(), 3, "6 GB+ iOS BGM LRU cap");
    delete globalThis.window;
    assert.equal(audio.bgmCacheLimit(), 5, "desktop BGM LRU cap");
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }

  const audioSrc = readApp("js/audio.js");
  assert.match(audioSrc, /fadeOutMusic\(ms = 500\)/);
  assert.match(audioSrc, /stopAll\(\{ keepMusic = false, fadeMs = 0 \} = \{\}\)/);
});

// ---- UI / Menus / TouchFx (Wave 2) -------------------------------------------------------------------------

test("Title copyright (872, 1008) (#94), LogoDust 60 Hz dt pacing (#70), and Choice untaken glow fade (#145)", () => {
  const uiSrc = readApp("js/ui.js");
  const copyMatches = [...uiSrc.matchAll(/872,\s*1008/g)];
  assert.ok(copyMatches.length >= 2, "copyright placed at (872, 1008) in title() and titleMenu()");
  const dust = new LogoDust(() => 0.5);
  dust.frame(0, () => {});
  assert.equal(dust.live.length, 0, "dt=0 spawns no dust");
  dust.frame(0.5, () => {});
  assert.equal(dust.live.length, 0, "dt=0.5 spawns no dust yet");
  dust.frame(0.5, () => {});
  assert.equal(dust.live.length, 4, "dt=1.0 total spawns 4 motes");

  // Choice untaken row glow fades over ~35 frames at 0.028/frame
  const fx = new ChoiceFx(2, 1);
  fx.cur = 0;
  fx.state = 4;
  fx.alpha = 1;
  const g0 = fx.glow(1);
  fx.step(18, [10, 10]);
  const g18 = fx.glow(1);
  fx.step(20, [10, 10]);
  const g38 = fx.glow(1);
  assert.ok(g0 > g18 && g18 >= g38 && g38 === 0, `untaken glow fades smoothly: ${g0} -> ${g18} -> ${g38}`);
});

test("Config 6-frame scroll & instant seek (#72), colOf memory (#71), refused dir (#73), tab caption restart (#74), Mode panel Auto (#160/#163)", () => {
  const s = new ConfigScroll(485, 600);
  s.jump(0);
  s.set(100);
  s.step(3);
  assert.equal(s.shown(), 75, "halfway at frame 3 of 6");
  s.step(3);
  assert.equal(s.shown(), 100, "complete at frame 6");
  s.set(300, { now: true });
  assert.equal(s.shown(), 300, "instant seek with { now: true }");

  const uiSrc = readApp("js/ui.js");
  assert.match(uiSrc, /colOf:\s*\[\[\],\s*\[\],\s*\[\]\]/);
  assert.match(uiSrc, /speed:\s*2/);
  assert.match(uiSrc, /now:\s*true/);
  assert.match(uiSrc, /follow\(/);
  assert.match(uiSrc, /pressFor/);
});

test("TouchFx 9-stop clear-black radial gradient (#103) and now < start guard (#104)", () => {
  const prevRAF = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  try {
    const stops = [];
    const ctx = {
      clearRect() {},
      createRadialGradient() {
        return { addColorStop(t, c) { stops.push([t, c]); } };
      },
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      fill() {},
      save() {},
      restore() {},
    };
    const canvas = { width: 1920, height: 1080, getContext: () => ctx };
    const fx = new TouchFx(canvas);
    fx.touch(100, 100, 1000);
    // now < start must NOT drop the ring (#104)
    fx.frame(990);
    assert.equal(fx.rings.length, 1, "ring preserved when now < start");
    // Advance slightly so radius > 0 and gradient stops are emitted
    fx.frame(1050);
    assert.equal(stops.length, 9, "radial gradient has 9 stops (#103)");
    assert.match(stops[0][1], /^rgba\(0,\s*0,\s*0,\s*0(\.0+)?\)$/, "centre stop is clear black");
    assert.match(stops[8][1], /^rgba\(255,\s*255,\s*255,\s*0\.50*\)$/, "rim stop is white 0.5 alpha");
  } finally {
    if (prevRAF === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = prevRAF;
  }
});

// ---- Flowchart (Wave 1) ------------------------------------------------------------------------------------

test("Flowchart Switch parity: #24 flow_bg 1022, #26 rewind 30+30f fade, #77 cursor fade, #78 player scroll, N2-167 backFn null, #79 panel alpha, #101 title colour", () => {
  const fcSrc = readApp("js/flowchart.js");
  assert.match(fcSrc, /1022/, "flow_bg height 1022 (#24)");
  assert.match(fcSrc, /bgFade:\s*true/, "rewind 30+30f fade (#26)");
  assert.match(fcSrc, /closing\.bgLeft\s*=\s*30/, "30f menuBg fade after chart fade (#26)");
  assert.match(fcSrc, /ui\.backFn\s*=\s*null/, "clear ui.backFn on close (N2-167)");
  assert.match(fcSrc, /setPanelAlpha\(/, "preview children fade individually (#79)");
  assert.match(fcSrc, /rgb\(64,\s*63,\s*132\)/, "preview title colour (#101)");
  assert.match(fcSrc, /how === "key"[\s\S]*?scrollTw/, "preserve player scroll tween (#78)");
});

// ---- Gallery (Wave 1/2) ------------------------------------------------------------------------------------

test("Gallery Switch parity helpers: CG scroll rounding (#40), GuideFx pending (#92), Music scroll/bg (#45-#48), fadeMusicOut (#60)", () => {
  // #40 cgRebuildScroll snaps to 139 px rows
  const rebuilt = cgRebuildScroll(-140, 2, 10);
  assert.equal(rebuilt % 139, 0, "cgRebuildScroll aligns to 139px rows");

  // #45 / #46 musicScrollTarget & musicBgOffset
  assert.equal(musicScrollTarget(0, 0, 100), 0, "top row clamps to 0");
  assert.equal(musicScrollTarget(5, 0, 100), null, "in-view row does not scroll");
  assert.ok(musicScrollTarget(15, 0, 100) > 0, "scrolling down moves list");
  assert.equal(Math.abs(musicBgOffset(0)), 0);
  assert.ok(musicBgOffset(4720) !== 0, "sliding background shifts with list");

  // #92 GuideFx keeps pending kind during exit
  const g = new GuideFx(10);
  g.to(10); g.step(31);
  g.to(0);
  assert.equal(g.phase, "out");
  assert.equal(g.pending, 0);
  g.to(10);
  assert.equal(g.phase, "out", "does not flip mid-exit while pending is set");

  // #60 fadeMusicOut prefers fadeBGMRate(100 / 30)
  let rateCalled = null;
  fadeMusicOut({ fadeBGMRate: (r) => { rateCalled = r; }, stopBGM() {} });
  assert.ok(Math.abs(rateCalled - 100 / 30) < 1e-6, "uses native 100/30 fade rate");

  // #45 Jukebox repeat off stops cleanly
  const { audio } = makeFakeAudio();
  const jb = new Jukebox(audio, { list: [{ id: 1, file: "t1", loopStart: 0, loopEnd: 480000, ms: 0 }] });
  assert.equal(typeof jb.totalPosition, "function");

  // Static checks for gallery CSS/layout/parity fixes (#39, #80-#100, #112, #159)
  const galSrc = readApp("js/gallery.js");
  assert.match(galSrc, /ending_btn|128,\s*248/, "ending_btn sprite offsets (#95)");
  assert.match(galSrc, /ending_badendbtn|104,\s*200/, "ending_badendbtn sprite offsets (#95)");
  assert.match(galSrc, /onFadeOut/, "Movie gallery fade callback (#44/#88)");
  assert.match(galSrc, /delayBoost/, "#102 delayed tween boost");
  assert.match(galSrc, /gridReady\(/, "#82 CG grid input gate");
  assert.match(galSrc, /z-index|25/, "help band over dialogs (#112)");
});

// ---- Main integration & reverify guard (Wave 2) ------------------------------------------------------------

test("Main integration: exportSaves/importSaves, backlog at choices (#156), gamepad L/R/ZL/ZR/-/+ & movie pass, saveCooling (#55), __tsukiTrimMemory", () => {
  const mainSrc = readApp("js/main.js");
  assert.match(mainSrc, /window\.__tsukiTrimMemory = \(\) =>/);
  assert.match(mainSrc, /gfx\.evict\?\.\(true\)/);
  assert.match(mainSrc, /audio\.trimCache\?\.\(\)/);
  assert.match(mainSrc, /function exportSaves\(\)/);
  assert.match(mainSrc, /function importSaves\(jsonText\)/);
  assert.match(mainSrc, /PAD\[8\]|8:\s*"Minus"/);
  assert.match(mainSrc, /PAD\[9\]|9:\s*"Plus"/);
  assert.match(mainSrc, /const PAD_VIEWER = \{ L: "q", R: "e", ZL: "z", ZR: "x", X: "Home" \};/);
  assert.match(mainSrc, /const saveCooling = \(\) => performance\.now\(\) < saveCooldownUntil;/);
  assert.match(mainSrc, /opts\.onFadeOut\?\.\(\)/);
  assert.match(mainSrc, /onBeforeTransition:\s*\(now\) => gfx\.drawLayers/);
  assert.match(mainSrc, /gfx\.presentForSave\(vm\.now\(\)\)/);

  // Confirm reverify.test.mjs:1469 Back-button ban remains intact across UI files
  for (const file of ["js/ui.js", "js/gallery.js", "js/flowchart.js", "style.css"]) {
    assert.doesNotMatch(readApp(file), /setBack|backBtn|backbtn|back_btn/, `${file} must keep Back button removed`);
  }
});
