/**
 * The one link to the daemon: SSE down, POST up.
 *
 * The channel is Server-Sent Events rather than WebSocket (see `http.mjs`):
 * nothing to frame by hand, the browser reconnects on its own, and no extra
 * dependency. The cost is one HTTP round trip per outgoing message, which is
 * imperceptible over loopback.
 */
import { Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';
import type {
  AlertEvent,
  BacklogEvent,
  OutboundMessage,
  PtyEvent,
  Reply,
  World,
} from './protocol';

export type LinkState = 'offline' | 'online' | 'retrying' | 'unauthenticated';

const EMPTY_WORLD: World = {
  now: 0,
  societies: [],
  counts: {
    total: 0,
    working: 0,
    blocked: 0,
    idle: 0,
    done: 0,
    thinking: 0,
    preparing: 0,
    orphan: 0,
  },
};

@Injectable({ providedIn: 'root' })
export class VillageService {
  readonly world = signal<World>(EMPTY_WORLD);
  readonly link = signal<LinkState>('offline');

  /** Transient streams: they are events, not state, so they are not signals. */
  readonly pty$ = new Subject<PtyEvent>();
  readonly alert$ = new Subject<AlertEvent>();
  readonly backlog$ = new Subject<BacklogEvent>();

  private readonly token: string;
  private source: EventSource | null = null;

  constructor() {
    /*
     * The page is served without a token — it must be, since the browser
     * navigates to it before it can prove anything. Only the API is guarded.
     * That asymmetry used to produce a fully rendered interface that silently
     * did nothing: empty village, no error, 401 on the first click.
     *
     * So the token is kept for the tab, stripped from the address bar once
     * stored (it has no business in history or in a screenshot), and its
     * absence is reported loudly rather than left to look like an empty
     * village.
     */
    const fromUrl = new URLSearchParams(location.search).get('token');
    if (fromUrl) {
      sessionStorage.setItem('av-token', fromUrl);
      history.replaceState(null, '', location.pathname);
    }
    this.token = fromUrl ?? sessionStorage.getItem('av-token') ?? '';
  }

  /** Open the stream, but only once we know the token is good. */
  async start(): Promise<void> {
    if (await this.credentialsRejected()) {
      this.link.set('unauthenticated');
      return;
    }
    this.connect();
  }

  /**
   * EventSource never exposes the HTTP status: a 401 surfaces as a generic
   * `error` and it retries forever, which is indistinguishable from a daemon
   * that is simply down. One plain fetch first tells us which it is.
   */
  private async credentialsRejected(): Promise<boolean> {
    try {
      const r = await fetch(`/api/world?token=${encodeURIComponent(this.token)}`);
      return r.status === 401 || r.status === 403;
    } catch {
      // Unreachable is a different problem; let the stream report it.
      return false;
    }
  }

  private connect(): void {
    const es = new EventSource(`/api/stream?token=${encodeURIComponent(this.token)}`);
    this.source = es;

    es.addEventListener('open', () => this.link.set('online'));

    es.addEventListener('world', (e) => {
      const w = parse<World>(e);
      if (w) this.world.set(w);
    });

    es.addEventListener('pty', (e) => {
      const p = parse<PtyEvent>(e);
      if (p) this.pty$.next(p);
    });

    es.addEventListener('alert', (e) => {
      const a = parse<AlertEvent>(e);
      if (a) this.alert$.next(a);
    });

    es.addEventListener('backlog', (e) => {
      const b = parse<BacklogEvent>(e);
      if (b?.length) this.backlog$.next(b);
    });

    // EventSource reconnects on its own; there is nothing to do but say so.
    es.addEventListener('error', () => this.link.set('retrying'));
  }

  /** Every action goes through here, so the token is attached in one place. */
  async send<T extends Reply = Reply>(message: OutboundMessage): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`/api/send?token=${encodeURIComponent(this.token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(message),
      });
    } catch {
      return { ok: false, error: 'daemon injoignable' } as T;
    }

    if (res.status === 401 || res.status === 403) {
      // "HTTP 401" tells the user nothing they can act on.
      this.link.set('unauthenticated');
      return {
        ok: false,
        error: 'jeton invalide — rouvre la page via « node server.mjs url »',
      } as T;
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` } as T;

    try {
      return (await res.json()) as T;
    } catch {
      return { ok: false, error: 'réponse illisible' } as T;
    }
  }

  stop(): void {
    this.source?.close();
    this.source = null;
  }
}

/** A malformed frame must never stop the loop. */
function parse<T>(e: Event): T | null {
  try {
    return JSON.parse((e as MessageEvent<string>).data) as T;
  } catch {
    return null;
  }
}
