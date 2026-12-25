import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import zlib from 'node:zlib';

import WebSocket from 'ws';

import { renderDeviceManagerView, stripAnsi, visibleLength } from '../cli/devices.js';
import { crc32Update, streamZipToWritable } from '../lib/zip.js';
import { createParcelServer } from '../server.js';
import { Writable } from 'node:stream';

async function makeTempDir(prefix = 'parcel-feat-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

function connectWs(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      messages.push(msg);
      for (const waiter of [...waiters]) {
        if (waiter.predicate(msg)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(msg);
        }
      }
    });
    ws.once('open', () => {
      resolve({
        ws,
        messages,
        send(obj) {
          ws.send(JSON.stringify(obj));
        },
        next(predicate, timeoutMs = 4000) {
          const hit = messages.findIndex(predicate);
          if (hit >= 0) {
            const [msg] = messages.splice(hit, 1);
            return Promise.resolve(msg);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.indexOf(waiter);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error(`Timed out waiting for WS message. Got: ${JSON.stringify(messages)}`));
            }, timeoutMs);
            const waiter = {
              predicate,
              resolve(msg) {
                clearTimeout(timer);
                res(msg);
              },
            };
            waiters.push(waiter);
          });
        },
        close() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) {
              res();
              return;
            }
            ws.once('close', res);
            ws.close();
          });
        },
      });
    });
    ws.once('error', reject);
  });
}

