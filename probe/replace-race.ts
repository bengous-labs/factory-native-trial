// What a reader meets while other processes replace the file it reads, per way of replacing it.
//   bun probe/replace-race.ts [seconds] [async | sync | posix] [retry | once] [writers] [cpu burners]
import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HELD = new Set(["EBUSY", "EPERM", "EACCES"]);

function posixRename(): (from: string, to: string) => number {
  const { symbols: k } = dlopen("kernel32.dll", {
    CreateFileW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.i64 },
    SetFileInformationByHandle: { args: [FFIType.i64, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
    GetLastError: { args: [], returns: FFIType.u32 },
  });
  const wide = (s: string): Buffer => Buffer.from(`${s}\0`, "utf16le");
  return (from, to) => {
    // DELETE | SYNCHRONIZE, every share, OPEN_EXISTING
    const h = k.CreateFileW(ptr(wide(from)), 0x00110000, 7, null, 3, 0x80, null);
    if (Number(h) === -1) return k.GetLastError() || 1;
    const name = Buffer.from(to, "utf16le");
    const info = Buffer.alloc(20 + name.length + 2);
    info.writeUInt32LE(3, 0); // REPLACE_IF_EXISTS | POSIX_SEMANTICS
    info.writeUInt32LE(name.length, 16);
    name.copy(info, 20);
    const ok = k.SetFileInformationByHandle(h, 22, ptr(info), info.length);
    const code = ok ? 0 : k.GetLastError() || 1;
    k.CloseHandle(h);
    return code;
  };
}

const [role, dir = "", method = "", until = "0", retry = "retry"] = process.argv.slice(2);

if (role === "writer") {
  const target = join(dir, "state.txt");
  const data = `${process.pid}\n`.repeat(2000);
  const posix = method === "posix" ? posixRename() : undefined;
  const count: Record<string, number> = {};
  for (let i = 0; Date.now() < Number(until); i++) {
    const scratch = join(dir, `.${process.pid}.${i}.tmp`);
    writeFileSync(scratch, data);
    for (;;) {
      let outcome = "ok";
      try {
        if (method === "async") await rename(scratch, target);
        else if (method === "sync") renameSync(scratch, target);
        else {
          const code = posix?.(scratch, target) ?? 1;
          if (code !== 0) outcome = `win32 ${code}`;
        }
      } catch (cause) {
        outcome = String((cause as { code?: string }).code);
      }
      count[outcome] = (count[outcome] ?? 0) + 1;
      if (outcome === "ok") break;
      // The rename was refused: is the file it was to replace still there?
      if (!existsSync(target)) count["refused, target gone"] = (count["refused, target gone"] ?? 0) + 1;
      if (retry !== "retry") {
        rmSync(scratch, { force: true });
        break;
      }
      if (Date.now() > Number(until) + 2000) break;
      Bun.sleepSync(1);
    }
  }
  console.log(JSON.stringify(count));
  process.exit(0);
}

if (role === "burner") {
  while (Date.now() < Number(until));
  process.exit(0);
}

const seconds = Number(process.argv[2] ?? "8");
for (const how of [process.argv[3] ?? "async"]) {
  for (const writers of [Number(process.argv[5] ?? "8")]) {
    const at = mkdtempSync(join(tmpdir(), "replace-race-"));
    const target = join(at, "state.txt");
    writeFileSync(target, "previous\n");
    const end = Date.now() + seconds * 1000 + 1500;
    const kids = Array.from({ length: writers }, () =>
      Bun.spawn([process.execPath, import.meta.path, "writer", at, how, String(end), process.argv[4] ?? "retry"], { stdout: "pipe", stderr: "inherit" }));
    const burners = Array.from({ length: Number(process.argv[6] ?? "0") }, () =>
      Bun.spawn([process.execPath, import.meta.path, "burner", at, how, String(end)], { stdout: "ignore" }));
    const met: Record<string, number> = {};
    const gapsUs: number[] = [];
    let gapStart = 0;
    let reads = 0;
    while (Date.now() < end) {
      reads++;
      let got = "whole";
      try {
        readFileSync(target, "utf8");
      } catch (cause) {
        got = String((cause as { code?: string }).code);
      }
      met[got] = (met[got] ?? 0) + 1;
      if (got === "ENOENT") gapStart ||= Bun.nanoseconds();
      else if (gapStart !== 0) {
        if (!HELD.has(got)) {
          gapsUs.push(Math.round((Bun.nanoseconds() - gapStart) / 1000));
          gapStart = 0;
        }
      }
    }
    await Promise.all(burners.map((one) => one.exited));
    const wrote = await Promise.all(kids.map(async (kid) => JSON.parse(await new Response(kid.stdout).text()) as Record<string, number>));
    const total: Record<string, number> = {};
    for (const one of wrote) for (const [key, n] of Object.entries(one)) total[key] = (total[key] ?? 0) + n;
    gapsUs.sort((a, b) => a - b);
    console.log(`${how.padEnd(5)} writers=${writers} burners=${burners.length} reads=${reads} met=${JSON.stringify(met)} renames=${JSON.stringify(total)} absent: ${gapsUs.length} times, median ${gapsUs[gapsUs.length >> 1] ?? 0} us, longest ${gapsUs.at(-1) ?? 0} us, total ${gapsUs.reduce((a, b) => a + b, 0)} us; at the end ${existsSync(target) ? "present" : "GONE"}; bun ${Bun.version}`);
    rmSync(at, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
