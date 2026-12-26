import { connect } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { until } from '../__fixtures__/until';
import { listenWs, type WsConnection } from './websocket';

const FIN = 0x80;

/** A client's frame: `b0` is FIN and the opcode; masked with zeros, up to 125 bytes. */
const clientFrame = (b0: number, payload: Buffer): Buffer =>
  Buffer.concat([Buffer.from([b0, 0x80 | payload.length]), Buffer.alloc(4), payload]);

/**
 * A server and one connection to it over a plain socket, which can do what a
 * WebSocket client doesn't let a test do: stop reading, choose the fragments,
 * and keep its side open after the close frame. `socket` is the server's end.
 */
async function rawPeer() {
  const messages: string[] = [];
  const closes: number[] = [];
  let connection: WsConnection | undefined;
  const server = await listenWs({
    host: '127.0.0.1',
    port: 0,
    accept: () => true,
    onConnection: (c) => {
      connection = c;
      c.onMessage = (text) => messages.push(text);
      c.onClose = (code) => closes.push(code);
    },
  });
  const peer = connect({ host: '127.0.0.1', port: server.port, allowHalfOpen: true });
  peer.on('error', () => {});
  const upgraded = new Promise((r) => peer.once('data', r));
  peer.write(
    'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
  );
  await upgraded;
  if (connection === undefined) throw new Error('no connection');
  return { server, peer, connection, socket: connection.request.socket, messages, closes };
}