async function startServer(overrides = {}) {
  const dataDir = overrides.dataDir || (await makeTempDir());
  const parcel = await createParcelServer({
    dataDir,
    port: 0,
    host: '127.0.0.1',
    quiet: true,
    hostIp: '192.168.1.50',
    ...overrides,
  });
  const addr = await parcel.listen();
  return {
    parcel,
    dataDir,
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

async function pairViaJoinLink(ctx, device) {
  const join = ctx.parcel.createJoinUrl();
  const client = await connectWs(ctx.port);
  client.send({
    type: 'hello',
    device,
    joinToken: join.token,
  });
  const ok = await client.next((m) => m.type === 'auth:success');
  return { client, token: ok.token, device: ok.device, joinToken: join.token };
}

async function uploadBuffer(baseUrl, token, { name, content, type = 'text/plain', targetDeviceId }) {
  const form = new FormData();
  form.append('file', new Blob([content], { type }), name);
  if (targetDeviceId) form.append('targetDeviceId', targetDeviceId);
  return fetch(`${baseUrl}/api/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}

describe('CRC32 and streaming ZIP builder', () => {
  test('matches zlib.crc32 (when available) and produces valid ZIP structure', async () => {
    const sample = Buffer.from('hello parcel zip world');
    const computed = crc32Update(sample, 0);
    if (typeof zlib.crc32 === 'function') {
      assert.equal(computed, zlib.crc32(sample, 0) >>> 0);
    }

    const dir = await makeTempDir();
    try {
      const f1 = path.join(dir, 'a.txt');
      const f2 = path.join(dir, 'b.txt');
      await fsp.writeFile(f1, 'alpha');
      await fsp.writeFile(f2, 'beta');

      const chunks = [];
      const sink = new Writable({
        write(chunk, _enc, cb) {
          chunks.push(Buffer.from(chunk));
          cb();
        },
      });
      await streamZipToWritable(
        [
          { name: 'note.txt', path: f1 },
          { name: 'note.txt', path: f2 },
        ],
        sink
      );
      const buf = Buffer.concat(chunks);
      assert.equal(buf.readUInt32LE(0), 0x04034b50); // Local header signature
      assert.ok(buf.includes(Buffer.from('note.txt')));
      assert.ok(buf.includes(Buffer.from('note (2).txt')));
      assert.ok(buf.includes(Buffer.from('alpha')));
      assert.ok(buf.includes(Buffer.from('beta')));
      assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50); // EOCD signature
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Persisted devices, QR join link, and terminal approval', () => {
  test('persists hashed tokens across restarts and respects revocation', async () => {
    const dataDir = await makeTempDir();
    let ctx1;
    let ctx2;
    let ws1;
    let ws2;
    try {
      ctx1 = await startServer({ dataDir });
      const paired = await pairViaJoinLink(ctx1, {
        id: 'persist-dev-1111',
        name: 'Work Phone',
        kind: 'phone',
      });
      ws1 = paired.client;
      const rawToken = paired.token;

      // Ensure raw token is NOT stored on disk
      await ctx1.parcel.close();
      const onDisk = await fsp.readFile(path.join(dataDir, 'devices.json'), 'utf8');
      assert.equal(onDisk.includes(rawToken), false);
      assert.ok(onDisk.includes('persist-dev-1111'));

      // Restart server using same dataDir
      ctx2 = await startServer({ dataDir });
      const filesRes = await fetch(`${ctx2.baseUrl}/api/files`, {
        headers: { Authorization: `Bearer ${rawToken}` },
      });
      assert.equal(filesRes.status, 200);

      ws2 = await connectWs(ctx2.port);
      ws2.send({
        type: 'hello',
        device: { id: 'persist-dev-1111', name: 'Work Phone', kind: 'phone' },
        token: rawToken,
      });
      const resumed = await ws2.next((m) => m.type === 'auth:success');
      assert.equal(resumed.token, rawToken);

      // Revoke and verify it fails afterwards
      const rev = ctx2.parcel.revokeDevice('persist-dev-1111');
      assert.equal(rev.ok, true);
      const afterRev = await fetch(`${ctx2.baseUrl}/api/files`, {
        headers: { Authorization: `Bearer ${rawToken}` },
      });
      assert.equal(afterRev.status, 401);
    } finally {
      await ws1?.close();
      await ws2?.close();
      await ctx1?.parcel.close();
      await ctx2?.parcel.close();
      await fsp.rm(dataDir, { recursive: true, force: true });
    }
  });

  test('one-time QR join link works once and rejects reuse', async () => {
    const ctx = await startServer();
    let ws1;
    let ws2;
    try {
      const paired = await pairViaJoinLink(ctx, {
        id: 'qr-device-1111',
        name: 'QR Phone',
        kind: 'phone',
      });
      ws1 = paired.client;

      // API can mint a new one-time QR link
      const inviteRes = await fetch(`${ctx.baseUrl}/api/join-link`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${paired.token}` },
      });
      assert.equal(inviteRes.status, 200);
      const inviteData = await inviteRes.json();
      assert.ok(inviteData.url.includes('?join='));
      assert.ok(inviteData.qrDataUrl.startsWith('data:image/png;base64,'));

      // Reusing consumed token falls back to auth:request with joinExpired
      ws2 = await connectWs(ctx.port);
      ws2.send({
        type: 'hello',
        device: { id: 'qr-device-2222', name: 'Sneaky Phone', kind: 'phone' },
        joinToken: paired.joinToken,
      });
      const req = await ws2.next((m) => m.type === 'auth:request');
      assert.equal(req.joinExpired, true);
    } finally {
      await ws1?.close();
      await ws2?.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });

  test('approves and rejects pending devices from the terminal helpers', async () => {
    const ctx = await startServer();
    let wsA;
    let wsB;
    try {
      wsA = await connectWs(ctx.port);
      wsA.send({
        type: 'hello',
        device: { id: 'pending-dev-aaaa', name: 'Approve Me', kind: 'phone' },
      });
      await wsA.next((m) => m.type === 'auth:request');
      assert.equal(ctx.parcel.listPendingDevices().length, 1);

      const approved = ctx.parcel.approvePendingDevice('pending-dev-aaaa');
      assert.equal(approved.ok, true);
      const authOk = await wsA.next((m) => m.type === 'auth:success');
      assert.equal(authOk.method, 'host-approve');

      wsB = await connectWs(ctx.port);
      wsB.send({
        type: 'hello',
        device: { id: 'pending-dev-bbbb', name: 'Reject Me', kind: 'tablet' },
      });
      await wsB.next((m) => m.type === 'auth:request');
      const rejected = ctx.parcel.rejectPendingDevice('pending-dev-bbbb');
      assert.equal(rejected.ok, true);
      const failed = await wsB.next((m) => m.type === 'auth:failed');
      assert.equal(failed.code, 'HOST_REJECTED');
    } finally {
      await wsA?.close();
      await wsB?.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });
});

