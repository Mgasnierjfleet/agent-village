/**
 * Localhost is not a security boundary.
 *
 * "It only listens on 127.0.0.1" reads as safe and is not: any web page open
 * in the browser can issue requests to 127.0.0.1, and this daemon runs
 * arbitrary commands against private repositories. DNS rebinding turns a
 * visited page into a client of this server.
 *
 * TWO cumulative defences, since the session token was removed on the owner's
 * instruction (RFC §7 amendment). Neither is sufficient alone, and what the
 * token used to cover is now covered by requiring Origin on anything that
 * changes state — see `admit` below for exactly what was traded away.
 */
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
 * 2. Origin allowlist — always validated when present; required on writes.
 *
 * Browsers omit Origin on same-origin GET. Requiring it everywhere once made
 * every call from the real page a 403 while every curl test passed, because
 * the tests sent an Origin header no browser actually sends: code and tests
 * agreed with each other and both were wrong about the client.
 *
 * But Origin *is* sent on same-origin POST — the Fetch spec includes it for
 * every method other than GET and HEAD. So requiring it on writes costs the
 * real page nothing, and it closes the one hole the token used to cover: a
 * hostile page can forge a simple form POST without Origin, cannot read the
 * reply, but could still have triggered a hire or a removal for its side
 * effect alone.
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

/**
 * Single entry point for request admission.
 * Returns null when allowed, or {status, message} when refused.
 *
 * WHAT THE TOKEN USED TO COVER, AND WHAT NOW DOES NOT.
 *
 * Removed on the owner's instruction, after it was (wrongly) blamed for a 404
 * that came from an unproxied dev server. Recorded here because a security
 * control that disappears without a note reappears as a surprise.
 *
 * Still covered — every browser-borne vector:
 *   · DNS rebinding            → Host allowlist
 *   · cross-origin fetch / XHR → Origin is attached by the browser, refused
 *   · forged form POST         → Origin now required on writes
 *
 * No longer covered: any OTHER PROCESS on this machine. A malicious npm
 * postinstall, or anything that can set its own headers, can now drive this
 * daemon in full — hire agents, read transcripts, delete workspaces. The token
 * was the only thing that ever stood in the way of that, because headers are
 * trivially forged outside a browser. That is the trade.
 */
export function admit(req, { port, requireOrigin = undefined }) {
	if (!isAllowedHost(req.headers.host, port)) {
		return { status: 403, message: 'bad host' };
	}
	// Writes must prove their origin; reads may not have one to give.
	const required = requireOrigin ?? !['GET', 'HEAD'].includes(String(req.method).toUpperCase());
	if (!isAllowedOrigin(req.headers.origin, port, { required })) {
		return { status: 403, message: 'bad origin' };
	}
	return null;
}

/**
 * Canonical form for comparing two paths.
 *
 * Windows filesystems are case-insensitive, and the case that reaches us is
 * not ours to choose: `cwd` comes from whatever shell started the session, so
 * the same directory arrives as both `C:\Users\…` and `c:\Users\…`. Compared
 * as strings those are two different places, which is how one branch showed up
 * as two separate worktrees on screen — five agents under one, two under the
 * other.
 *
 * Lowercasing is applied only to paths that look like Windows drive paths, so
 * a POSIX filesystem — where `/A` and `/a` really are different — keeps its
 * case.
 */
export function canonicalPath(p) {
	const resolved = path.resolve(String(p ?? ''));
	return /^[a-z]:/i.test(resolved) ? resolved.toLowerCase() : resolved;
}

/**
 * Path containment — used wherever a caller-supplied path reaches the disk.
 * Resolves first, then checks: string prefixes are not enough against `..`.
 */
export function isInside(child, parent) {
	const c = canonicalPath(child);
	const p = canonicalPath(parent);
	if (c === p) return true;
	return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}
