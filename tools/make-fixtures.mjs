/**
 * M0 — build anonymised transcript fixtures.
 *
 * Design: STRICT WHITELIST. Only structural fields survive; every payload is
 * regenerated synthetically. The first attempt used a denylist of sensitive
 * keys and leaked source code through `toolUseResult`, which carries file
 * contents, grep output and diffs under keys nobody thinks to list. A denylist
 * is always incomplete — so nothing is kept unless it is named here.
 *
 * What must survive, because transcripts.mjs is tested against it:
 * entry types, tool_use/tool_result ids and their pairing, tool names,
 * timestamps, isSidechain, agentId, and the subagent .meta.json shape.
 *
 * Usage: node tools/make-fixtures.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const OUT = path.join(process.cwd(), 'tests', 'fixtures');
const FAKE_ROOT = 'C:\\work\\demo';

/** Structural keys kept verbatim. Anything absent is dropped or synthesised. */
const KEEP = new Set([
	'type', 'subtype', 'uuid', 'parentUuid', 'sessionId', 'session_id', 'agentId',
	'promptId', 'requestId', 'timestamp', 'isSidechain', 'isMeta', 'userType',
	'entrypoint', 'version', 'permissionMode', 'effort', 'durationMs',
	'messageCount', 'leafUuid', 'messageId', 'isSnapshotUpdate', 'promptSource',
	'toolDenialKind', 'sourceToolAssistantUUID', 'sourceToolUseID', 'mode',
	'stop_reason', 'stop_sequence', 'role', 'model', 'id', 'usage',
	'input_tokens', 'output_tokens', 'cache_read_input_tokens',
	'cache_creation_input_tokens',
]);

const filler = (n) => {
	const w = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do'.split(' ');
	let s = '';
	let i = 0;
	while (s.length < n) s += w[i++ % w.length] + ' ';
	return s.slice(0, Math.max(1, Math.min(n, 400)));
};

/** Plausible but entirely invented tool inputs, so label derivation stays testable. */
function fakeInput(name) {
	switch (name) {
		case 'Bash': return { command: 'npm test', description: 'Run the test suite' };
		case 'Read': case 'Write': case 'NotebookEdit':
			return { file_path: `${FAKE_ROOT}\\src\\index.ts` };
		case 'Edit': return { file_path: `${FAKE_ROOT}\\src\\index.ts`, old_string: 'a', new_string: 'b' };
		case 'Grep': case 'Glob': return { pattern: 'TODO' };
		case 'Agent': return { name: 'worker-1', description: 'do a unit of work', subagent_type: 'general-purpose' };
		case 'SendMessage': return { to: 'worker-1', message: filler(40) };
		case 'WebSearch': return { query: 'example query' };
		case 'WebFetch': return { url: 'https://example.com' };
		case 'Skill': return { skill: 'demo-skill' };
		case 'AskUserQuestion':
			return { questions: [{ question: 'Which option?', header: 'Choice', multiSelect: false,
				options: [{ label: 'A', description: filler(30) }, { label: 'B', description: filler(30) }] }] };
		default: return {};
	}
}

function rebuildBlock(b) {
	if (!b || typeof b !== 'object') return { type: 'text', text: filler(20) };
	if (b.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, input: fakeInput(b.name) };
	if (b.type === 'tool_result') {
		return { type: 'tool_result', tool_use_id: b.tool_use_id,
			content: filler(typeof b.content === 'string' ? Math.min(b.content.length, 150) : 60) };
	}
	if (b.type === 'thinking') return { type: 'thinking', thinking: filler(80) };
	return { type: b.type ?? 'text', text: filler(60) };
}

function rebuildEntry(e) {
	const o = {};
	for (const k of Object.keys(e)) if (KEEP.has(k)) o[k] = e[k];
	if ('cwd' in e) o.cwd = FAKE_ROOT;
	if ('gitBranch' in e) o.gitBranch = 'main';
	if ('aiTitle' in e) o.aiTitle = filler(38);
	if ('lastPrompt' in e) o.lastPrompt = filler(60);
	if ('content' in e && typeof e.content === 'string') o.content = filler(80);
	if ('origin' in e) o.origin = { kind: 'human' };
	if ('snapshot' in e) o.snapshot = { messageId: e.snapshot?.messageId, trackedFileBackups: {} };
	if ('attachment' in e) o.attachment = { type: e.attachment?.type ?? 'unknown' };

	if (e.message && typeof e.message === 'object') {
		const m = {};
		for (const k of Object.keys(e.message)) if (KEEP.has(k)) m[k] = e.message[k];
		const c = e.message.content;
		if (Array.isArray(c)) m.content = c.map(rebuildBlock);
		else if (typeof c === 'string') m.content = filler(Math.min(c.length, 200));
		o.message = m;
	}
	return o;
}