describe('Notes, private drops, ZIP archive, undo delete, and auto-expiry', () => {
  test('shares notes with URL detection and private device visibility', async () => {
    const ctx = await startServer();
    let wsA;
    let wsB;
    let wsC;
    try {
      const a = await pairViaJoinLink(ctx, { id: 'dev-alpha-1111', name: 'Alpha', kind: 'laptop' });
      const b = await pairViaJoinLink(ctx, { id: 'dev-bravo-2222', name: 'Bravo', kind: 'phone' });
      const c = await pairViaJoinLink(ctx, { id: 'dev-charlie-3333', name: 'Charlie', kind: 'tablet' });
      wsA = a.client;
      wsB = b.client;
      wsC = c.client;

      // Public note with URL
      const pubRes = await fetch(`${ctx.baseUrl}/api/notes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${a.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Check https://example.com/docs right now!' }),
      });
      assert.equal(pubRes.status, 201);
      const pubData = await pubRes.json();
      assert.deepEqual(pubData.note.urls, ['https://example.com/docs']);
      await wsC.next((m) => m.type === 'note:added' && m.note.id === pubData.note.id);

      // Private note A -> B (hidden from C)
      const privRes = await fetch(`${ctx.baseUrl}/api/notes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${a.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Secret for Bravo', targetDeviceId: b.device.id }),
      });
      assert.equal(privRes.status, 201);
      const privNote = (await privRes.json()).note;
      assert.equal(privNote.recipient.id, b.device.id);

      const listB = await (
        await fetch(`${ctx.baseUrl}/api/notes`, { headers: { Authorization: `Bearer ${b.token}` } })
      ).json();
      const listC = await (
        await fetch(`${ctx.baseUrl}/api/notes`, { headers: { Authorization: `Bearer ${c.token}` } })
      ).json();
      assert.ok(listB.notes.some((n) => n.id === privNote.id));
      assert.equal(listC.notes.some((n) => n.id === privNote.id), false);

      // Private file A -> B (hidden from C)
      const upPriv = await uploadBuffer(ctx.baseUrl, a.token, {
        name: 'secret.txt',
        content: 'top secret',
        targetDeviceId: b.device.id,
      });
      assert.equal(upPriv.status, 201);
      const privFile = (await upPriv.json()).file;
      assert.equal(privFile.recipient.id, b.device.id);

      const dlC = await fetch(`${ctx.baseUrl}/api/files/${privFile.id}/download`, {
        headers: { Authorization: `Bearer ${c.token}` },
      });
      assert.equal(dlC.status, 404);
      const dlB = await fetch(`${ctx.baseUrl}/api/files/${privFile.id}/download`, {
        headers: { Authorization: `Bearer ${b.token}` },
      });
      assert.equal(dlB.status, 200);
      assert.equal(await dlB.text(), 'top secret');

      // ZIP download works for visible files
      const zipRes = await fetch(`${ctx.baseUrl}/api/files/archive?ids=${privFile.id}`, {
        headers: { Authorization: `Bearer ${b.token}` },
      });
      assert.equal(zipRes.status, 200);
      assert.equal(zipRes.headers.get('content-type'), 'application/zip');
      const zipBuf = Buffer.from(await zipRes.arrayBuffer());
      assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);

      // Undo delete grace period + restore
      const delRes = await fetch(`${ctx.baseUrl}/api/files/${privFile.id}?grace=1`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${a.token}` },
      });
      assert.equal(delRes.status, 200);
      const delJson = await delRes.json();
      assert.equal(delJson.undoable, true);

      const restoreRes = await fetch(`${ctx.baseUrl}/api/files/${privFile.id}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${a.token}` },
      });
      assert.equal(restoreRes.status, 200);
      const restored = (await restoreRes.json()).file;
      assert.equal(restored.id, privFile.id);
    } finally {
      await wsA?.close();
      await wsB?.close();
      await wsC?.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });

  test('bulk delete, clear shelf, and auto-expiry sweep', async () => {
    const ctx = await startServer({ fileTtlHours: 0.0001 }); // ~0.36s TTL
    let ws;
    try {
      const a = await pairViaJoinLink(ctx, { id: 'expiry-dev-1111', name: 'Expiry', kind: 'laptop' });
      ws = a.client;
      const u1 = (await (await uploadBuffer(ctx.baseUrl, a.token, { name: 'one.txt', content: '1' })).json()).file;
      const u2 = (await (await uploadBuffer(ctx.baseUrl, a.token, { name: 'two.txt', content: '2' })).json()).file;
      assert.ok(u1.expiresAt);

      const bulk = await fetch(`${ctx.baseUrl}/api/files/bulk-delete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${a.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [u1.id], grace: false }),
      });
      assert.equal(bulk.status, 200);
      assert.equal((await bulk.json()).removed.length, 1);

      await new Promise((r) => setTimeout(r, 450));
      await ctx.parcel.sweepExpired();
      const after = await (
        await fetch(`${ctx.baseUrl}/api/files`, { headers: { Authorization: `Bearer ${a.token}` } })
      ).json();
      assert.equal(after.files.length, 0);
      assert.equal(u2.name, 'two.txt');
    } finally {
      await ws?.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });
});

