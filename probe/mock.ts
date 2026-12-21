// Fake Messages API: logs every request body, answers "ok".
import { appendFileSync } from "node:fs";
const log = process.argv[2]!;
let calls = 0; let subs = 0; const one = process.env.TOOL ? JSON.parse(process.env.TOOL) : null;
const seq = process.env.TOOLS ? JSON.parse(process.env.TOOLS) : null;
const s = Bun.serve({ port: Number(process.env.PORT ?? 0), hostname: "127.0.0.1", idleTimeout: 60, async fetch(req) {
  const u = new URL(req.url);
  const body = req.method === "POST" ? await req.text() : "";
  appendFileSync(log, JSON.stringify({ path: u.pathname, body }) + "\n");
  if (u.pathname.endsWith("/count_tokens")) return Response.json({ input_tokens: 10 });
  if (!u.pathname.endsWith("/messages")) return Response.json({}, { status: 404 });
  const j = JSON.parse(body);
  const msg = { id: "msg_1", type: "message", role: "assistant", model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (!j.stream) return Response.json({ ...msg, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" });
  calls += 1;
  const ev = (t: string, d: object) => `event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`;
  const isSub = JSON.stringify(j.messages).includes("SUBTASK") && !JSON.stringify(j.messages[0]).match(/"go"/);
  if (process.env.SUBTOOL && isSub) { subs += 1; }
  const tool = process.env.SUBTOOL ? (isSub ? (subs === 1 ? JSON.parse(process.env.SUBTOOL) : null) : calls === 1 ? seq[0] : null) : seq ? seq[calls - 1] : calls === 1 ? one : null;
  if (tool) return new Response(ev("message_start", { message: msg }) + ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: `toolu_${calls}`, name: tool.name, input: {} } }) + ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } }) + ev("content_block_stop", { index: 0 }) + ev("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 1 } }) + ev("message_stop", {}), { headers: { "content-type": "text/event-stream" } });
  return new Response(ev("message_start", { message: msg }) + ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) + ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "ok" } }) + ev("content_block_stop", { index: 0 }) + ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }) + ev("message_stop", {}), { headers: { "content-type": "text/event-stream" } });
}});
console.log(s.port);
