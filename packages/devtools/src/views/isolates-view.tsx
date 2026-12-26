/*
 * The isolates view: each isolate's state, lag, busy time, memory, restarts
 * and patch queue, its pool, and the restart, kill and block controls
 * (devtools decision 7); then the pools and their members. The panel lists
 * itself, marked as devtools (decision 6).
 */
import { useIsolate } from '@isoloop/preact';
import type { InspectIsolate, InspectMemory, InspectSnapshot } from '@isoloop/protocol';
import type { IsolateInspector } from '@isoloop/runtime';
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';

/** How long the block control busy-loops an isolate's worker. */
export const BLOCK_MS = 2_000;

const ms = (n: number | undefined): string => (n === undefined ? '–' : `${Math.round(n)} ms`);

const mb = (bytes: number): string => `${(bytes / 1_048_576).toFixed(1)} MB`;

/** A memory figure, its age against the feed's latest time, and what it covers. */
function Memory(props: { memory: InspectMemory | undefined; now: number }) {
  const { memory } = props;
  if (!memory) {
    return (
      <span
        class="dt-muted"
        title="Measured only in Chromium on a cross-origin isolated page (ADR 0020, decision 4)"
      >
        –
      </span>
    );
  }
  const age = Math.max(0, Math.round((props.now - memory.at) / 1000));
  return (
    <span
      data-memory={memory.bytes}
      title={`Chromium, cross-origin isolated. Measured ${age} s ago${memory.shared ? '; the whole pool worker, shared by its members' : ''}.`}
    >
      {mb(memory.bytes)}
      {memory.shared ? ' (pool)' : ''}
      <span class="dt-muted"> · {age} s</span>
    </span>
  );
}

function Controls(props: {
  id: string;
  inspector: IsolateInspector;
  onError: (message: string | undefined) => void;
}) {
  const act = (name: string, run: () => Promise<void>) => () => {
    props.onError(undefined);
    run().catch((e: unknown) => {
      props.onError(`${name} ${props.id}: ${e instanceof Error ? e.message : String(e)}`);
    });
  };
  const { id, inspector } = props;
  return (
    <span class="dt-actions">
      <button
        type="button"
        data-control="restart"
        aria-label={`Restart ${id}`}
        title={`Restart ${id}`}
        onClick={act('restart', () => inspector.restart(id))}
      >
        Restart
      </button>
      <button
        type="button"
        data-control="kill"
        aria-label={`Kill ${id}`}
        title={`End ${id}'s worker as a crash; the supervisor restarts it. In a pool, every member restarts.`}
        onClick={act('kill', () => inspector.kill(id))}
      >
        Kill
      </button>
      <button
        type="button"
        data-control="block"
        aria-label={`Block ${id} for ${BLOCK_MS / 1000} s`}
        title={`Busy-loop ${id}'s worker for ${BLOCK_MS / 1000} s`}
        onClick={act('block', () => inspector.block(id, BLOCK_MS))}
      >
        Block {BLOCK_MS / 1000} s
      </button>
    </span>
  );
}

function IsolateRow(props: {
  isolate: InspectIsolate;
  self: boolean;
  now: number;
  inspector: IsolateInspector | undefined;
  onError: (message: string | undefined) => void;
}) {
  const i = props.isolate;
  return (
    <tr data-isolate={i.id} data-state={i.state}>
      <td>
        <code>{i.id}</code>
        {props.self ? (
          <span class="dt-badge" data-devtools-self="">
            devtools
          </span>
        ) : null}
        {i.pool === undefined ? null : <span class="dt-pool">pool {i.pool}</span>}
        {i.source === undefined ? null : (
          <span
            class="dt-pool"
            data-source={i.source.scheme}
            title={`Loaded through the "${i.source.scheme}" source scheme: ${i.source.detail}`}
          >
            {i.source.scheme}: {i.source.detail}
          </span>
        )}
      </td>
      <td class={`dt-state-${i.state}`} title={i.error ?? i.reason ?? ''}>
        {i.state}
      </td>
      <td class="dt-num" data-lag={i.lagMs}>
        {ms(i.lagMs)}
      </td>
      <td class="dt-num" title="Busy time from its last beat (ADR 0017)">
        {ms(i.busyMs)}
      </td>
      <td class="dt-num">
        <Memory memory={i.memory} now={props.now} />
      </td>
      <td class="dt-num" data-restarts={i.restarts}>
        {i.restarts}
      </td>
      <td class="dt-num" title="Patch batches waiting for the compositor">
        {i.surface ? i.surface.queued : '–'}
      </td>
      <td>
        {props.inspector ? (
          <Controls id={i.id} inspector={props.inspector} onError={props.onError} />
        ) : null}
      </td>
    </tr>
  );
}

