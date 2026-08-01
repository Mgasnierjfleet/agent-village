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

export type LinkState = 'offline' | 'online' | 'retrying' | 'refused';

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

  private source: EventSource | null = null;

  /**
   * Open the stream, but only once we know the daemon will talk to us.
   *
   * There is no token any more — the daemon admits on Host and Origin alone.
   * What can still be refused is reaching the page by some other name than
   * 127.0.0.1 or localhost, which trips the Host allowlist.
   */
  async start(): Promise<void> {
    if (await this.refused()) {
      this.link.set('refused');
      return;
    }
    this.connect();
  }

  /**
   * EventSource never exposes the HTTP status: a 403 surfaces as a generic
   * `error` and it retries forever, which is indistinguishable from a daemon
   * that is simply down. One plain fetch first tells us which it is.
   */
  private async refused(): Promise<boolean> {
    try {
      const r = await fetch('/api/world');
      return r.status === 401 || r.status === 403;
    } catch {
      // Unreachable is a different problem; let the stream report it.
      return false;
    }
  }

  private connect(): void {
    const es = new EventSource('/api/stream');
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

  /** Every action goes through here, so the transport lives in one place. */
  async send<T extends Reply = Reply>(message: OutboundMessage): Promise<T> {
    let res: Response;
    try {
      res = await fetch('/api/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(message),
      });
    } catch {
      return { ok: false, error: 'daemon injoignable' } as T;
    }

    if (res.status === 401 || res.status === 403) {
      // "HTTP 403" tells the user nothing they can act on.
      this.link.set('refused');
      return {
        ok: false,
        error: 'requête refusée — ouvre la page sur http://127.0.0.1:7787/',
      } as T;
    }
    /*
     * A 404 here means the request never reached the daemon at all. It is what
     * `ng serve` answers when the dev proxy is missing, and it reads exactly
     * like an auth failure while having nothing to do with one — so it says so.
     */
    if (res.status === 404) {
      return {
        ok: false,
        error:
          "l’API est introuvable — si tu es sur ng serve (port 4200), c’est le proxy qui manque ; sinon utilise le daemon sur 7787",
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
