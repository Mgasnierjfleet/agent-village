/**
 * HTTP + Server-Sent Events, bound to 127.0.0.1 only.
 *
 * Deviation from RFC §3.9, which specified WebSocket: the real-time channel is
 * SSE for server→client plus POST for client→server. Reasons, in order of
 * weight — no frame-encoding code to write and get wrong, automatic
 * reconnection handled by the browser, and no new dependency. The cost is one
 * HTTP round trip per client message, which is irrelevant over loopback.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { admit } from './security.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '..', '..', 'public');

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.woff2': 'font/woff2',
	'.map': 'application/json',
};

export function createServer({ port, token, onMessage, getWorld, getBacklog }) {
	/** @type {Set<import('node:http').ServerResponse>} */
	const clients = new Set();

	const server = http.createServer((req, res) => {
		const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
		const p = url.pathname;

		// Static assets: a navigation, so Origin is legitimately absent and no
		// token is carried. The Host check still applies.
		if (req.method === 'GET' && !p.startsWith('/api/')) {
			const refusal = admit(req, { port, token, requireToken: false, requireOrigin: false });
			if (refusal) return send(res, refusal.status, refusal.message);
			return serveStatic(p, res);
		}

		const refusal = admit(req, { port, token });
		if (refusal) return send(res, refusal.status, refusal.message);

		if (req.method === 'GET' && p === '/api/stream')
			return openStream(req, res, clients, getWorld, getBacklog);
		if (req.method === 'GET' && p === '/api/world') {
			return sendJson(res, 200, getWorld());
		}
		if (req.method === 'POST' && p === '/api/send') {
			return readJson(req, (err, body) => {
				if (err) return send(res, 400, 'bad json');
				Promise.resolve(onMessage(body))
					.then((r) => sendJson(res, 200, r ?? { ok: true }))
					.catch((e) => sendJson(res, 500, { error: String(e?.message ?? e) }));
			});
		}
		return send(res, 404, 'not found');
	});

	return {
		server,
		clients,
		listen: () =>
			new Promise((resolve) => {
				// 127.0.0.1 explicitly. Never 0.0.0.0: transcripts and repository
				// contents must not become reachable from the network.
				server.listen(port, '127.0.0.1', resolve);
			}),
		close: () => {
			for (const c of clients) {
				try {
					c.end();
				} catch {
					/* ignore */
				}
			}
			clients.clear();
			return new Promise((resolve) => server.close(resolve));
		},
		/** Push an event to every attached page. */
		broadcast(event, data) {
			const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
			for (const c of clients) {
				try {
					c.write(payload);
				} catch {
					clients.delete(c);
				}
			}
		},
	};
}

function openStream(req, res, clients, getWorld, getBacklog) {
	res.writeHead(200, {
		'Content-Type': 'text/event-stream; charset=utf-8',
		'Cache-Control': 'no-cache, no-transform',
		Connection: 'keep-alive',
		'X-Accel-Buffering': 'no',
	});
	res.write(': connected\n\n');
	res.write(`event: world\ndata: ${JSON.stringify(getWorld())}\n\n`);
	clients.add(res);

	// Some proxies and the browser itself drop an idle stream; a comment every
	// 20s keeps it alive without polluting the event log.
	const ka = setInterval(() => {
		try {
			res.write(': ka\n\n');
		} catch {
			/* handled by close */
		}
	}, 20_000);

	req.on('close', () => {
		clearInterval(ka);
		clients.delete(res);
	});
}

function serveStatic(pathname, res) {
	const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
	const file = path.resolve(PUBLIC, rel);
	// Containment: a resolved path outside PUBLIC is a traversal attempt.
	if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'forbidden');
	fs.readFile(file, (err, buf) => {
		if (err) return send(res, 404, 'not found');
		res.writeHead(200, {
			'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
			'Cache-Control': 'no-store',
		});
		res.end(buf);
	});
}

function readJson(req, cb) {
	let body = '';
	let tooBig = false;
	req.on('data', (d) => {
		body += d;
		if (body.length > 1_000_000) {
			tooBig = true;
			req.destroy();
		}
	});
	req.on('end', () => {
		if (tooBig) return cb(new Error('too large'));
		try {
			cb(null, body ? JSON.parse(body) : {});
		} catch (e) {
			cb(e);
		}
	});
	req.on('error', (e) => cb(e));
}

function send(res, status, message) {
	res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
	res.end(message);
}

function sendJson(res, status, data) {
	const body = JSON.stringify(data);
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(body),
	});
	res.end(body);
}
