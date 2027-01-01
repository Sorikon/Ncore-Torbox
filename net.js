// Közös hálózati réteg: időkeret a teljes kérésre, megszakítás, azonos műveletek összevonása, korlátos gyorsítótár.
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as wait } from 'node:timers/promises';

// Az idő egy helyről jön, így a tesztek kiszámítható órát adhatnak.
export const clock = { now: () => Date.now(), sleep: (ms, signal) => wait(ms, undefined, { signal }) };

const store = new AsyncLocalStorage();
const timeoutError = () => Object.assign(new Error('Lejárt az időkeret.'), { name: 'TimeoutError' });
const goneError = () => Object.assign(new Error('A kliens megszakította a kérést.'), { code: 'CLIENT_GONE' });

// A fn és minden általa indított hívás együtt legfeljebb ms ideig futhat. A signal a kliens megszakítása.
export function withBudget(ms, fn, signal) {
  const outer = store.getStore();
  return store.run({ end: Math.min(clock.now() + ms, outer?.end ?? Infinity), signal: signal ?? outer?.signal }, fn);
}
export const remaining = () => (store.getStore()?.end ?? Infinity) - clock.now();

const anySignal = AbortSignal.any ? list => AbortSignal.any(list) : list => { // Node 20.0–20.2
  const c = new AbortController();
  for (const s of list) { if (s.aborted) c.abort(s.reason); else s.addEventListener('abort', () => c.abort(s.reason), { once: true }); }
  return c.signal;
};

function translate(err) {
  if (store.getStore()?.signal?.aborted) return goneError();
  return err instanceof TypeError ? Object.assign(new Error('Hálózati hiba.'), { code: 'NETWORK' }) : err;
}

export async function sleep(ms) {
  const signal = store.getStore()?.signal;
  if (signal?.aborted) throw goneError();
  try { await clock.sleep(ms, signal); } catch (err) { throw translate(err); }
  if (signal?.aborted) throw goneError();
}

export async function timedFetch(url, opts = {}, maxMs = 12000) {
  const signal = store.getStore()?.signal;
  if (signal?.aborted) throw goneError();
  const ms = Math.floor(Math.min(maxMs, remaining()));
  if (ms < 100) throw timeoutError();
  const timeout = AbortSignal.timeout(ms);
  try { return await fetch(url, { ...opts, signal: signal ? anySignal([timeout, signal]) : timeout }); }
  catch (err) { throw translate(err); }
}

// A törzs olvasása közben is megszakadhat a kapcsolat. Az időkorlát a törzsre is érvényes.
export async function readBody(res, kind) {
  try { return await res[kind](); }
  catch (err) { throw translate(err); }
}

// Retry-After: másodperc vagy HTTP-dátum. Nem értelmezhető értéknél undefined.
export function retryAfter(headers) {
  const v = (headers.get('retry-after') || '').trim();
  if (!v) return undefined;
  const n = /^\d+$/.test(v) ? Number(v) : Math.ceil((Date.parse(v) - clock.now()) / 1000);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

// BAD_RESPONSE: 200-as, de csonka vagy értelmezhetetlen válasz. Módosító kérésnél a kimenetel ilyenkor bizonytalan.
export const isTemporary = err => err?.status === 429 || err?.status >= 500 ||
  err?.name === 'TimeoutError' || err?.code === 'NETWORK' || err?.code === 'BAD_RESPONSE';

/**
 * Azonos kulcsú, egyszerre futó műveletek egyetlen közös hívást kapnak. Csak ezen a Node-példányon érvényes.
 * Mindenki a saját határidejéig vár. Ha egy kliens kilép, a többi tovább várhat. A közös munka akkor áll le,
 * ha már senki sem várja, kivéve a keepAlive műveleteket (hozzáadás, törlés), amelyeket nem szakítunk félbe.
 */
const inflight = new Map();
export function once(key, fn, { keepAlive = false } = {}) {
  const me = store.getStore();
  const end = me?.end ?? Infinity;
  let job = inflight.get(key);
  if (!job || job.controller.signal.aborted) {
    const controller = new AbortController();
    job = { controller, waiters: 0, settled: false, ctx: { end, signal: controller.signal } };
    const mine = job;
    job.promise = store.run(job.ctx, () => Promise.resolve().then(fn)).finally(() => {
      mine.settled = true;
      if (inflight.get(key) === mine) inflight.delete(key);
    });
    job.promise.catch(() => {});
    inflight.set(key, job);
  }
  job.ctx.end = Math.max(job.ctx.end, end);
  job.waiters++;
  return new Promise((resolve, reject) => {
    let timer, done = false;
    const finish = f => v => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      me?.signal?.removeEventListener('abort', gone);
      if (--job.waiters === 0 && !job.settled && !keepAlive) job.controller.abort();
      f(v);
    };
    const gone = () => finish(reject)(goneError());
    job.promise.then(finish(resolve), finish(reject));
    if (me?.signal?.aborted) return gone();
    me?.signal?.addEventListener('abort', gone, { once: true });
    const left = end - clock.now();
    if (left < 2 ** 31) timer = setTimeout(() => finish(reject)(timeoutError()), Math.max(0, left));
  });
}

// Korlátos méretű és élettartamú tároló. Csak gyorsít, tartós vagy példányok közötti garanciát nem ad.
export class TtlMap {
  #m = new Map();
  constructor(max, ttl) { this.max = max; this.ttl = ttl; }
  get(k) {
    const e = this.#m.get(k);
    if (!e) return undefined;
    if (clock.now() - e.at < this.ttl) return e.v;
    this.#m.delete(k);
    return undefined;
  }
  set(k, v) {
    this.#m.delete(k);
    this.#m.set(k, { v, at: clock.now() });
    if (this.#m.size > this.max) this.#m.delete(this.#m.keys().next().value);
    return this;
  }
  delete(k) { return this.#m.delete(k); }
  clear() { this.#m.clear(); }
  get size() { return this.#m.size; }
}
