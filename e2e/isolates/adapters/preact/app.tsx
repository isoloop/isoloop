/*
 * The adapter conformance fixture for Preact (M3a task 13), built once per
 * major by e2e/build-adapters.ts. Same behaviour as ../react/app.tsx:
 *
 * - `.count` is the last value on `notes.v1`, read from `earliest`, so a
 *   restarted isolate replays it; `.inc` publishes the next one. `.mirror`
 *   reads the same topic in a second component until `.unmirror` unmounts it.
 * - `.field` is a controlled input; `.echo` shows it upper-cased.
 * - `.crash` throws from a handler; `.go` navigates to `/next`; `.path` shows the route.
 */
import { defineIsolate, useHost, usePublish, useRoute, useTopic, useWatch } from '@isoloop/preact';
import type { TopicRef } from '@isoloop/protocol';
import { useEffect, useRef, useState } from 'preact/hooks';
import pkg from 'preact/package.json';

const notes: TopicRef<string> = { name: 'notes.v1', schema: { '~standard': {} } };
const feed: TopicRef<number> = { name: 'feed.v1', schema: { '~standard': {} } };

// `useTopic` on its default `from`.
function Newest() {
  return <p class="newest">{useTopic(feed) ?? 'none'}</p>;
}

// A second reader of the same topic (#410): both update, and `.unmirror`
// unmounts it while `.count` keeps updating.
function Mirror() {
  const last = useTopic(notes, { from: 'earliest' });
  return <p class="mirror">{last ?? '0'}</p>;
}

// Watchers (M8 Watchers W1): two components watch `notes.v1`, one for the
// records with no key and one for every key; `.key-a` watches key `a`, which
// only `.mark` publishes to.
function Watched() {
  const none = useWatch(notes, { key: null });
  const a = useWatch(notes, { key: 'a' });
  return (
    <>
      <p class="watched">{none ?? 'none'}</p>
      <p class="key-a">{a ?? 'none'}</p>
    </>
  );
}

// Pacing (web#352): watches key `p` and counts the new values it renders, so
// a burst of records on `p` shows how many views reached the component. (Its
// parent re-renders on every record through useTopic, so renders alone don't.)
// `useWatch` settles a view on its own thread's frames, so it also counts the
// worker's frames from its first value to its newest.
function Paced() {
  const v = useWatch(notes, { key: 'p' });
  const last = useRef<string | undefined>(undefined);
  const renders = useRef(0);
  const frames = useRef(0);
  /** Worker frames at the first value and at the newest. */
  const span = useRef<{ first: number; last: number } | undefined>(undefined);
  useEffect(() => {
    let id = requestAnimationFrame(function tick() {
      frames.current += 1;
      id = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(id);
  }, []);
  if (v !== last.current) {
    last.current = v;
    renders.current += 1;
    if (v !== undefined) {
      span.current ??= { first: frames.current, last: frames.current };
      span.current.last = frames.current;
    }
  }
  return (
    <p
      class="paced"
      data-renders={renders.current}
      data-frames={span.current ? span.current.last - span.current.first : 0}
    >
      {v ?? 'none'}
    </p>
  );
}

function WatchedAll() {
  const view = useWatch(notes);
  return <p class="watched-all">{[...view].map(([k, v]) => `${k ?? '-'}=${v}`).join(',')}</p>;
}

function App() {
  const last = useTopic(notes, { from: 'earliest' });
  const publish = usePublish(notes);
  const route = useRoute();
  const host = useHost();
  const [text, setText] = useState('');
  const [mirror, setMirror] = useState(true);
  const count = Number(last ?? '0');
  // The next value counts from what this isolate already sent, not only from
  // what it has rendered: two clicks before the first record comes back from
  // the bus would otherwise both publish count + 1.
  const sent = useRef(0);
  const inc = () => {
    sent.current = Math.max(sent.current, count) + 1;
    void publish(String(sent.current));
  };
  return (
    <div>
      <p class="fw">{`preact ${pkg.version}`}</p>
      <p class="count">{count}</p>
      {mirror ? <Mirror /> : null}
      <button class="unmirror" onClick={() => setMirror(false)}>
        unmirror
      </button>
      <Watched />
      <WatchedAll />
      <Paced />
      <Newest />
      <button class="mark" onClick={() => void publish(String(count), { key: 'a' })}>
        mark
      </button>
      <button class="inc" onClick={inc}>
        +1
      </button>
      <input class="field" value={text} onInput={(e) => setText(e.currentTarget.value)} />
      <p class="echo">{text.toUpperCase()}</p>
      <button
        class="crash"
        onClick={() => {
          throw new Error('adapter fixture crash');
        }}
      >
        crash
      </button>
      <button class="go" onClick={() => void host.navigate('/next')}>
        go
      </button>
      <p class="path">{route?.path ?? '…'}</p>
    </div>
  );
}

export default defineIsolate(App);
