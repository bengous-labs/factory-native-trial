// Plays a plugin in real `claude -p` sessions against a scripted Messages API, on any platform.
// usage: bun live.ts <plugins clone>
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

type Tool = { name: string; input: Record<string, unknown> };
const plugins = resolve(process.argv[2] ?? ".");
const only = process.argv[3];
const claude = Bun.which("claude") ?? "claude";
const V = "SECRETVALUE-abcdef123456";

function api(tools: Tool[]) {
  const seen: any[] = [];
  let n = 0;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 120, async fetch(req) {
    const u = new URL(req.url);
    const body = req.method === "POST" ? await req.text() : "";
    if (u.pathname.endsWith("/count_tokens")) return Response.json({ input_tokens: 10 });
    if (!u.pathname.endsWith("/messages")) return Response.json({}, { status: 404 });
    const j = JSON.parse(body);
    const msg = { id: `msg_${n}`, type: "message", role: "assistant", model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!j.stream) return Response.json({ ...msg, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" });
    seen.push(j);
    const tool = tools[n++];
    const ev = (t: string, d: object) => `event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`;
    const block = tool
      ? ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: `toolu_${n}`, name: tool.name, input: {} } }) + ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } })
      : ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) + ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "ok" } });
    return new Response(ev("message_start", { message: msg }) + block + ev("content_block_stop", { index: 0 }) + ev("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }) + ev("message_stop", {}), { headers: { "content-type": "text/event-stream" } });
  } });
  return { server, seen };
}

async function session(label: string, mod: string, cwd: string, prompt: string, tools: Tool[], show: RegExp) {
  if (only !== undefined && !label.startsWith(only)) return;
  const { server, seen } = api(tools);
  const home = mkdtempSync(join(tmpdir(), "cfg-"));
  const debug = join(home, "debug.txt");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDE|ANTHROPIC|CCR)/.test(k)) env[k] = v;
  Object.assign(env, { IS_SANDBOX: "1", CLAUDE_CONFIG_DIR: home, ANTHROPIC_API_KEY: "sk-dummy", ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" });
  const p = Bun.spawn([claude, "-p", prompt, "--verbose", "--output-format", "stream-json", "--permission-mode", "bypassPermissions", "--debug-file", debug, "--plugin-dir", mod], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), 90_000);
  const [out, err, code] = [await new Response(p.stdout).text(), await new Response(p.stderr).text(), await p.exited];
  clearTimeout(timer);
  await server.stop(true);
  console.log(`\n### ${label} (exit ${code})`);
  if (err.trim()) console.log("stderr:", err.trim().slice(0, 400));
  const last = seen.at(-1);
  for (const m of last?.messages ?? []) for (const c of Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }]) {
    if (c.type === "tool_result") console.log("tool_result:", JSON.stringify(c.content).slice(0, 700));
    else if (c.type === "text" && show.test(c.text)) console.log("model reads:", c.text.split("\n").filter((l: string) => /^(atlas|Open|The system browser|It stays)/.test(l)).join(" / "));
  }
  for (const line of out.split("\n").filter(Boolean)) { const j = JSON.parse(line); if (j.type === "result") console.log("result:", String(j.result).slice(0, 400)); }
  if (existsSync(debug)) for (const l of readFileSync(debug, "utf8").split("\n")) if (/toast|atlas:|todos:|secret-pane:|hook.*(fail|error)/i.test(l) && !/loaded|Loading|register|Checking plugin|no pluginConfigs/.test(l)) console.log("debug:", l.slice(0, 260));
}

const git = (cwd: string, ...a: string[]) => { const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd }); if (r.exitCode !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`); return r.stdout.toString(); };
function repo(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "repo-")));
  git(dir, "init", "-q");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "// TODO: first one\nexport const a = 1;\n");
  writeFileSync(join(dir, "TODO.md"), "- list item\n");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "one");
  return dir;
}
const bash = (command: string): Tool => ({ name: "Bash", input: { command, description: "x" } });

// atlas
{
  const dir = repo(); const map = join(dir, "docs", "map");
  cpSync(join(plugins, "atlas/fixtures/sample"), map, { recursive: true });
  const outside = mkdtempSync(join(tmpdir(), "outside-")); cpSync(join(plugins, "atlas/fixtures/sample"), outside, { recursive: true });
  const check = (folder: string): Tool => ({ name: "mcp__atlas__atlas_check", input: { folder } });
  await session("atlas tools: relative, native absolute, forward slashes, outside", join(plugins, "atlas"), dir, "go", [check("docs/map"), check(map), check(map.replaceAll("\\", "/")), check(outside), { name: "mcp__atlas__atlas_open_points", input: { folder: "docs/map" } }], /$^/);
  await session("atlas board relative", join(plugins, "atlas"), dir, "/atlas:board docs/map", [], /atlas/);
  await session("atlas board absolute", join(plugins, "atlas"), dir, `/atlas:board ${map.replaceAll("\\", "/")}`, [], /atlas/);
  await session("atlas board no argument", join(plugins, "atlas"), dir, "/atlas:board", [], /atlas/);
  await session("atlas board then tool", join(plugins, "atlas"), dir, "/atlas:board docs/map", [check("docs/map")], /atlas/);
}
// todos
{
  const dir = repo(); const file = join(dir, "src", "a.ts");
  await session("todos command", join(plugins, "todos"), dir, "/todos", [], /TODO/);
  await session("todos edit and finding", join(plugins, "todos"), dir, "go", [{ name: "Read", input: { file_path: file } }, { name: "Edit", input: { file_path: file, old_string: "export const a = 1;", new_string: "// TODO: second one\nexport const a = 1;" } }, bash("todos-finding src/a.ts:1 'a finding'")], /TODO/);
  await session("todos command after", join(plugins, "todos"), dir, "/todos", [], /TODO/);
}
// secret-pane, a fake value already in its vault
{
  const mod = join(mkdtempSync(join(tmpdir(), "sp-")), "secret-pane"); cpSync(join(plugins, "secret-pane"), mod, { recursive: true });
  const f = join(mod, "hooks/register.ts"); const s = readFileSync(f, "utf8").replaceAll("\r\n", "\n"); const a = '  on("session.start", async ($, e, next) => {\n    forget();\n';
  if (!s.includes(a)) throw new Error("seed"); writeFileSync(f, s.replace(a, `${a}    vault.tagOf("PAT", "${V}", 1);\n`));
  const dir = repo(); const msg = join(dir, "..", `msg-${Date.now()}.txt`); writeFileSync(msg, `uses ${V}\n`);
  const fwd = msg.replaceAll("\\", "/"); 
  
  const c = "git -c user.name=t -c user.email=t@example.com commit --allow-empty";
  await session("secret hide in output", mod, dir, "go", [bash("echo [secret-pane:PAT:de5871bd]"), bash(`cat '${fwd}'`)], /$^/);
  await session("secret message file, native", mod, dir, "go", [bash(`${c} -F '${fwd}'`)], /$^/);
  writeFileSync(join(dir, ".env"), `T=${V}\n`);
  await session("secret untracked .env", mod, dir, "go", [bash(`git add -A && ${c} -m t`)], /$^/);
  console.log("log:", git(dir, "log", "--format=%B").replaceAll(V, "<<RAW VALUE>>").replaceAll("\n", " | "));
}
