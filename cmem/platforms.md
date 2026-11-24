# platforms.md — the support matrix and the platform notes

The workspace's six platform IDs (workspace `review-process.md` § 12, letter H37; the shared
rules: workspace `platforms.md`). Machine names stay in `cmem/local/`; per-release result lines go
in that release's entry in [release.md](release.md).

## Support matrix (2026-11-24)

| Platform | Status | Target name | Tested on |
| --- | --- | --- | --- |
| win-x64 | tested | `x86_64-windows-gnu` (Zig), wasmtime `x86_64-mingw` C API | dev machine |
| win-arm64 | none | `aarch64-windows-gnu` | — `build.zig` names one wasmtime SDK, x86_64-mingw |
| mac-x64 | none | `x86_64-macos` | — same: no macOS SDK in `build.zig`, no `.dylib` staging |
| mac-arm64 | none | `aarch64-macos` | — same |
| linux-x64 | none | `x86_64-linux-gnu` | — same: no Linux SDK or `.so` staging in `build.zig` |
| linux-arm64 | none | `aarch64-linux-gnu` | — same |

This is a source package (the tag's tarball, `zig fetch`): no platform-specific build is published,
so the best status here is `tested`. Every `none` has one reason: `build.zig` hard-codes the
`x86_64-mingw` wasmtime C API SDK (`wasmtime_dir`), its MinGW system libraries and the
`wasmtime.dll` staging. Supporting another platform is a `build.zig` change (choose the SDK and the
libraries per target) plus a test machine.

## Notes per platform

### win-x64

- **The import library, not the static archive.** `build.zig` links `libwasmtime.dll.a` +
  `wasmtime.dll`: the static `.a` pulls in the Rust std unwinder (`_Unwind_*`), which Zig's `lld`
  does not provide → link failure. `[win-x64]` in `build.zig`.
- **`wasmtime.dll` must be findable at run time.** `zig build run` stages it at the repo root; the
  `test` and `surface` steps prepend the SDK's `lib/` to PATH (`prependPath`). `[win-x64]`.
- **The MinGW system libraries** wasmtime needs: `ws2_32 bcrypt userenv ntdll ole32 Shlwapi
  advapi32 kernel32 uuid` (`win_syslibs`). `[win-x64]`.
- **exFAT** (a filesystem quirk of the dev machine, not of Windows): a warm-cache build can fail
  with a bare `error: Unexpected`; set `ZIG_LOCAL_CACHE_DIR` to an NTFS convention path
  ([overview.md](overview.md) § Build / run flow).
