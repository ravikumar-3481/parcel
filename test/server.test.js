import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import WebSocket from 'ws';

import {
  cleanFilename,
  createParcelServer,
  listLanAddresses,
  pickPrimaryAddress,
} from '../server.js';

async function makeTempDir(prefix = 'parcel-test-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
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
  const address = await parcel.listen();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { parcel, dataDir, port: address.port, baseUrl };
}

function uploadFile(baseUrl, { name, type = 'application/octet-stream', content, device = {} }) {
  const form = new FormData();
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  form.append('file', blob, name);
  form.append('deviceId', device.id || 'device-aaaaaaaa');
  form.append('deviceName', device.name || 'Test laptop');
  form.append('deviceKind', device.kind || 'laptop');
  return fetch(`${baseUrl}/api/files`, { method: 'POST', body: form });
}

function connectWs(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString('utf8'));
      messages.push(message);
      for (const waiter of [...waiters]) {
        if (waiter.predicate(message)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(message);
        }
      }
    });
    ws.once('open', () =>
      resolve({
        ws,
        messages,
        send(payload) {
          ws.send(JSON.stringify(payload));
        },
        next(predicate, timeout = 3000) {
          const existing = messages.find(predicate);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const waiter = { predicate, resolve: res };
            waiter.timer = setTimeout(() => {
              waiters.splice(waiters.indexOf(waiter), 1);
              rej(new Error('Timed out waiting for WebSocket message'));
            }, timeout);
            waiters.push(waiter);
          });
        },
        close() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once('close', res);
            ws.close();
          });
        },
      })
    );
    ws.once('error', reject);
  });
}

/* -------------------------------------------------------------------------- */

describe('cleanFilename', () => {
  test('strips directory segments and control characters', () => {
    assert.equal(cleanFilename('C:\\Users\\me\\Desktop\\photo.jpg'), 'photo.jpg');
    assert.equal(cleanFilename('../../etc/passwd'), 'passwd');
    assert.equal(cleanFilename('bad\u0000na\u001fme.txt'), 'badname.txt');
  });

  test('falls back to a safe default and trims trailing dots/spaces', () => {
    assert.equal(cleanFilename(''), 'untitled');
    assert.equal(cleanFilename('...'), 'untitled');
    assert.equal(cleanFilename('report. . '), 'report');
  });

  test('keeps long extensions when shortening', () => {
    const long = `${'a'.repeat(300)}.jpeg`;
    const cleaned = cleanFilename(long);
    assert.equal(cleaned.length, 160);
    assert.ok(cleaned.endsWith('.jpeg'));
  });
});

