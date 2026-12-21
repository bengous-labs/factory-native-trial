import json, os, subprocess, sys, time, tempfile, shutil, re
plug = os.path.abspath(sys.argv[1]); mock = os.path.abspath(sys.argv[2]); tmp = os.path.realpath(tempfile.mkdtemp())
hooks = json.load(open(os.path.join(plug, "hooks", "hooks.json"), encoding="utf8"))["hooks"]
cmd = hooks["PostToolUse"][0]["hooks"][0]["command"]
bash = r"C:\Program Files\Git\bin\bash.exe"
def repo(name, config):
    r = os.path.join(tmp, name); os.makedirs(os.path.join(r, "src")); open(os.path.join(r, "src", "clean.ts"), "w").write("ok\n")
    if config:
        os.makedirs(os.path.join(r, ".claude")); open(os.path.join(r, ".claude", "agent-hooks.jsonc"), "w").write('{ "lanes": { "lint": { "on": "**/*.ts", "takes": "files", "run": "bun lint.js {files}" } } }')
        open(os.path.join(r, "lint.js"), "w").write('const fs=require("fs");const b=process.argv.slice(2).filter(f=>fs.readFileSync(f,"utf8").includes("bad"));for(const f of b)console.log(f+":1:bad");process.exit(b.length?1:0)')
    for a in (["init", "-q"], ["config", "core.autocrlf", "false"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "i"]): subprocess.run(["git", *a], cwd=r, check=True)
    return r
plain, conf = repo("plain", False), repo("conf", True)
def timed(cwd, c):
    env = dict(os.environ, CLAUDE_PLUGIN_ROOT=plug, AGENT_HOOKS_STATE_DIR=os.path.join(tmp, "st")); t = []
    for _ in range(20):
        s = time.perf_counter(); p = subprocess.run([bash, "-c", c], cwd=cwd, env=env, input='{"session_id":"z","tool_name":"Bash","tool_response":{}}', text=True, capture_output=True); t.append((time.perf_counter() - s) * 1000); assert p.returncode == 0, p
    return f"median {sorted(t)[10]:.0f} ms"
print("bash alone       ", timed(plain, "true")); print("no config, guard ", timed(os.path.join(plain, "src"), cmd)); print("no config, no guard", timed(os.path.join(plain, "src"), cmd[cmd.index("exec"):])); print("config           ", timed(conf, cmd))
claude = shutil.which("claude")
def session(name, cwd, tools):
    log = os.path.join(tmp, name + ".jsonl"); m = subprocess.Popen(["bun", mock, log], stdout=subprocess.PIPE, text=True, env=dict(os.environ, TOOLS=json.dumps(tools))); port = m.stdout.readline().strip()
    env = dict(os.environ, CLAUDE_CONFIG_DIR=os.path.join(tmp, "cfg-" + name), ANTHROPIC_API_KEY="sk-dummy", ANTHROPIC_BASE_URL="http://127.0.0.1:" + port, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", AGENT_HOOKS_STATE_DIR=os.path.join(tmp, "state"), CLAUDE_CODE_BASH_EDIT_DIFF="1")
    for k in ("GITHUB_ACTIONS", "CI"): env.pop(k, None)
    p = subprocess.Popen([claude, "-p", "go", "--verbose", "--output-format", "stream-json", "--permission-mode", "bypassPermissions", "--plugin-dir", plug, "--debug-file", os.path.join(tmp, name + ".txt")], cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf8")
    return name, p, m, log
def end(s):
    name, p, m, log = s; out, _ = p.communicate(timeout=120); m.kill(); text = open(log, encoding="utf8").read()
    print(name, "exit", p.returncode, "blocked by", sorted(set(re.findall(r"(\w+\.ts):1:bad", "".join(re.findall(r"Stop validation failed.*?before stopping", text))))))
    for l in open(os.path.join(tmp, name + ".txt"), encoding="utf8", errors="replace"):
        if re.search(r"hook.*(error|fail|non-blocking)", l, re.I): print("   debug:", l.strip()[:220])
def W(f, c): return {"name": "Write", "input": {"file_path": os.path.join(conf, "src", f), "content": c + "\n"}}
def B(c): return {"name": "Bash", "input": {"command": c, "description": "x"}}
a = session("A", conf, [B("sleep 25"), W("a.ts", "ok")]); time.sleep(6)
b = session("B", conf, [W("tool.ts", "bad"), B("echo bad > src/shell.ts")]); end(b); end(a)
st = os.path.join(tmp, "state")
for f in sorted(os.listdir(st)):
    if f.endswith(".jsonl"): print(f[:8], open(os.path.join(st, f)).read().strip())

def variant(name, edit):
    d = os.path.join(tmp, "plug-" + name); shutil.copytree(plug, d); f = os.path.join(d, "hooks", "hooks.json"); h = json.load(open(f, encoding="utf8")); edit(h["hooks"], d); json.dump(h, open(f, "w", encoding="utf8")); return d
def direct(h, d): x = h["PostToolUse"][0]["hooks"][0]; x["command"] = x["command"][x["command"].index("exec "):]; x.pop("async", None)
def sync(h, d): h["PostToolUse"][0]["hooks"][0].pop("async", None)
kinds = {"none": variant("none", lambda h, d: h.pop("PostToolUse")), "async+guard": variant("async", lambda h, d: None), "guard": variant("guard", sync), "bun": variant("bun", direct)}
base = plug; N = 25
for round_ in range(3):
    for k, d in kinds.items():
        plug = d; s = time.perf_counter(); x = session(f"t{round_}{k[:2]}", plain, [B("true")] * N); x[1].communicate(timeout=120); x[2].kill(); t = time.perf_counter() - s
        print(f"no config, {N} Bash calls, hook={k:12} {t:.2f} s", flush=True)