function anonymise(src, dest, maxLines = Infinity) {
	let lines = fs.readFileSync(src, 'utf8').split('\n').filter(Boolean);
	if (lines.length > maxLines) lines = lines.slice(-maxLines);
	const out = [];
	for (const l of lines) {
		try { out.push(JSON.stringify(rebuildEntry(JSON.parse(l)))); } catch { /* drop */ }
	}
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.writeFileSync(dest, out.join('\n') + '\n', 'utf8');
	return { lines: out.length, bytes: fs.statSync(dest).size };
}

/** PTY captures are screen text, not JSON: rebuilt from a whitelist too. */
function anonymiseCapture(file) {
	if (!fs.existsSync(file)) return null;
	if (!file.endsWith('.jsonl')) { fs.rmSync(file); return 'removed'; }
	const out = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
		try {
			const o = JSON.parse(l);
			// Keep only timing and volume; the screen text itself is discarded.
			return JSON.stringify({ tMs: o.tMs, gapMs: o.gapMs, bytes: o.bytes });
		} catch { return null; }
	}).filter(Boolean).join('\n') + '\n';
	fs.writeFileSync(file, out, 'utf8');
	return fs.statSync(file).size;
}

// Start from a clean slate: previous runs left differently-named files behind.
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const report = [];

function findRichest() {
	let best = null;
	for (const d of fs.readdirSync(PROJECTS)) {
		const dir = path.join(PROJECTS, d);
		if (!fs.statSync(dir).isDirectory()) continue;
		for (const e of fs.readdirSync(dir)) {
			const sub = path.join(dir, e, 'subagents');
			if (!fs.existsSync(sub)) continue;
			const n = fs.readdirSync(sub).filter((f) => f.endsWith('.jsonl')).length;
			const jsonl = path.join(dir, `${e}.jsonl`);
			if (fs.existsSync(jsonl) && (!best || n > best.n)) best = { jsonl, sub, n };
		}
	}
	return best;
}

const rich = findRichest();
if (rich) {
	const r = anonymise(rich.jsonl, path.join(OUT, 'session-with-subagents.jsonl'));
	report.push(`session-with-subagents.jsonl  ${r.lines} lines  ${r.bytes} b`);
	const subOut = path.join(OUT, 'session-with-subagents', 'subagents');
	fs.mkdirSync(subOut, { recursive: true });
	const jsonls = fs.readdirSync(rich.sub).filter((f) => f.endsWith('.jsonl')).sort();
	jsonls.forEach((f, i) => {
		const id = `task-${i + 1}`;
		anonymise(path.join(rich.sub, f), path.join(subOut, `agent-${id}.jsonl`), 80);
		const metaSrc = path.join(rich.sub, f.replace(/\.jsonl$/, '.meta.json'));
		const src = fs.existsSync(metaSrc) ? JSON.parse(fs.readFileSync(metaSrc, 'utf8')) : {};
		fs.writeFileSync(path.join(subOut, `agent-${id}.meta.json`), JSON.stringify({
			agentType: id, description: filler(30), name: id, spawnDepth: src.spawnDepth ?? 0,
			model: src.model ?? 'sonnet', taskKind: src.taskKind ?? 'in_process_teammate',
			teamName: 'session-demo', color: src.color ?? 'blue',
			planModeRequired: false, customAgentType: 'general-purpose',
			permissionMode: src.permissionMode ?? 'default',
		}, null, 1), 'utf8');
	});
	report.push(`  + ${jsonls.length} subagents (renamed task-N, capped 80 lines)`);
}

const plain = [];
for (const d of fs.readdirSync(PROJECTS)) {
	const dir = path.join(PROJECTS, d);
	if (!fs.statSync(dir).isDirectory()) continue;
	for (const e of fs.readdirSync(dir)) {
		if (!e.endsWith('.jsonl')) continue;
		if (fs.existsSync(path.join(dir, e.replace(/\.jsonl$/, ''), 'subagents'))) continue;
		plain.push({ p: path.join(dir, e), size: fs.statSync(path.join(dir, e)).size });
	}
}
plain.sort((a, b) => b.size - a.size);
if (plain[0]) {
	const r = anonymise(plain[0].p, path.join(OUT, 'session-no-subagents.jsonl'), 600);
	report.push(`session-no-subagents.jsonl    ${r.lines} lines  ${r.bytes} b`);
}

const base = path.join(OUT, 'session-no-subagents.jsonl');
if (fs.existsSync(base)) {
	const lines = fs.readFileSync(base, 'utf8').split('\n').filter(Boolean);
	let cut = -1;
	for (let i = lines.length - 1; i >= 0; i--) {
		const c = JSON.parse(lines[i]).message?.content;
		if (Array.isArray(c) && c.some((b) => b.type === 'tool_use')) { cut = i; break; }
	}
	if (cut >= 0) {
		fs.writeFileSync(path.join(OUT, 'session-interrupted.jsonl'),
			lines.slice(0, cut + 1).join('\n') + '\n', 'utf8');
		report.push(`session-interrupted.jsonl     ${cut + 1} lines (cut mid tool_use)`);
	}
}

console.log(report.join('\n'));