describe('websocket server', () => {
  it("speaks to Node's WebSocket client: text both ways, big and fragmented-size messages, close codes", async () => {
    const server = await listenWs({
      host: '127.0.0.1',
      port: 0,
      accept: () => true,
      onConnection: (c) => {
        c.onMessage = (text) => (text === 'bye' ? c.close(4401, 'nope') : c.send(text));
      },
    });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const got: string[] = [];
    let code: number | undefined;
    ws.addEventListener('message', (e) => got.push(String(e.data)));
    ws.addEventListener('close', (e) => (code = e.code));
    await until(() => ws.readyState === WebSocket.OPEN);
    const big = 'x'.repeat(70_000);
    const mid = 'ü'.repeat(200);
    ws.send('hello');
    ws.send(mid);
    ws.send(big);
    await until(() => got.length === 3);
    expect(got).toEqual(['hello', mid, big]);
    ws.send('bye');
    await until(() => code !== undefined);
    expect(code).toBe(4401);
    await server.close();
  });

  it('refuses a request the accept hook rejects, with its status', async () => {
    const server = await listenWs({
      host: '127.0.0.1',
      port: 0,
      accept: () => 403,
      onConnection: () => {},
    });
    const res = await fetch(`http://127.0.0.1:${server.port}`, {
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      },
    }).catch(() => undefined);
    // fetch may refuse the upgrade itself; either way no WebSocket opens.
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    let failed = false;
    ws.addEventListener('error', () => (failed = true));
    await until(() => failed);
    expect(res?.status ?? 403).not.toBe(101);
    await server.close();
  });

  it('stops reading while one pong waits for the peer, then sends every one in order', async () => {
    const { server, peer, socket } = await rawPeer();
    peer.pause();
    const PONG_BYTES = 2 + 125;
    let sent = 0;
    const ping = (count: number): void => {
      const frames = Array.from({ length: count }, () => {
        const id = Buffer.alloc(125);
        id.writeUInt32BE(sent++);
        return clientFrame(FIN | 9, id);
      });
      peer.write(Buffer.concat(frames));
    };
    await until(() => {
      if (!socket.isPaused()) ping(1_000);
      return socket.isPaused();
    }, 10_000);
    ping(20_000);
    await new Promise((r) => setTimeout(r, 100));
    expect(socket.isPaused()).toBe(true);
    // One pong at most, however many pings had been read when it paused.
    expect(socket.writableLength).toBeLessThanOrEqual(PONG_BYTES);

    let rest: Buffer = Buffer.alloc(0);
    let pongs = 0;
    let inOrder = true;
    peer.on('data', (d: Buffer) => {
      rest = Buffer.concat([rest, d]);
      let at = 0;
      for (; rest.length - at >= PONG_BYTES; at += PONG_BYTES) {
        if (rest[at] !== (FIN | 10) || rest.readUInt32BE(at + 2) !== pongs) inOrder = false;
        pongs++;
      }
      rest = rest.subarray(at);
    });
    peer.resume();
    await until(() => pongs === sent, 10_000);
    expect(inOrder).toBe(true);
    expect(socket.isPaused()).toBe(false);
    peer.destroy();
    await server.close();
  }, 25_000);

  it('handles what came behind a ping once the pong is sent', async () => {
    const { server, peer, socket, messages } = await rawPeer();
    // The socket says it holds the pong back; it still sends it, and says so later.
    const held = vi.spyOn(socket, 'writableLength', 'get').mockReturnValueOnce(1);
    const pause = vi.spyOn(socket, 'pause');
    peer.write(
      Buffer.concat([
        clientFrame(FIN | 9, Buffer.alloc(0)),
        clientFrame(FIN | 1, Buffer.from('behind')),
      ]),
    );
    await until(() => messages.length === 1);
    expect(messages).toEqual(['behind']);
    expect(pause).toHaveBeenCalledTimes(1);
    held.mockRestore();
    peer.destroy();
    await server.close();
  });

  it('takes a message of 16 MB right after another one', async () => {
    const { server, peer, messages } = await rawPeer();
    const size = 16 * 1024 * 1024;
    peer.write(clientFrame(FIN | 1, Buffer.from('a')));
    peer.write(Buffer.from([FIN | 1, 0xff, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]));
    peer.write(Buffer.alloc(size, 'b'));
    await until(() => messages.length === 2, 10_000);
    expect(messages.map((m) => m.length)).toEqual([1, size]);
    peer.destroy();
    await server.close();
  }, 15_000);

  it('takes a message in 4,096 fragments, and closes with 1009 on one more', async () => {
    const { server, peer, messages } = await rawPeer();
    const received: Buffer[] = [];
    peer.on('data', (d: Buffer) => received.push(d));
    const more = clientFrame(0, Buffer.alloc(0));
    const first = clientFrame(1, Buffer.from('hi'));
    const fragments = (count: number): Buffer =>
      Buffer.concat([first, ...Array.from({ length: count - 1 }, () => more)]);
    peer.write(fragments(4_095));
    peer.write(clientFrame(FIN, Buffer.from('!')));
    await until(() => messages.length === 1);
    expect(messages).toEqual(['hi!']);
    peer.write(fragments(4_097));
    await until(() => Buffer.concat(received).length >= 4);
    const close = Buffer.concat(received);
    expect(close[0]).toBe(FIN | 8);
    expect(close.readUInt16BE(2)).toBe(1009);
    expect(messages).toHaveLength(1);
    peer.destroy();
    await server.close();
  });

  it('keeps only the bytes of each fragment, whatever comes between them', async () => {
    const { server, peer, messages } = await rawPeer();
    const pong = clientFrame(FIN | 10, Buffer.alloc(125));
    const between = Buffer.concat(Array.from({ length: 40 }, () => pong));
    const more = clientFrame(0, Buffer.from('b'));
    const frames = Buffer.concat([
      clientFrame(1, Buffer.from('a')),
      ...Array.from({ length: 98 }, () => [between, more]).flat(),
      clientFrame(FIN, Buffer.from('c')),
    ]);
    const concat = vi.spyOn(Buffer, 'concat');
    try {
      peer.write(frames);
      await until(() => messages.length === 1);
      const joined = concat.mock.calls.map(([list]) => list).find((list) => list.length === 100);
      expect(joined?.map((fragment) => fragment.buffer.byteLength)).toEqual(
        Array.from({ length: 100 }, () => 1),
      );
    } finally {
      concat.mockRestore();
    }
    expect(messages).toEqual([`a${'b'.repeat(98)}c`]);
    peer.destroy();
    await server.close();
  });

  it('writes frames that hold only their own bytes', async () => {
    const { server, peer, socket, connection } = await rawPeer();
    const write = vi.spyOn(socket, 'write');
    let bytes = 0;
    peer.on('data', (d: Buffer) => (bytes += d.length));
    connection.send('hi');
    connection.send('x'.repeat(200));
    connection.send('x'.repeat(70_000));
    peer.write(clientFrame(FIN | 9, Buffer.alloc(0)));
    peer.write(clientFrame(FIN | 8, Buffer.alloc(0)));
    await until(() => peer.readableEnded);
    const sizes = [2 + 2, 4 + 200, 10 + 70_000, 2, 2];
    expect(bytes).toBe(sizes.reduce((a, b) => a + b));
    const held = write.mock.calls.map(([frame]) =>
      Buffer.isBuffer(frame) ? frame.buffer.byteLength : undefined,
    );
    expect(held).toEqual(sizes);
    peer.destroy();
    await server.close();
  });

  it('keeps the start of a frame without the chunk it came in', async () => {
    const { server, peer, socket, messages } = await rawPeer();
    const next = clientFrame(FIN | 1, Buffer.from('next'));
    const filler = clientFrame(FIN | 10, Buffer.alloc(125));
    const chunk = Buffer.concat([
      ...Array.from({ length: 200 }, () => filler),
      next.subarray(0, 3),
    ]);
    const concat = vi.spyOn(Buffer, 'concat');
    try {
      const before = socket.bytesRead;
      peer.write(chunk);
      await until(() => socket.bytesRead === before + chunk.length);
      peer.write(next.subarray(3));
      await until(() => messages.length === 1);
      const kept = concat.mock.calls.map(([list]) => list[0]).find((b) => b?.length === 3);
      expect(kept?.buffer.byteLength).toBe(3);
    } finally {
      concat.mockRestore();
    }
    expect(messages).toEqual(['next']);
    peer.destroy();
    await server.close();
  });

  it.each([
    [
      'a fragment that takes the message over 16 MB',
      1009,
      // One byte is queued, and this one declares 16 MB.
      Buffer.from([0, 0xff, 0, 0, 0, 0, 1, 0, 0, 0]),
    ],
    ['a ping of more than 125 bytes', 1002, Buffer.from([FIN | 9, 0xfe, 0, 126])],
  ])('refuses %s from its header alone', async (_, code, header) => {
    const { server, peer, closes } = await rawPeer();
    const received: Buffer[] = [];
    peer.on('data', (d: Buffer) => received.push(d));
    peer.write(clientFrame(1, Buffer.from('a')));
    peer.write(header);
    await until(() => peer.readableEnded);
    const close = Buffer.concat(received);
    expect(close[0]).toBe(FIN | 8);
    expect(close.readUInt16BE(2)).toBe(code);
    peer.destroy();
    await server.close();
    expect(closes).toEqual([code]);
  });

  it.each([
    ["the peer's close frame", clientFrame(FIN | 8, Buffer.alloc(0))],
    ['a frame it refuses', clientFrame(FIN | 2, Buffer.alloc(0))],
  ])('reads no message after %s, in the same chunk or a later one', async (_, last) => {
    const { server, peer, socket, messages } = await rawPeer();
    const decode = vi.spyOn(TextDecoder.prototype, 'decode');
    try {
      peer.resume();
      peer.write(clientFrame(FIN | 1, Buffer.from('before')));
      peer.write(Buffer.concat([last, clientFrame(FIN | 1, Buffer.from('same chunk'))]));
      await until(() => peer.readableEnded);
      peer.write(clientFrame(FIN | 1, Buffer.from('later')));
      await until(() => socket.bytesRead === peer.bytesWritten);
      expect(decode).toHaveBeenCalledTimes(1);
    } finally {
      decode.mockRestore();
    }
    expect(messages).toEqual(['before']);
    peer.destroy();
    await server.close();
  });

  it('waits for a closing peer with one timer, also once the peer answers', async () => {
    const { server, peer } = await rawPeer();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      peer.once('data', () => peer.end(clientFrame(FIN | 8, Buffer.alloc(0))));
      await server.close();
      expect(timers.mock.calls.filter(([, ms]) => ms === 1_000)).toHaveLength(1);
    } finally {
      timers.mockRestore();
    }
  });

  it('close() resolves when a peer sent its close frame but keeps the socket open', async () => {
    const { server, peer, closes } = await rawPeer();
    peer.resume();
    const code = Buffer.alloc(2);
    code.writeUInt16BE(1000);
    peer.write(clientFrame(FIN | 8, code));
    await until(() => peer.readableEnded);
    expect(peer.writable).toBe(true);
    await server.close();
    expect(closes).toEqual([1000]);
    peer.destroy();
  });
});
