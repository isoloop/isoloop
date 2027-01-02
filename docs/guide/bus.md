# The bus

The bus is a log of records per topic, in its own worker, with retention, replay, consumer groups, request and reply, and an optional durable copy on disk.

## When to use it

Use the bus for everything that crosses between isolates, and between isolates and the host: feeds, state that other widgets read, commands, and questions that need an answer. An isolate never calls another isolate directly, so a crash in one doesn't reach the others, and the bus keeps what they missed.

- **State others read:** a compacted topic keeps the latest record per key, so a widget that starts late reads the current value from `earliest`.
- **Work to share out:** a consumer group splits a topic's records among its members (`@experimental`).
- **A question with one answer:** request and reply on a topic with a `reply` schema (`@experimental`). The host can answer too, for work that has to run on the main thread.
- **State that must survive a reload:** a `persistent` topic.

It isn't a database or a queue between tabs. Each tab has its own bus ([Limits](#limits)).

To declare topics and schemas, see [contracts and grants](contracts.md). To give the kernel the bus worker and the contracts module, see [hosting](hosting.md#the-bus-worker-and-the-contracts-module).

## Where the bus runs

The kernel starts the bus worker before any isolate. Each isolate gets a `MessageChannel` of its own to it, so records go from an isolate's worker to the bus worker and on to the subscribers' workers without passing through the main thread. The records that do reach the main thread are the host's own: `kernel.publish`, `kernel.subscribe`, `kernel.request` and `kernel.respond`. So do the views of a `kernel.watch`: the newest value of each key it watches, built in the bus worker from the topic's records.

The bus worker runs only Isoloop's code, never an isolate's. It checks each publish against the isolate's **grants**, the topic's schema and size limit, and appends the validated output to the topic's log ([diagram: a record through the bus](../diagrams/bus-publish.html)).

## Topics and records

A **topic** is a named, ordered log. Its name carries a major version (`plant.ticks.v1`). A **record** is one entry in it:

| Field | Meaning |
| --- | --- |
| `offset` | The record's place in its topic. Offsets start at 0, only go up, and are never reused. |
| `key` | An optional string you set when publishing. Consumer groups and compaction use it. |
| `value` | What the topic's schema produced. Records are never validated again on replay. |
| `ts` | `Date.now()` when the bus appended it. |
| `producer` | The publishing isolate's id, `host` for `kernel.publish` and `kernel.request`, `kernel` for the kernel's own topics. |
| `req` | Set on a request: who asked (`from`) and under which `id`. |

`isoloop.*` topics belong to the kernel. Every isolate may subscribe to them without a grant, none may publish to them, and `kernel.publish` rejects them with `forbidden`. Contracts that name one fail with `reserved_topic`.

A topic's size limit is `maxRecordBytes`, 256 KiB by default (`DEFAULT_MAX_RECORD_BYTES`), a rough estimate of the value's structured size. A bigger value rejects with `too_large`.

A `Blob` or `File` in a value counts as a handle, about 8 bytes, whatever its size. On a memory topic its content isn't copied when the record is published or delivered: each subscriber gets a `Blob` or `File` over the same data, and reads the bytes when it calls `arrayBuffer()`, `text()` or `stream()`. The log keeps that data in use until the record goes, and a persistent topic can't carry it ([limits](#limits)).

## Publishing and subscribing

Grants decide which topics an isolate may use. They're set when you spawn it, and the isolate can't widen them. A pattern without `*` matches exactly. `*` matches one or more characters, dots included, so `plant.*` covers `plant.ticks.v1`. The default is no grants.

```ts
import statsUrl from './stats?isolate';

kernel.spawn({
  id: 'stats',
  src: statsUrl,
  grants: {
    publish: ['plant.stats.*'],
    subscribe: ['plant.ticks.v1', 'plant.settings.v1'],
  },
});
```

In an isolate, `ctx.bus` publishes and subscribes. `publish` resolves once the bus has appended the record, and rejects with a `BusError` whose `code` says why (`forbidden`, `invalid`, `too_large`, `unknown_topic`, `bus_unavailable`, and the others in this page). For `invalid`, `issues` lists the schema's messages and paths. A value that can't be copied to the bus worker, such as a function or a DOM node, rejects with `not_encodable`, as it does in `ctx.bus.request` and `ctx.bus.reply`. Only that call fails: other publishes made in the same task still go out.

```ts
import { defineIsolate } from '@isoloop/runtime';
import { z } from 'zod';
import { topic } from '@isoloop/bus';

const ticks = topic('plant.ticks.v1', {
  schema: z.object({ sensor: z.string(), value: z.number() }),
  retention: { kind: 'last-n', n: 500 },
});

export default defineIsolate({
  start(ctx) {
    const stop = ctx.bus.subscribe(
      ticks,
      (r) => {
        console.log(r.offset, r.key, r.value.value);
      },
      { from: 'earliest' },
    );
    void ctx.bus.publish(ticks, { sensor: 'boiler-1', value: 71.5 }, { key: 'boiler-1' });
    ctx.onShutdown(stop);
  },
});
```

### Where a subscription starts

`from` says where a new subscription reads from:

- **`latest`** (the default): new records only.
- **`earliest`:** the oldest record the topic still retains.
- **`committed`:** the record after the last one this isolate settled on the topic. With no commit yet, it starts at `earliest`.

A subscription that is running when the bus restarts doesn't start at its `from` again. On a persistent topic it reads on after its last commit, and on a memory topic it gets the records the new bus has. [When the bus worker crashes](#when-the-bus-worker-crashes) has the details.

An isolate's place is kept under its id, so it survives the isolate's restarts. Each isolate has one subscription per topic: subscribing again replaces the first. With the kernel's `dev: true`, the bus warns in the console when that happens. In the React and Preact adapters, every `useTopic` on a topic shares one subscription, so several components can read it. To show only the current value per key, a [watcher](watchers.md) reads a topic without its stream.

### Handlers and commits

A subscription runs its handler for one record at a time, in order, and waits for an async handler to finish. A record is **settled** when its handler returns, and the client reports settled offsets to the bus together, at most once per commit interval. The interval is `bus.commitIntervalMs` in the kernel config: an integer from 0 to 1,000, default 100.

- **`autoCommit: false`** (`@experimental`) leaves settling to you: `ctx.bus.commit(record)` settles that record and every one delivered before it on the subscription.
- **A handler that throws** is reported to the host as a non-fatal error, and the subscription stops committing. It's redelivered from the failed record the next time it starts with `from: 'committed'`.
- **Credit:** the bus sends at most 1,000 records that haven't been settled. At that point it pauses the subscription, keeps only its position, and reads on from the log when settled records give credit back. A handler that never settles holds the subscription at that limit.

### How records are grouped into deliveries

The bus sends records to a subscription in **deliveries**, and a delivery can hold several records. Your handler still runs once per record, in order, with the same offsets and the same at-least-once guarantee. What changes is that several records can reach it in the same task.

- **A lone record isn't delayed.** A subscription that got nothing in the last `windowMs` gets a new record at once, so a record published by a click arrives as it did before.
- **A busy subscription waits for the window.** Once it has been sent something, records that arrive within the window wait for the window's end, or until `max` are ready (64 by default), and go out together.
- **The window on a busy stream is about 4 ms,** not the 1 ms default: the bus sets each window's timer from inside the previous one, and browsers raise such a timer to at least 4 ms after a few rounds.
- **A consumer group** has one window for all its members, so a record for a member that got nothing can still wait if another member was sent one within the window.
- **Publishes made together travel together.** The records an isolate publishes in one microtask reach the bus as one message (see [publishing many records at once](#publishing-many-records-at-once)), which is how a burst becomes a few deliveries.
- **Hidden tabs.** Measured on 2026-12-06 with a stream of about 100 records a second, on `main` after the bus pacing work (Chrome and Firefox on Windows, Safari on macOS; [results](https://github.com/isoloop/isoloop/blob/main/bench/hidden-tab/README.md#results)). In Chrome and Firefox a hidden tab didn't delay deliveries: no record arrived more than 100 ms after it was published. Safari runs a hidden tab's timers less often, so an isolate that publishes from a timer published less (85 a second fell to 13); the records it did publish arrived within about 50 ms. The slowdown is Safari's handling of a hidden tab, not the bus holding records back. The bus doesn't change its pacing while the page is hidden.

Don't assume one handler call per publish, or that a record has reached a handler by the time an `await ctx.bus.publish(...)` resolves. A test that publishes and then reads what a handler stored should wait for the handler, for example with the records it expects, rather than for the next line.

`bus.delivery` in the kernel config (`@experimental`) sets the window and the cap. `windowMs` is an integer from 0 to 1,000, default 1. `max` is an integer from 1 to 1,000, default 64. `windowMs: 0` turns the window off: records go out as soon as they're appended, and records appended in the same task still go out together.

```ts
import type { KernelConfig } from '@isoloop/host';

// No window: records go out as soon as they're appended.
const bus: KernelConfig['bus'] = { delivery: { windowMs: 0 } };
```

From the host, `kernel.subscribe(topic, fn, { from })` reads a topic on the main thread and `kernel.publish(topic, value, { key? })` writes to it. They take no consumer group and no commit options. A value that can't be copied to the bus worker, such as one holding a function or a DOM node, rejects its own `kernel.publish` or `kernel.request` with `not_encodable`, and other calls carry on. A callback that unsubscribes, calls `kernel.destroy()` or crashes the bus gets none of the records after it in the same delivery. `kernel.destroy()` keeps the bus running until the isolates have stopped, so records that reach the page in that time still reach the callback. One published shortly before the last isolate stops can be lost. Every call that sends takes the value itself, then its options: `ctx.bus.publish(topic, n, { key })`, `ctx.bus.request(topic, n, { key, timeoutMs })`, `ctx.bus.reply(record, n)`, and `usePublish`'s function in React and Preact.

**Upgrading from 0.1:** `publish` took a record, `{ value, key? }`, before 0.2. `npx isoloop@latest migrate 0.2 --from 0.1 --write` rewrites the calls and bus types it recognises. [From 0.1 to 0.2](getting-started.md#from-01-to-02) says which it misses and how to find them.

## Publishing many records at once

The publishes an isolate makes in one microtask, such as a loop of `ctx.bus.publish` calls, reach the bus as one message, and their answers come back together. Each still resolves or rejects on its own: a record that fails its schema rejects only its own `publish`. When one of them can't be copied to the bus worker, that one rejects and the rest are sent one at a time, in order. Nothing changes in your code.

`publish` rejects with `bus_unavailable` once 1,000 calls are waiting for an answer, and a publish that has not resolved is waiting. In an isolate that holds at any time, for `ctx.bus.publish` and `ctx.bus.request` together. A catch-up burst after a block, such as a tab coming back or a long task ending, can reach it. The error message names the limit.

`kernel.publish` follows the same rule while the bus worker restarts: its publishes and requests wait in a buffer of 1,000, and new ones reject with `bus_unavailable` until the new bus answers.

Don't `void` a publish whose record you need. A rejected publish is lost, and nothing else reports it. Either await it, or keep fewer calls waiting at once. This helper keeps at most `limit` publishes waiting and sends the rest in order as answers arrive. It stops with the first rejection.

```ts
import { defineIsolate } from '@isoloop/runtime';
import { z } from 'zod';
import { topic } from '@isoloop/bus';

const readings = topic('plant.readings.v1', {
  schema: z.object({ sensor: z.string(), value: z.number() }),
  retention: { kind: 'last-n', n: 5000 },
});

/** Calls `send` for each value in order, with at most `limit` calls waiting. */
async function sendAll<T>(
  values: Iterable<T>,
  send: (value: T) => Promise<unknown>,
  limit = 500,
): Promise<void> {
  const waiting = new Set<Promise<unknown>>();
  for (const value of values) {
    if (waiting.size >= limit) await Promise.race(waiting);
    const call: Promise<unknown> = send(value).finally(() => waiting.delete(call));
    waiting.add(call);
  }
  await Promise.all(waiting);
}

export default defineIsolate({
  async start(ctx) {
    const backlog = [{ sensor: 'boiler-1', value: 71.5 }];
    await sendAll(backlog, (r) => ctx.bus.publish(readings, r, { key: r.sensor }));
  },
});
```

## Retention

A log can't grow without limit, so each topic says what it keeps. `retention` is required:

```ts
import { topic } from '@isoloop/bus';
import { z } from 'zod';

const price = z.object({ symbol: z.string(), last: z.number() });

export const prices = topic('markets.prices.v1', {
  schema: price,
  retention: { kind: 'last-n', n: 1_000 },
});

export const recent = topic('markets.recent.v1', {
  schema: price,
  retention: { kind: 'time', ms: 60_000 },
});

export const latestPrice = topic('markets.latest.v1', {
  schema: price,
  retention: { kind: 'compacted' },
});
```

- **`last-n`:** the newest `n` records. Older ones go as new ones arrive.
- **`time`:** records younger than `ms`, by their `ts`. The bus checks once a second, and removes records from the oldest end until it meets one that's young enough, so a record with an older `ts` behind a newer one stays until it reaches the end.
- **`compacted`:** the newest record for each key. A record that a later record with the same key replaces is removed, a while after it's replaced (the bus compacts once a second, and when half of a topic's records, at least 1,024, are replaced). **Records with no key are never removed.** Give every record on a compacted topic a key.

A subscription that falls behind retention, because its isolate was busy or suspended, skips what was removed. Its `onGap` handler gets `{ from, to }`, the offsets it missed. Compaction isn't a gap: a compacted topic leaves out replaced records without a report.

```ts
import { defineIsolate } from '@isoloop/runtime';
import { topic } from '@isoloop/bus';
import { z } from 'zod';

const latestPrice = topic('markets.latest.v1', {
  schema: z.object({ symbol: z.string(), last: z.number() }),
  retention: { kind: 'compacted' },
});

export default defineIsolate({
  start(ctx) {
    const bySymbol = new Map<string, number>();
    ctx.bus.subscribe(
      latestPrice,
      (r) => {
        bySymbol.set(r.value.symbol, r.value.last);
      },
      {
        from: 'earliest',
        onReset: () => bySymbol.clear(),
        onGap: (gap) => console.warn(`missed offsets ${gap.from} to ${gap.to}`),
      },
    );
  },
});
```

`onReset` is for a bus restart that loses a memory topic ([below](#when-the-bus-worker-crashes)). A request is a record too, so its topic's retention also limits how many requests can wait ([request and reply](#request-and-reply)).

## Durability

By default a topic's log lives in the bus worker's memory. Set `durability: 'persistent'` and the bus also writes it to the origin's private file system (OPFS), in append-only segment files.

```ts
import { topic } from '@isoloop/bus';
import { z } from 'zod';

export const cart = topic('cart.items.v1', {
  schema: z.object({ sku: z.string(), qty: z.number() }),
  retention: { kind: 'compacted' },
  durability: 'persistent',
});
```

| | `memory` (default) | `persistent` |
| --- | --- | --- |
| A bus worker crash | The log and committed offsets are lost | Kept |
| A page reload or a closed tab | Lost | Kept |
| A discarded tab | Lost | Kept |
| When `publish` resolves | At once | Once the record's batch is on disk (batches go out every 5 ms or 256 records) |
| What a value must be | Anything the schema produces and structured clone accepts | Data the bus's codec can write: plain data, `Date`, `Map`, `Set`, `ArrayBuffer`, typed arrays and `DataView`. `publish` rejects anything else, such as a `Blob`, with `not_encodable` |

On disk, retention and compaction apply as in memory. A persistent topic keeps its recent records in memory, about 8 MiB, and reads older ones back from disk when a subscription needs them, so it can hold more than fits in memory. When the page freezes or goes away, the kernel asks the bus to write what it has pending at once ([hosting](hosting.md#persistent-topics-and-a-discarded-tab)).

What survives a reload: a persistent topic's records, and the committed offsets of every consumer of it, so a subscription with `from: 'committed'`, or a group that has committed, picks up where it left off. Isolates themselves are new instances, and memory topics start empty.

Persistent topics can run as memory topics. The kernel then emits `bus:durability_degraded` with a `reason`:

- **`another_tab`:** only one tab's bus holds the files, through the Web Lock `isoloop-bus`. Other tabs on the origin keep every topic in memory.
- **`no_sync_access`:** the browser has no OPFS sync access handles.
- **`open_failed`:** the files couldn't be opened, as in some private windows.

Storage is limited by the origin's quota. The kernel emits `bus:quota` once use reaches 80 %. At 100 %, publishes to persistent topics reject with `quota_exceeded`, and memory topics carry on.

A persistent topic that the contracts no longer list stays on disk, reported by `bus:orphaned_topics`, until `kernel.dropTopic(name)` deletes it.

## Consumer groups

Consumer groups are `@experimental`: `group`, `autoCommit` and `ctx.bus.commit` may change before 1.0.

By default every subscribing isolate gets every record. Give subscriptions the same `group` and the topic's records are shared out: each goes to one member.

```ts
import { defineIsolate } from '@isoloop/runtime';
import { topic } from '@isoloop/bus';
import { z } from 'zod';

const orders = topic('shop.orders.v1', {
  schema: z.object({ id: z.string(), customer: z.string(), total: z.number() }),
  retention: { kind: 'time', ms: 3_600_000 },
  durability: 'persistent',
});

export default defineIsolate({
  start(ctx) {
    ctx.bus.subscribe(
      orders,
      async (r) => {
        await fetch(`/api/invoices/${r.value.id}`, {
          method: 'PUT',
          body: JSON.stringify(r.value),
        });
      },
      { group: 'billing', from: 'earliest' },
    );
  },
});
```

- **Key hashing:** a record goes to a member by a hash of its key, so the records of one key reach one member, in order. Records with no key go round-robin. The members are sorted by isolate id, so the same key reaches the same member while membership stays the same.
- **Order holds while membership is stable.** If a record's member has no credit left, the group waits for it instead of sending the record to another member. When a member joins or leaves, a key may move.
- **Offsets belong to the group**, kept as `group:<name>`. The group's offset moves only past records every member has settled.
- **A member that leaves** (it stops, crashes or unsubscribes) hands its unsettled records to the others, who get them before anything new. If it was the last member, the group's offset waits for the next one.
- **`from` applies only until the group first commits.** After that, a group resumes after its committed offset whatever `from` says, and a member joining a group that has members reads from where the group is. Group members don't need `from: 'committed'` to keep their place.

## Request and reply

Request and reply are `@experimental`: `ctx.bus.request`, `ctx.bus.reply`, a topic's `reply` schema and `useRequest` may change before 1.0.

A topic with a `reply` schema can be requested. The requester sends a value and waits for one answer. The request is appended to the topic like a publish, with `req` set on the record; the reply goes straight back to the requester and isn't stored in a log.

```ts
import { BusError, defineIsolate } from '@isoloop/runtime';
import { quoteTool } from './contracts';

export default defineIsolate({
  async start(ctx) {
    try {
      const quote = await ctx.bus.request(quoteTool, { symbol: 'ACME' }, { timeoutMs: 5_000 });
      console.log(quote.vwap);
    } catch (err) {
      if (err instanceof BusError && err.code === 'timeout') console.warn('No answer in 5 s');
      else throw err;
    }
  },
});
```

The responder subscribes to the topic and answers each request record, which is the one with `req` set:

```ts
import { defineIsolate } from '@isoloop/runtime';
import { quoteTool } from './contracts';

export default defineIsolate({
  start(ctx) {
    const vwap = new Map<string, number>();
    ctx.bus.subscribe(quoteTool, async (r) => {
      if (r.req === undefined) return; // a plain record, not a request
      await ctx.bus.reply(r, { symbol: r.value.symbol, vwap: vwap.get(r.value.symbol) ?? null });
    });
  },
});
```

The rules:

- **The requester needs a publish grant, the responder a subscribe grant.** A topic without `reply` rejects the request with `not_requestable`.
- **The first reply settles the request, valid or not.** It's the first one the bus receives and doesn't refuse, and the bus checks it against the `reply` schema. A valid one is the answer. One that fails the schema rejects for the responder with `invalid`, and the requester gets `reply_invalid` at once. A later reply rejects with `already_replied`, even while that check is still running. A reply over the topic's `maxRecordBytes` is refused with `too_large` and settles nothing.
- **Only a responder that was delivered the request may reply:** an isolate, or the host through `kernel.respond`. Others get `forbidden`. Several subscribers all see the request; use a group when only one should.
- **`timeout`:** a request waits `timeoutMs`, 30 s by default (`DEFAULT_REQUEST_TIMEOUT_MS`). The bus then forgets it, and a late reply gets `timeout`. A reply to a requester that has gone is dropped.
- **`dropped`:** a request is a record, so retention can remove it. When a burst of requests pushes older ones out of the log before the bus handed them to any subscriber, their requesters get `dropped` at once, rather than waiting for the timeout. A request already delivered is its responder's to answer. Size a requestable topic's `retention` for its largest burst.
- **A responder that restarts within the timeout** gets the request again when it subscribes with `from: 'committed'` or `earliest`, and can answer it.

From the host, `kernel.request` is the same call, with two more codes: `no_responder` at once when nothing could answer (no host responder, and no isolate that could answer is alive), and `aborted` when its `signal` aborts. It's `@experimental`. See [tools for agents](agents.md#calling-from-the-host-kernelrequest).

### Answering from the host

Some answers can only come from the main thread: an API that needs `window`, or an engine your app runs there. `kernel.respond(topic, handler)` answers a requestable topic from the host, and returns `off()`. It's `@experimental`. Callers don't change: isolates call `ctx.bus.request`, the host calls `kernel.request`, and neither sees who answered.

```ts
import { topic } from '@isoloop/bus';
import { z } from 'zod';

// In the contracts module: a topic the main thread answers.
export const clipboardText = topic('app.clipboard.text.v1', {
  schema: z.object({}),
  reply: z.union([
    z.object({ ok: z.literal(true), text: z.string() }),
    z.object({ ok: z.literal(false), reason: z.string() }),
  ]),
  retention: { kind: 'last-n', n: 100 },
});

// In the app, right after createKernel, before spawning the isolates that ask.
const off = kernel.respond(clipboardText, async () => {
  try {
    return { ok: true as const, text: await navigator.clipboard.readText() };
  } catch (err) {
    // A failure the caller hears at once, as a value the reply schema allows.
    return { ok: false as const, reason: String(err) };
  }
});
```

- **Call it right after `createKernel`,** before spawning the isolates that request the topic. The responder reads from `latest`, so a request appended before it subscribed isn't delivered to it, and its caller waits out its timeout. A `kernel.request` made after `respond` waits until the responder has subscribed, whether the bus is up, starting or restarting. A `kernel.publish` doesn't wait, so one made after a waiting request can reach the bus first.
- **The handler** gets the request's value, checked against the topic's schema, and `{ id, from, via, key, signal }`: the caller's request id, the caller's isolate id or `'host'`, the agent transport when one made the call, and the record's key. What it returns, or what its promise resolves with, is the reply. The bus checks it against the `reply` schema, and one that fails it answers the caller with `reply_invalid`. The host logs a reply the bus refuses as `invalid` or `too_large` with `console.error`. A reply over the topic's size limit doesn't settle the request, so its caller waits out its timeout. A record published to the topic without a request doesn't reach the handler.
- **It checks the topic at the call.** `respond` throws a `BusError` at once and registers nothing: `forbidden` for `isoloop.*` topics, `bus_unavailable` without contracts, `unknown_topic`, `not_requestable` for a topic with no `reply` schema, and `invalid` when the topic already has a host responder or is exposed to agents. A topic has one host responder at a time: call `off()` before registering another. A tool is answered from an isolate.
- **Requests take the bus's usual path,** the host's own included: they're in the log and the inspection feed sees them, and timeouts and `via` work as for any request. A `kernel.request` to the host's own responder costs two trips to the bus worker.
- **It counts for `no_responder`.** From `respond` until `off()`, a `kernel.request` on the topic doesn't fail with `no_responder`, even while the bus restarts.
- **Handlers run at once.** Each one starts when its request arrives, so a slow request doesn't hold up the ones behind it, and replies go out in any order.
- **Every handler must settle.** The responder commits every request before the oldest one still running. A handler that never settles holds that commit: about 1,000 later requests are still answered, then the responder gets nothing more until it settles.
- **A handler that throws or rejects,** or returns a reply that can't be copied to the bus worker (a function, a `Symbol`, a DOM node), is logged with `console.error` and sends nothing, so its caller waits out its timeout (30 s by default for `kernel.request`). Return a failure as a value the `reply` schema allows, as above.
- **With isolates answering the topic too,** every responder's handler runs on every request, and the first reply the bus receives settles it, valid or not. The later ones get `already_replied`, which `kernel.respond` doesn't log.
- **Records cross the main thread** for the topics the host responds to, and only those.
- **`off()`** stops new requests at once, and the topic is free for a new `respond`. Handlers already running still send their replies, and the responder's bus connection closes after the last one. A request already on its way to the responder when you call `off()` isn't answered by it, and its caller waits out its timeout.
- **A handler that calls `off()` or `kernel.destroy()` before its first `await`,** or crashes the bus, starts none of the requests that arrived with it in the same delivery. After an `await`, the handlers of that delivery have already started. Requests that arrive while `kernel.destroy()` waits for the isolates to stop still reach the handler. A reply it sends before the isolates have stopped usually reaches the caller, but one sent shortly before they stop can be lost, and the page's `kernel.request` then rejects with `bus_unavailable`.
- **`signal`** aborts when the reply can no longer be delivered: when `kernel.destroy()` ends the bus, after the isolates have stopped, or when the bus worker that delivered the request dies. It doesn't abort on `off()`, nor when the caller times out or aborts. Pass it to the work the handler starts. A handler that fails after `signal` aborted isn't logged.

## Handlers must be idempotent

Delivery is at least once. A record can reach a handler more than once, so a handler that has a side effect must be safe to run again on the same record. A handler that crashes after the side effect but before the record is settled runs again on the same record after the restart. Records come again when:

- **An isolate crashes or restarts.** Up to one commit interval of records it had already handled come again with `from: 'committed'`, because the last commit hadn't gone out.
- **A group member leaves.** Its unsettled records go to the others, some of which it may have handled.
- **The bus restarts.** A persistent topic redelivers up to one interval of records ([below](#when-the-bus-worker-crashes)). A request whose answer the old bus never passed on is sent again by its caller, so its responder answers it again. That holds for a `kernel.respond` handler too.
- **A handler throws.** The record and those after it aren't committed, so they come again at the next start.

Make the effect idempotent: write to a place named by something in the record (an id in the value) instead of appending, and have the other side ignore an id it has seen. Don't rely on `offset` for that on a memory topic, because a bus restart starts it again from 0.

```ts
import { defineIsolate } from '@isoloop/runtime';
import { topic } from '@isoloop/bus';
import { z } from 'zod';

const payments = topic('shop.payments.v1', {
  schema: z.object({ id: z.string(), cents: z.number() }),
  retention: { kind: 'time', ms: 3_600_000 },
  durability: 'persistent',
});

export default defineIsolate({
  start(ctx) {
    ctx.bus.subscribe(
      payments,
      async (r) => {
        // PUT to a URL named by the payment's id: a second run changes nothing.
        await fetch(`/api/payments/${r.value.id}`, {
          method: 'PUT',
          body: JSON.stringify(r.value),
        });
      },
      { from: 'committed' },
    );
  },
});
```

Publishing has a second case: a persistent topic doesn't append a publish twice when the bus crashes before answering and the client sends it again, but if your own code retries after an error, that is a new record. Put an id in the value and have readers skip repeats.

## When the bus worker crashes

The kernel watches the bus worker with heartbeats, like an isolate. A worker error, or no beat for `heartbeat.killAfterMs` (10 s by default), ends it. The kernel starts a new one and emits `bus:crash`, `bus:restart` and `bus:ready { first: false }` ([diagram: the crash and reattach](../diagrams/bus-crash-reattach.html)). The bus has the same [restart limit](supervision.md#what-it-does-about-them) as an isolate, set by `supervisor.maxRestarts`, `supervisor.withinMs` and `supervisor.healthyAfterMs`. By default, its fourth crash is past the limit unless it ran 60 s (`healthyAfterMs`) or more before one of them. Past the limit the kernel emits `bus:failed`, isolates keep running, and every publish rejects with `bus_unavailable`.

Isolates keep running. Each one gets a new port to the new bus as soon as it boots, and its bus client:

1. **Re-sends its subscriptions,** and says which of them were running on the old bus:
   - **One that was running,** on a persistent topic, resumes after the offset committed under the isolate's id, whatever its `from`; with none, it starts at its `from`. On a memory topic, it starts at the beginning of the new log, whatever its `from`; from `latest`, that's after any records a [seed](contracts.md#versions-and-migrations) copied.
   - **A new subscription** starts at its `from`, even when an earlier instance of the isolate committed on the topic.
   - **When the client can't tell,** because no answer from the old bus had arrived, a subscription from `latest` counts as running and one from `earliest` as new ([Limits](#limits)).
   - **A consumer group** on a persistent topic resumes after its own committed offset, as always. On a memory topic, it starts where its first member to arrive would: at the beginning of the new log if that member was running, at its `from` if it's new.
2. **Re-sends every publish and request the old bus never answered,** in order. While the new bus loads, it buffers what arrives. A persistent topic recognises a publish it already wrote and answers with the original offset, without appending it again. A request it already wrote isn't appended again: the new bus delivers the record again to a responder that hadn't committed it, and that answer reaches the requester, whether it comes before or after the re-send. The bus keeps an answer that comes first for up to 30 s. Past 1,000 unanswered calls, new ones reject with `bus_unavailable`.
3. **Drops the commits it hadn't sent.** A persistent topic redelivers up to one commit interval of records, as after a crash.
4. **Drops the replies to records the old bus delivered,** both those the old bus never answered and those a handler makes after the restart. `reply()` resolves for them, with no error. A memory topic numbers its records from 0 again, so the old offset could name another request on the new bus. A request delivered again is answered again by its handler.

A **host responder** (`kernel.respond`) comes back with no code of yours. It's bound to the new bus first, and the kernel's own re-sent requests on its topic wait until it has subscribed there. An isolate's re-sent request doesn't wait, and isn't guaranteed to arrive after that subscribe: one that arrives before it waits out its timeout, unless the topic is persistent and the responder had committed on it, since it then reads on from its last commit. On a topic that is still [seeding](contracts.md#versions-and-migrations), the responder also gets it when its subscribe arrives before the seed ends. The responder's handlers still running for the old bus see `signal` abort, and their replies are dropped. The handler then runs again for the re-sent request, so make it idempotent by `id`, and count a run still in progress as taken.

A **memory topic** is gone with the old bus. Each subscription to it gets `onReset`, then the records from the new bus, including those published while the bus was down, also with `from: 'latest'`. Clear whatever you built from the topic there (`useTopic` in the React and Preact adapters does, then shows the newest record). A `kernel.subscribe` callback gets the same records with no `onReset`; `bus:restart` tells the page. An isolate that can't handle a reset sets `bus: { onReset: 'restart' }` in its manifest, and the kernel restarts it instead: its subscriptions are then new ones.

Expect two things from a memory topic after a restart:

- **A record can arrive twice.** The old bus delivered it and crashed before answering its publisher, so it's sent again. A record the old bus had answered and not yet delivered is lost with the log.
- **Records can arrive late.** When the bus hangs, the kernel ends it after `heartbeat.killAfterMs`, so records up to about 10 s old by default arrive together. Their `ts` is the time the new bus took them. If their age matters, for a notification say, put the time in the value.

If the new bus crashes while it loads, or within 2 s of becoming ready, twice in a row, the next one starts in **safe mode**. For each persistent topic it sets the newest segment aside, renamed to `<segment>.quarantined` and never deleted, and starts from the one before. The kernel emits `bus:recovered` with the quarantined names.

## Limits

- **Consumer groups, request and reply, and `bus.delivery` are `@experimental`.** They may change before 1.0.
- **At least once, not exactly once.** See [handlers must be idempotent](#handlers-must-be-idempotent).
- **One bus per tab.** Tabs don't share a bus, and only one tab's bus owns the files. Persistent topics in other tabs run in memory.
- **Memory topics are lost** on a reload, a discarded tab and a bus restart.
- **A `latest` subscription a running isolate makes while the bus is down counts as one that was running.** The same goes for one made right before the crash, also by `kernel.subscribe`, if its answer hadn't arrived. On a memory topic it gets what was published during the restart, also from before it subscribed. On a persistent topic it resumes after an earlier instance's commit, if there is one, and gets the records since then. A `kernel.subscribe` made while the bus is down is new, and so are the subscriptions of an isolate spawned then: from `latest` they can miss records published before the new bus has them. A consumer group on a memory topic can miss records from the restart when a new member reaches the new bus before the members that were running.
- **A subscription that hasn't committed yet can resume after an earlier commit.** If an earlier instance of the isolate committed on a persistent topic, and the bus restarts after the new subscription was answered and before its first commit, it resumes after that older commit. From `earliest` it skips the records before it; from `latest` it gets older ones.
- **A new subscription can get `onReset`.** In an isolate that was running or loading when the bus went down, the first subscription to each memory topic after the restart gets `onReset`, even when it's new. One spawned while the bus is down gets none.
- **Retention drops records.** A subscription that falls behind, a request that waits too long, and a late reader all miss what retention removed. `onGap` reports it.
- **A compacted topic keeps keyless records forever.**
- **A retained record keeps its `Blob` or `File` alive.** The size estimate counts a `Blob` or `File` as about 8 bytes, whatever its size, so `maxRecordBytes` doesn't limit it. The bus holds the record until retention removes it, so on a topic that keeps many records every file published stays in memory until then. On a topic that carries files, use `last-n` with a small `n`: with `{ kind: 'last-n', n: 1 }`, the bus drops the previous file when a new one arrives. A persistent topic can't carry a `Blob` or `File`: the codec doesn't write them, and `publish` rejects with `not_encodable`.
- **Order is per topic.** There's no order across topics. In a group, order holds per key while membership is stable.
- **One subscription per topic per isolate.** A second `subscribe` replaces the first; with `dev: true` the bus warns in the console. `useTopic` shares one subscription, so this applies to `ctx.bus.subscribe`, including one beside a `useTopic` on the same topic.
- **Values are structured data.** A value is copied with structured clone on its way to the bus and again to each subscriber, except the content of a `Blob` or `File`, which isn't copied. On a memory topic a `Blob`, `File`, `Date`, `Map`, `Set` or typed array arrives as the same type. An instance of your own class arrives as a plain object holding its data, without its class or methods. A function or a DOM node can't be copied: the call that sends one rejects with `not_encodable`, and the bus never receives the record. A [`kernel.respond`](#answering-from-the-host) handler that returns one is logged instead. With `dev: true`, a schema whose output can't be copied rejects the publish with `not_encodable`. A persistent topic is stricter: plain data, `Date`, `Map`, `Set`, `ArrayBuffer`, typed arrays and `DataView` only, and `publish` rejects anything else, a `Blob` or a view on a `SharedArrayBuffer` included, with `not_encodable`. The size limit is a rough estimate.
- **Records on a busy stream wait up to a window.** About 4 ms in browsers, set by `bus.delivery`; see [how records are grouped into deliveries](#how-records-are-grouped-into-deliveries).
- **1,000 calls waiting.** Past it, `publish` and `request` reject with `bus_unavailable`; see [publishing many records at once](#publishing-many-records-at-once).
- **A restart limit.** Past the bus's [restart limit](#when-the-bus-worker-crashes) (by default, a 4th crash unless it ran 60 s or more before one of them), the bus is down for good until the page reloads.
- **A `reply` schema check that never finishes holds its request.** The first reply the bus receives settles the request, so a later reply rejects with `already_replied`, and the requester waits for its timeout. Make an async `reply` schema finish, or keep it synchronous.
- **An isolate's own request doesn't check for a responder.** With nobody answering, it waits for its timeout. Only `kernel.request` fails at once with `no_responder`.
- **`kernel.respond` misses requests made before it subscribed.** Their callers wait out their timeouts. The exception is a topic that is still [seeding](contracts.md#versions-and-migrations): the responder gets the requests that waited for the seed. Call it before spawning the isolates that request its topic. The host's own `kernel.request` made after `respond` waits until the responder has subscribed, whether the bus is up, starting or restarting.
- **A host responder on a persistent topic can miss requests across a bus crash** that happens before its first commit reaches the bus: the requests already in the log aren't delivered to it again, and their callers wait out their timeouts. The window runs from `respond` until about one commit interval after its first request settles.
- **One host responder per topic, and none for a topic exposed to agents.**

## See also

- [Hosting](hosting.md): the bus worker and contracts module URLs, and persistent topics on a discarded tab.
- [Tools for agents](agents.md): `kernel.request` and the retention a tool's topic needs.
- [The inspection feed](inspection.md): per-subscription lag and the records on a topic, live.
- [Worker pools](pools.md): how a pool's members resubscribe after a crash.
- [Contracts and grants](contracts.md): declaring topics, their schemas and who may publish.
- [Watchers](watchers.md): the current value per key, for widgets that show the latest state.
