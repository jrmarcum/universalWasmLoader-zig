// The package as a USER gets it: build a fresh consumer project against exactly
// `build.zig.zon`'s `.paths` (what `zig fetch` delivers), then run it.
//
// Usage: bun scripts/consumer-check.ts
//
// Why (review 2026-11-24, finding B4): until then the published package could not
// be built by a consumer at all — build.zig read the wasmtime SDK from this repo's
// gitignored vendor/, which is not in the package — and nothing noticed, because
// no check ever built it as a user. This gate is that check. It:
//   1. copies the `.paths` of this tree into a temp package folder;
//   2. writes a consumer whose build.zig is the README's (§ "Using it from your
//      project"): the `uwl` module, plus the exported `wasmtime.dll` and
//      `wasmtime-LICENSE` installed beside the executable;
//   3. `zig build`s it (Zig fetches the wasmtime SDK dependency and checks its hash);
//   4. runs it against tests/math_50.wasm and requires `add(3, 4) = 7`, exit 0.
// The temp folder is removed afterwards, pass or fail. win-x64 only (the matrix).
// ZIG_LOCAL_CACHE_DIR / ZIG_LOCAL_PKG_DIR, when set, are passed through.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { die, help, ROOT } from "./_lib.ts";

const USAGE = `
Build and run a fresh consumer of this package, exactly as a user gets it
(build.zig.zon's .paths). Exit 0 when it prints add(3, 4) = 7; 1 otherwise.

Usage: bun scripts/consumer-check.ts [-h]
`;
for (const a of process.argv.slice(2)) {
  if (a === "-h" || a === "--help") help(USAGE);
  else die(`unknown argument: ${a}`, 2);
}
if (process.platform !== "win32") die("the support matrix is win-x64 only (cmem/platforms.md)", 2);

/** The `.paths = .{ … }` strings of build.zig.zon. */
function packagePaths(): string[] {
  const zon = readFileSync(join(ROOT, "build.zig.zon"), "utf8");
  const block = zon.match(/\.paths\s*=\s*\.\{([\s\S]*?)\}/);
  if (!block) fail("build.zig.zon has no .paths block");
  const paths = [...block[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (paths.length === 0) fail("build.zig.zon .paths is empty");
  return paths;
}

/**
 * Run `cmd` with a time limit that ends its WHOLE process tree (review re-review N1):
 * a killed `zig build` leaves compiler children behind that keep the temp folder
 * locked, so on Windows the tree is ended with `taskkill /T /F` while the parent's
 * PID is still alive.
 */
async function run(cmd: string[], cwd: string, timeoutMs: number): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (process.platform === "win32") {
      Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(p.pid)], { stdout: "ignore", stderr: "ignore", timeout: 30_000 });
    } else {
      p.kill("SIGKILL");
    }
  }, timeoutMs);
  const [stdout, stderr, exitCode] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  const out = stdout + stderr;
  if (timedOut) return { code: 124, out: `${out}\n(${cmd[0]} timed out after ${timeoutMs} ms; its process tree was ended)` };
  return { code: exitCode ?? 1, out };
}

/** Remove the temp folder; never a stack trace — a folder that stays locked is named. */
function removeWork(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (e) {
    console.error(`warning: could not remove the temp folder ${dir}: ${e instanceof Error ? e.message : e}`);
  }
}

const BUILD_ZIG = `const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const exe = b.addExecutable(.{
        .name = "consumer",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });
    b.installArtifact(exe);
    // ── README § "Using it from your project", verbatim ──
    const uwl_dep = b.dependency("universal_wasm_loader", .{ .target = target, .optimize = optimize });
    exe.root_module.addImport("uwl", uwl_dep.module("uwl"));
    b.getInstallStep().dependOn(&b.addInstallBinFile(uwl_dep.namedLazyPath("wasmtime.dll"), "wasmtime.dll").step);
    b.getInstallStep().dependOn(&b.addInstallFile(uwl_dep.namedLazyPath("wasmtime-LICENSE"), "wasmtime-LICENSE").step);
}
`;

const MAIN_ZIG = `const std = @import("std");
const uwl = @import("uwl");

pub fn main() !void {
    var m = uwl.Module.import("math_50.wasm") catch |err| {
        std.debug.print("load failed: {s}\\n", .{uwl.lastError()});
        return err;
    };
    defer m.deinit();
    std.debug.print("add(3, 4) = {d}\\n", .{try m.call(i32, "add", .{ 3, 4 })});
}
`;

// A valid fingerprint for the package name "consumer" (Zig derives part of it from the name).
const ZON = `.{
    .name = .consumer,
    .version = "0.0.0",
    .fingerprint = 0x705b37277034d5d1,
    .minimum_zig_version = "0.17.1",
    .dependencies = .{
        .universal_wasm_loader = .{ .path = "../pkg" },
    },
    .paths = .{""},
}
`;

/** A refusal inside the work: throws, so the temp folder is always removed. */
function fail(msg: string): never {
  throw new Error(msg);
}

// The build's limit; CONSUMER_CHECK_BUILD_TIMEOUT_MS overrides it (used to rehearse the timeout path).
const BUILD_TIMEOUT_MS = Number(process.env.CONSUMER_CHECK_BUILD_TIMEOUT_MS ?? 15 * 60_000);

const work = mkdtempSync(join(tmpdir(), "uwl-consumer-check-"));
let ok = false;
try {
  const pkg = join(work, "pkg");
  mkdirSync(pkg);
  for (const p of packagePaths()) {
    const from = join(ROOT, p);
    if (!existsSync(from)) fail(`.paths lists '${p}', which does not exist in this tree`);
    cpSync(from, join(pkg, p), { recursive: true });
  }
  const consumer = join(work, "consumer");
  mkdirSync(join(consumer, "src"), { recursive: true });
  writeFileSync(join(consumer, "build.zig.zon"), ZON);
  writeFileSync(join(consumer, "build.zig"), BUILD_ZIG);
  writeFileSync(join(consumer, "src", "main.zig"), MAIN_ZIG);

  console.log(`+ zig build   (a consumer of ${packagePaths().length} package paths, in a temp folder)`);
  const built = await run(["zig", "build"], consumer, BUILD_TIMEOUT_MS);
  if (built.code !== 0) {
    console.error(built.out.trim());
    fail(`the consumer does not build (exit ${built.code}) — the package as a user gets it is broken`);
  }
  const bin = join(consumer, "zig-out", "bin");
  for (const f of [join(bin, "consumer.exe"), join(bin, "wasmtime.dll"), join(consumer, "zig-out", "wasmtime-LICENSE")]) {
    if (!existsSync(f)) fail(`the consumer's install lacks ${f.slice(consumer.length + 1)}`);
  }
  cpSync(join(ROOT, "tests", "math_50.wasm"), join(bin, "math_50.wasm"));
  cpSync(join(ROOT, "tests", "math_50.wit"), join(bin, "math_50.wit"));
  const ran = await run([join(bin, "consumer.exe")], bin, 60_000);
  if (ran.code !== 0 || !ran.out.includes("add(3, 4) = 7")) {
    console.error(ran.out.trim());
    fail(`the consumer ran with exit ${ran.code}; expected 'add(3, 4) = 7' and exit 0`);
  }
  console.log("consumer: built against the package paths, installed wasmtime.dll + wasmtime-LICENSE, ran: add(3, 4) = 7");
  ok = true;
} catch (e) {
  console.error(`error: ${e instanceof Error ? e.message : e}`);
} finally {
  removeWork(work);
}
process.exit(ok ? 0 : 1);
