/**
 * Localhost is not a security boundary.
 *
 * "It only listens on 127.0.0.1" reads as safe and is not: any web page open
 * in the browser can issue requests to 127.0.0.1, and this daemon runs
 * arbitrary commands against private repositories. DNS rebinding turns a
 * visited page into a client of this server.
 *
 * Three cumulative defences (RFC §7). None is sufficient alone.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 1. Host allowlist — this is what defeats DNS rebinding.
 *
 * A rebinding attack resolves an attacker-controlled name to 127.0.0.1, so the
 * connection is genuinely local; what betrays it is the Host header, which
 * still carries the attacker's domain.
 */
export function isAllowedHost(host, port) {
	if (typeof host !== 'string' || !host) return false;
	const allowed = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
	return allowed.includes(host.trim().toLowerCase());
}

/**
 * 2. Origin allowlist — validated when present, never required.
 *
 * Browsers omit Origin on same-origin GET requests. Requiring it made every
 * call from the real page a 403 while every curl test passed, because the
 * tests sent an Origin header no browser actually sends. Code and tests agreed
 * with each other and both were wrong about the client.
 *
 * Validating only when present is still sound: a hostile page doing fetch or
 * XHR is cross-origin, so the browser *does* attach Origin and the request is
 * refused. What slips through without one — a form POST, an <img> GET — cannot
 * read the response and cannot guess the token. The token is the guard here;
 * Origin is the extra lock, and Host is what stops rebinding.
 */
export function isAllowedOrigin(origin, port, { required = false } = {}) {
	if (origin === undefined || origin === null || origin === '') return !required;
	if (typeof origin !== 'string') return false;
	const allowed = [
		`http://127.0.0.1:${port}`,
		`http://localhost:${port}`,
		`http://[::1]:${port}`,
	];
	return allowed.includes(origin.trim().toLowerCase());
}

/** 3. Session token — proves the caller was told the URL by the daemon. */
export function loadOrCreateToken(dir) {
	const file = path.join(dir, 'token');
	try {
		const existing = fs.readFileSync(file, 'utf8').trim();
		if (existing.length >= 32) return existing;
	} catch {
		/* first run */
	}
	const token = crypto.randomBytes(32).toString('hex');
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(file, token, { encoding: 'utf8', mode: 0o600 });
	try {
		fs.chmodSync(file, 0o600);
	} catch {
		/* best effort on Windows */
	}
	return token;
}

/** Constant-time compare, so a token cannot be discovered byte by byte. */
export function tokenMatches(a, b) {
	if (typeof a !== 'string' || typeof b !== 'string') return false;
	const ba = Buffer.from(a);
	const bb = Buffer.from(b);
	if (ba.length !== bb.length) return false;
	return crypto.timingSafeEqual(ba, bb);
}

/**
 * Single entry point for request admission.
 * Returns null when allowed, or {status, message} when refused.
 */
export function admit(req, { port, token, requireToken = true, requireOrigin = false }) {
	if (!isAllowedHost(req.headers.host, port)) {
		return { status: 403, message: 'bad host' };
	}
	if (!isAllowedOrigin(req.headers.origin, port, { required: requireOrigin })) {
		return { status: 403, message: 'bad origin' };
	}
	if (requireToken) {
		const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
		const supplied = url.searchParams.get('token') ?? req.headers['x-av-token'];
		if (!tokenMatches(String(supplied ?? ''), token)) {
			return { status: 401, message: 'bad token' };
		}
	}
	return null;
}

/**
 * Path containment — used wherever a caller-supplied path reaches the disk.
 * Resolves first, then checks: string prefixes are not enough against `..`.
 */
export function isInside(child, parent) {
	const c = path.resolve(child);
	const p = path.resolve(parent);
	if (c === p) return true;
	return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}