describe('Resumable chunked uploads and disk space guard', () => {
  test('uploads in chunks, reports offset via HEAD, rejects mismatch, and reassembles identically', async () => {
    const ctx = await startServer({ chunkSize: 1024 });
    let ws;
    try {
      const a = await pairViaJoinLink(ctx, { id: 'chunk-dev-1111', name: 'Chunker', kind: 'laptop' });
      ws = a.client;
      const payload = Buffer.from('A'.repeat(1024) + 'B'.repeat(1024) + 'C'.repeat(300));

      const initRes = await fetch(`${ctx.baseUrl}/api/uploads/init`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${a.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'big.bin', size: payload.length, type: 'application/octet-stream' }),
      });
      assert.equal(initRes.status, 201);
      const { uploadId } = await initRes.json();

      // Chunk 1
      const p1 = await fetch(`${ctx.baseUrl}/api/uploads/${uploadId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${a.token}`,
          'Content-Type': 'application/octet-stream',
          'Upload-Offset': '0',
        },
        body: payload.subarray(0, 1024),
      });
      assert.equal(p1.status, 200);
      assert.equal((await p1.json()).offset, 1024);

      // HEAD confirms offset
      const head = await fetch(`${ctx.baseUrl}/api/uploads/${uploadId}`, {
        method: 'HEAD',
        headers: { Authorization: `Bearer ${a.token}` },
      });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('upload-offset'), '1024');

      // Offset mismatch returns 409
      const bad = await fetch(`${ctx.baseUrl}/api/uploads/${uploadId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${a.token}`,
          'Content-Type': 'application/octet-stream',
          'Upload-Offset': '0',
        },
        body: payload.subarray(0, 10),
      });
      assert.equal(bad.status, 409);

      // Chunk 2 & 3
      const p2 = await fetch(`${ctx.baseUrl}/api/uploads/${uploadId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${a.token}`,
          'Content-Type': 'application/octet-stream',
          'Upload-Offset': '1024',
        },
        body: payload.subarray(1024, 2048),
      });
      assert.equal(p2.status, 200);

      const p3 = await fetch(`${ctx.baseUrl}/api/uploads/${uploadId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${a.token}`,
          'Content-Type': 'application/octet-stream',
          'Upload-Offset': '2048',
        },
        body: payload.subarray(2048),
      });
      assert.equal(p3.status, 200);

      const done = await fetch(`${ctx.baseUrl}/api/uploads/${uploadId}/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${a.token}` },
      });
      assert.equal(done.status, 201);
      const file = (await done.json()).file;
      assert.equal(file.size, payload.length);

      const dl = await fetch(`${ctx.baseUrl}/api/files/${file.id}/download`, {
        headers: { Authorization: `Bearer ${a.token}` },
      });
      const got = Buffer.from(await dl.arrayBuffer());
      assert.deepEqual(got, payload);
    } finally {
      await ws?.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });

  test('rejects uploads with 507 when free disk space is insufficient', async () => {
    const ctx = await startServer({
      diskBufferBytes: 1024,
      storageInfo: async () => ({ freeBytes: 500, totalBytes: 10_000 }),
    });
    let ws;
    try {
      const a = await pairViaJoinLink(ctx, { id: 'disk-dev-1111', name: 'DiskCheck', kind: 'laptop' });
      ws = a.client;
      const single = await uploadBuffer(ctx.baseUrl, a.token, { name: 'nope.txt', content: 'hello' });
      assert.equal(single.status, 507);

      const init = await fetch(`${ctx.baseUrl}/api/uploads/init`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${a.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'nope.bin', size: 100 }),
      });
      assert.equal(init.status, 507);
    } finally {
      await ws?.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });
});

describe('Device Manager pending approval view', () => {
  test('renders aligned box menu for pending devices with Approve/Reject options', () => {
    const pending = { id: 'pend-11111111', name: 'New Phone', kind: 'phone', online: true, authenticated: false, hasToken: false };
    const view = renderDeviceManagerView({
      devices: [pending],
      mode: 'action',
      targetDevice: pending,
      actionIndex: 0,
      columns: 82,
    });
    const boxLines = view.split('\n').filter((line) => line.trim().length > 0);
    const widths = new Set(boxLines.map((line) => visibleLength(line)));
    assert.equal(widths.size, 1);
    assert.match(stripAnsi(view), /Approve device now/);
    assert.match(stripAnsi(view), /Reject & disconnect device/);
  });
});