/** How many members a pool row lists before "+N more". */
const POOL_PREVIEW = 8;

function PoolRow(props: { pool: InspectSnapshot['pools'][number] }) {
  const { pool: p } = props;
  const [all, setAll] = useState(false);
  const shown = all ? p.members : p.members.slice(0, POOL_PREVIEW);
  const rest = p.members.length - shown.length;
  return (
    <tr data-pool={p.name}>
      <td>
        <code>{p.name}</code>
      </td>
      <td class={p.running ? 'dt-state-running' : 'dt-state-failed'}>
        {p.running ? 'running' : 'stopped'}
      </td>
      <td class="dt-num">{p.members.length}</td>
      <td style="white-space:normal;">
        <div class="dt-chips">
          {shown.map((m) => (
            <span key={m} class="dt-chip">
              {m}
            </span>
          ))}
          {p.members.length > POOL_PREVIEW ? (
            <button
              type="button"
              class="dt-more"
              data-pool-more={p.name}
              aria-expanded={all ? 'true' : 'false'}
              onClick={() => {
                setAll(!all);
              }}
            >
              {all ? 'Show fewer' : `+${rest} more`}
            </button>
          ) : null}
        </div>
        {p.warning === undefined ? null : <div class="dt-pool-note dt-warning">⚠ {p.warning}</div>}
      </td>
    </tr>
  );
}

function PoolsTable(props: { snap: InspectSnapshot }) {
  return (
    <table class="dt-table" data-view="pools">
      <thead>
        <tr>
          <th>Pool</th>
          <th>Worker</th>
          <th class="dt-num">Isolates</th>
          <th>Members</th>
        </tr>
      </thead>
      <tbody>
        {props.snap.pools.map((p) => (
          <PoolRow key={p.name} pool={p} />
        ))}
      </tbody>
    </table>
  );
}

export type IsolatesSub = 'isolates' | 'pools';

export function IsolatesView(props: { snap: InspectSnapshot; sub: IsolatesSub }): JSX.Element {
  const ctx = useIsolate();
  const [error, setError] = useState<string | undefined>(undefined);
  const { snap, sub } = props;
  if (sub === 'pools') {
    return (
      <div class="dt-view" data-view="isolates">
        <PoolsTable snap={snap} />
      </div>
    );
  }
  return (
    <div class="dt-view" data-view="isolates">
      <p data-isoloop-devtools-summary="" class="dt-muted" style="margin:0 0 4px;">
        {snap.isolates.length} isolates · bus {snap.bus.state}
      </p>
      <table class="dt-table">
        <thead>
          <tr>
            <th>Isolate</th>
            <th>State</th>
            <th class="dt-num">Lag</th>
            <th class="dt-num">Busy</th>
            <th class="dt-num">Memory</th>
            <th class="dt-num">Restarts</th>
            <th class="dt-num">Queue</th>
            <th class="dt-center">Actions</th>
          </tr>
        </thead>
        <tbody>
          {snap.isolates.map((i) => (
            <IsolateRow
              key={i.id}
              isolate={i}
              self={i.id === ctx.id}
              now={snap.at}
              inspector={ctx.inspector}
              onError={setError}
            />
          ))}
        </tbody>
      </table>
      {error === undefined ? null : (
        <p class="dt-status" role="status" data-isoloop-devtools-status="">
          {error}
        </p>
      )}
    </div>
  );
}