describe('LAN address selection', () => {
  test('prefers physical 192.168 addresses over virtual adapters', () => {
    const interfaces = {
      'vEthernet (WSL)': [
        { address: '172.24.16.1', family: 'IPv4', internal: false, netmask: '255.255.240.0' },
      ],
      'VMware Network Adapter VMnet8': [
        { address: '192.168.220.1', family: 'IPv4', internal: false, netmask: '255.255.255.0' },
      ],
      'Wi-Fi': [{ address: '192.168.1.24', family: 'IPv4', internal: false, netmask: '255.255.255.0' }],
      'Loopback Pseudo-Interface 1': [
        { address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0' },
      ],
    };
    assert.equal(pickPrimaryAddress(interfaces), '192.168.1.24');
    const ranked = listLanAddresses(interfaces);
    assert.equal(ranked[0].address, '192.168.1.24');
    assert.equal(ranked[0].iface, 'Wi-Fi');
  });

  test('ignores internal and IPv6-only entries', () => {
    const interfaces = {
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      eth0: [{ address: 'fe80::1', family: 'IPv6', internal: false }],
    };
    assert.equal(pickPrimaryAddress(interfaces), null);
  });

  test('falls back to 10.x or 172.16-31 addresses', () => {
    const interfaces = {
      docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
      'Ethernet 2': [{ address: '10.0.0.42', family: 'IPv4', internal: false }],
    };
    assert.equal(pickPrimaryAddress(interfaces), '10.0.0.42');
  });
});

/* -------------------------------------------------------------------------- */

describe('Parcel server', () => {
  /** @type {Awaited<ReturnType<typeof startServer>>} */
  let ctx;

  before(async () => {
    ctx = await startServer();
  });

  after(async () => {
    await ctx.parcel.close();
    await fsp.rm(ctx.dataDir, { recursive: true, force: true });
  });

  test('GET /api/info reports join URL, QR code and limits', async () => {
    const response = await fetch(`${ctx.baseUrl}/api/info`);
    assert.equal(response.status, 200);
    const info = await response.json();
    assert.equal(info.name, 'Parcel');
    assert.equal(info.joinUrl, `http://192.168.1.50:${ctx.port}`);
    assert.equal(info.localUrl, `http://localhost:${ctx.port}`);
    assert.match(info.qrDataUrl, /^data:image\/png;base64,/);
    assert.ok(info.maxFileSize > 0);
    assert.ok(info.storage === null || typeof info.storage.freeBytes === 'number');
  });

  test('starts with an empty file list', async () => {
    const response = await fetch(`${ctx.baseUrl}/api/files`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { files: [], totalBytes: 0 });
  });

  test('rejects an upload with no file', async () => {
    const response = await fetch(`${ctx.baseUrl}/api/files`, { method: 'POST', body: new FormData() });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'NO_FILE');
  });

  test('uploads a file and returns metadata', async () => {
    const response = await uploadFile(ctx.baseUrl, {
      name: 'notes.txt',
      type: 'text/plain',
      content: 'hello from parcel',
      device: { id: 'laptop-11111111', name: 'Ravi’s laptop', kind: 'laptop' },
    });
    assert.equal(response.status, 201);
    const { file } = await response.json();
    assert.equal(file.name, 'notes.txt');
    assert.equal(file.size, 17);
    assert.equal(file.type, 'text/plain');
    assert.equal(file.preview, 'text');
    assert.match(file.id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(file.uploader, {
      id: 'laptop-11111111',
      name: 'Ravi’s laptop',
      kind: 'laptop',
    });
    assert.ok(!Number.isNaN(Date.parse(file.uploadedAt)));

    const listed = await (await fetch(`${ctx.baseUrl}/api/files`)).json();
    assert.equal(listed.files.length, 1);
    assert.equal(listed.files[0].id, file.id);
    assert.equal(listed.totalBytes, 17);

    const onDisk = await fsp.readFile(path.join(ctx.dataDir, 'files', file.id), 'utf8');
    assert.equal(onDisk, 'hello from parcel');
    const tmpLeftovers = await fsp.readdir(path.join(ctx.dataDir, 'tmp'));
    assert.deepEqual(tmpLeftovers, []);
  });

  test('dedupes display names with a numeric suffix', async () => {
    const first = await uploadFile(ctx.baseUrl, {
      name: 'Report.pdf',
      type: 'application/pdf',
      content: '%PDF-1.4 first',
    });
    const second = await uploadFile(ctx.baseUrl, {
      name: 'Report.pdf',
      type: 'application/pdf',
      content: '%PDF-1.4 second',
    });
    const third = await uploadFile(ctx.baseUrl, {
      name: 'report.pdf',
      type: 'application/pdf',
      content: '%PDF-1.4 third',
    });
    assert.equal((await first.json()).file.name, 'Report.pdf');
    assert.equal((await second.json()).file.name, 'Report (2).pdf');
    assert.equal((await third.json()).file.name, 'report (3).pdf');
  });

  test('infers MIME type from the filename when the client sends octet-stream', async () => {
    const response = await uploadFile(ctx.baseUrl, {
      name: 'cat.png',
      type: 'application/octet-stream',
      content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    const { file } = await response.json();
    assert.equal(file.type, 'image/png');
    assert.equal(file.preview, 'image');
  });

  test('downloads a file with attachment headers and intact bytes', async () => {
    const uploaded = await uploadFile(ctx.baseUrl, {
      name: 'résumé final.txt',
      type: 'text/plain',
      content: 'line one\nline two\n',
    });
    const { file } = await uploaded.json();

    const response = await fetch(`${ctx.baseUrl}/api/files/${file.id}/download`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
    const disposition = response.headers.get('content-disposition');
    assert.match(disposition, /^attachment; filename="r_sum_ final\.txt"/);
    assert.match(disposition, /filename\*=UTF-8''r%C3%A9sum%C3%A9%20final\.txt/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await response.text(), 'line one\nline two\n');
  });

  test('serves safe previews inline and refuses unsafe types', async () => {
    const textUpload = await uploadFile(ctx.baseUrl, {
      name: 'readme.md',
      type: 'text/markdown',
      content: '# Hello\n\nThis is **markdown**.',
    });
    const { file: textFile } = await textUpload.json();
    const raw = await fetch(`${ctx.baseUrl}/api/files/${textFile.id}/raw`);
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(raw.headers.get('content-disposition'), /^inline;/);
    assert.match(raw.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(raw.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    assert.equal(await raw.text(), '# Hello\n\nThis is **markdown**.');

    const range = await fetch(`${ctx.baseUrl}/api/files/${textFile.id}/raw`, {
      headers: { Range: 'bytes=0-6' },
    });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), '# Hello');

    const htmlUpload = await uploadFile(ctx.baseUrl, {
      name: 'evil.html',
      type: 'text/html',
      content: '<script>alert(1)</script>',
    });
    const { file: htmlFile } = await htmlUpload.json();
    assert.equal(htmlFile.preview, null);
    const blocked = await fetch(`${ctx.baseUrl}/api/files/${htmlFile.id}/raw`);
    assert.equal(blocked.status, 415);

    const zipUpload = await uploadFile(ctx.baseUrl, {
      name: 'bundle.zip',
      type: 'application/zip',
      content: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    });
    const { file: zipFile } = await zipUpload.json();
    assert.equal(zipFile.preview, null);
    assert.equal((await fetch(`${ctx.baseUrl}/api/files/${zipFile.id}/raw`)).status, 415);
    const zipDownload = await fetch(`${ctx.baseUrl}/api/files/${zipFile.id}/download`);
    assert.equal(zipDownload.status, 200);
    assert.equal(Number(zipDownload.headers.get('content-length')), 4);
  });

  test('returns 404 JSON for unknown files', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    const download = await fetch(`${ctx.baseUrl}/api/files/${missing}/download`);
    assert.equal(download.status, 404);
    assert.match(download.headers.get('content-type'), /application\/json/);
    const remove = await fetch(`${ctx.baseUrl}/api/files/${missing}`, { method: 'DELETE' });
    assert.equal(remove.status, 404);
    const unknownApi = await fetch(`${ctx.baseUrl}/api/nope`);
    assert.equal(unknownApi.status, 404);
    assert.ok((await unknownApi.json()).error);
  });

  test('deletes a file from the list and the disk', async () => {
    const upload = await uploadFile(ctx.baseUrl, {
      name: 'temporary.txt',
      type: 'text/plain',
      content: 'delete me',
    });
    const { file } = await upload.json();
    const response = await fetch(`${ctx.baseUrl}/api/files/${file.id}`, { method: 'DELETE' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, id: file.id });
    await assert.rejects(fsp.access(path.join(ctx.dataDir, 'files', file.id)));
    const listed = await (await fetch(`${ctx.baseUrl}/api/files`)).json();
    assert.ok(!listed.files.some((item) => item.id === file.id));
  });

  test('serves the app shell with security headers and SPA-style 404', async () => {
    const page = await fetch(`${ctx.baseUrl}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const csp = page.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(page.headers.get('x-powered-by'), null);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    const html = await page.text();
    assert.match(html, /Parcel/);

    const deepLink = await fetch(`${ctx.baseUrl}/some/unknown/path`, {
      headers: { Accept: 'text/html' },
    });
    assert.equal(deepLink.status, 404);
    assert.match(await deepLink.text(), /<!doctype html>/i);

    const manifest = await fetch(`${ctx.baseUrl}/manifest.webmanifest`);
    assert.equal(manifest.status, 200);
    assert.equal((await manifest.json()).short_name, 'Parcel');
  });
});

/* -------------------------------------------------------------------------- */

describe('Upload limits, persistence and real-time events', () => {
  test('rejects oversized and multi-file uploads', async () => {
    const ctx = await startServer({ maxFileSize: 64 });
    try {
      const tooBig = await uploadFile(ctx.baseUrl, {
        name: 'big.bin',
        type: 'application/octet-stream',
        content: new Uint8Array(200),
      });
      assert.equal(tooBig.status, 413);
      const tooBigBody = await tooBig.json();
      assert.equal(tooBigBody.code, 'FILE_TOO_LARGE');
      assert.match(tooBigBody.error, /64 B/);

      const form = new FormData();
      form.append('file', new Blob(['a']), 'a.txt');
      form.append('file', new Blob(['b']), 'b.txt');
      const twoFiles = await fetch(`${ctx.baseUrl}/api/files`, { method: 'POST', body: form });
      assert.equal(twoFiles.status, 400);
      assert.equal((await twoFiles.json()).code, 'ONE_FILE');

      const listed = await (await fetch(`${ctx.baseUrl}/api/files`)).json();
      assert.equal(listed.files.length, 0);
      assert.deepEqual(await fsp.readdir(path.join(ctx.dataDir, 'tmp')), []);
    } finally {
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });

  test('remembers files across restarts', async () => {
    const dataDir = await makeTempDir();
    let ctx = await startServer({ dataDir });
    let keptId;
    try {
      const upload = await uploadFile(ctx.baseUrl, {
        name: 'keep.txt',
        type: 'text/plain',
        content: 'still here',
        device: { id: 'phone-12345678', name: 'Pixel 9', kind: 'phone' },
      });
      const { file } = await upload.json();
      keptId = file.id;

      const duplicate = await uploadFile(ctx.baseUrl, {
        name: 'keep.txt',
        type: 'text/plain',
        content: 'other',
      });
      await duplicate.json();
    } finally {
      await ctx.parcel.close();
    }

    // A vanished blob should be dropped on the next start.
    const meta = JSON.parse(await fsp.readFile(path.join(dataDir, 'files.json'), 'utf8'));
    const gone = meta.find((item) => item.name !== 'keep.txt');
    await fsp.rm(path.join(dataDir, 'files', gone.id), { force: true });

    ctx = await startServer({ dataDir });
    try {
      const listed = await (await fetch(`${ctx.baseUrl}/api/files`)).json();
      assert.equal(listed.files.length, 1);
      const [restored] = listed.files;
      assert.equal(restored.id, keptId);
      assert.equal(restored.name, 'keep.txt');
      assert.equal(restored.preview, 'text');
      assert.deepEqual(restored.uploader, { id: 'phone-12345678', name: 'Pixel 9', kind: 'phone' });

      const download = await fetch(`${ctx.baseUrl}/api/files/${keptId}/download`);
      assert.equal(await download.text(), 'still here');
    } finally {
      await ctx.parcel.close();
      await fsp.rm(dataDir, { recursive: true, force: true });
    }
  });

  test('tracks presence and broadcasts file and rename events', async () => {
    const ctx = await startServer();
    const laptop = await connectWs(ctx.port);
    const phone = await connectWs(ctx.port);
    try {
      laptop.send({
        type: 'hello',
        device: { id: 'laptop-abc12345', name: 'Work laptop', kind: 'laptop' },
      });
      const firstPresence = await laptop.next(
        (msg) => msg.type === 'presence' && msg.devices.length === 1
      );
      assert.deepEqual(firstPresence.devices.map((d) => d.name), ['Work laptop']);
      assert.ok(firstPresence.devices[0].joinedAt);

      phone.send({
        type: 'hello',
        device: { id: 'phone-abc12345', name: 'My phone', kind: 'phone' },
      });
      const both = await laptop.next((msg) => msg.type === 'presence' && msg.devices.length === 2);
      assert.deepEqual(
        both.devices.map((d) => ({ id: d.id, name: d.name, kind: d.kind })),
        [
          { id: 'laptop-abc12345', name: 'Work laptop', kind: 'laptop' },
          { id: 'phone-abc12345', name: 'My phone', kind: 'phone' },
        ]
      );

      // A second tab of the same device does not create a duplicate presence entry.
      const extraTab = await connectWs(ctx.port);
      extraTab.send({
        type: 'hello',
        device: { id: 'laptop-abc12345', name: 'Work laptop', kind: 'laptop' },
      });
      await extraTab.next((msg) => msg.type === 'presence');
      const afterTab = await phone.next((msg) => msg.type === 'presence' && msg.devices.length === 2);
      assert.equal(afterTab.devices.length, 2);
      await extraTab.close();
      const afterTabClose = await phone.next(
        (msg) => msg.type === 'presence' && msg.devices.length === 2 && !msg.devices.some((d) => d.id === 'ghost')
      );
      assert.equal(afterTabClose.devices.length, 2);

      // Rename broadcasts to everyone.
      phone.send({ type: 'rename', device: { name: 'Ravi’s Pixel' } });
      const renamed = await laptop.next(
        (msg) => msg.type === 'presence' && msg.devices.some((d) => d.name === 'Ravi’s Pixel')
      );
      assert.equal(renamed.devices.length, 2);

      // Upload broadcasts file:added with the uploader details from the form.
      const upload = await uploadFile(ctx.baseUrl, {
        name: 'from-phone.jpg',
        type: 'image/jpeg',
        content: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
        device: { id: 'phone-abc12345', name: 'Ravi’s Pixel', kind: 'phone' },
      });
      const { file } = await upload.json();
      const added = await laptop.next((msg) => msg.type === 'file:added');
      assert.equal(added.file.id, file.id);
      assert.equal(added.file.name, 'from-phone.jpg');
      assert.equal(added.file.uploader.name, 'Ravi’s Pixel');
      assert.equal(added.file.preview, 'image');
      assert.equal(added.file.url, undefined, 'internal urls are not leaked in payloads');

      // Delete broadcasts file:removed.
      const removedResponse = await fetch(`${ctx.baseUrl}/api/files/${file.id}`, {
        method: 'DELETE',
      });
      assert.equal(removedResponse.status, 200);
      const removed = await phone.next((msg) => msg.type === 'file:removed');
      assert.equal(removed.id, file.id);
      assert.equal(removed.name, 'from-phone.jpg');

      // Disconnecting removes the device from presence.
      await phone.close();
      const afterLeave = await laptop.next(
        (msg) => msg.type === 'presence' && msg.devices.every((d) => d.id !== 'phone-abc12345')
      );
      assert.equal(afterLeave.devices.length, 1);
    } finally {
      await laptop.close();
      await phone.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });

  test('moves to the next port when the preferred one is busy', async () => {
    const first = await startServer();
    const second = await startServer({ port: first.port });
    try {
      assert.equal(second.port, first.port + 1);
      const info = await (await fetch(`${second.baseUrl}/api/info`)).json();
      assert.equal(info.joinUrl, `http://192.168.1.50:${second.port}`);
    } finally {
      await second.parcel.close();
      await first.parcel.close();
      await fsp.rm(second.dataDir, { recursive: true, force: true });
      await fsp.rm(first.dataDir, { recursive: true, force: true });
    }
  });

  test('ignores malformed socket messages and unknown message types', async () => {
    const ctx = await startServer();
    const client = await connectWs(ctx.port);
    try {
      client.ws.send('not json');
      client.ws.send(JSON.stringify({ type: 'rename', device: { name: 'Ghost' } }));
      client.ws.send(JSON.stringify({ type: 'hello', device: { id: 'short', name: '', kind: 'weird' } }));
      const presence = await client.next((msg) => msg.type === 'presence');
      assert.equal(presence.devices.length, 1);
      assert.equal(presence.devices[0].kind, 'desktop');
      assert.equal(presence.devices[0].name, 'Laptop');
      assert.match(presence.devices[0].id, /^[A-Za-z0-9_-]{8,64}$/);
      client.send({ type: 'ping' });
      const pong = await client.next((msg) => msg.type === 'pong');
      assert.equal(pong.type, 'pong');
    } finally {
      await client.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });
});
