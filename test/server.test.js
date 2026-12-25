import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import WebSocket from 'ws';

import {
  cleanFilename,
  createParcelServer,
  isDeviceNameUnique,
  listLanAddresses,
  pickPrimaryAddress,
} from '../server.js';
import {
  DEVICE_KEY,
  isDeviceNameUnique as isClientDeviceNameUnique,
  loadStoredDevice,
  saveDeviceInfo,
} from '../public/js/utils.js';
import { renderDeviceManagerView, stripAnsi, visibleLength } from '../cli/devices.js';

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

async function authenticateClient(port, capturedPins, device = {}) {
  const startLen = capturedPins.length;
  const client = await connectWs(port);
  try {
    client.send({
      type: 'hello',
      device: {
        id: device.id || 'test-auth-device-1',
        name: device.name || 'Test laptop',
        kind: device.kind || 'laptop',
      },
    });
    await client.next((msg) => msg.type === 'auth:request');
    const pin = capturedPins[startLen];
    assert.ok(pin, 'Expected server to log a 6-digit device PIN');
    client.send({ type: 'auth:verify', pin });
    const success = await client.next((msg) => msg.type === 'auth:success');
    assert.ok(success.token);
    return success.token;
  } finally {
    await client.close();
  }
}

async function startAuthedServer(overrides = {}) {
  const capturedPins = [];
  const originalLog = console.log;
  const ctx = await startServer({ ...overrides, quiet: false });
  const hook = (...args) => {
    const line = args.join(' ');
    const match = line.match(/Device PIN .*?:\s*(\d{6})/);
    if (match) capturedPins.push(match[1]);
    else originalLog(...args);
  };
  console.log = hook;
  const token = await authenticateClient(ctx.port, capturedPins);
  const authHeaders = (extra = {}) => ({ ...extra, Authorization: `Bearer ${token}` });
  const authedFetch = (url, init = {}) =>
    fetch(url, {
      ...init,
      headers: {
        ...authHeaders(),
        ...(init.headers || {}),
      },
    });
  return {
    ...ctx,
    token,
    capturedPins,
    authHeaders,
    authedFetch,
    restoreLog() {
      if (console.log === hook) console.log = originalLog;
    },
  };
}

function uploadFile(baseUrl, { name, type = 'application/octet-stream', content, device = {}, token = null }) {
  const form = new FormData();
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  form.append('file', blob, name);
  form.append('deviceId', device.id || 'device-aaaaaaaa');
  form.append('deviceName', device.name || 'Test laptop');
  form.append('deviceKind', device.kind || 'laptop');
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  return fetch(`${baseUrl}/api/files`, { method: 'POST', body: form, headers });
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
  /** @type {Awaited<ReturnType<typeof startAuthedServer>>} */
  let ctx;

  before(async () => {
    ctx = await startAuthedServer();
  });

  after(async () => {
    ctx.restoreLog();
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
    const response = await ctx.authedFetch(`${ctx.baseUrl}/api/files`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { files: [], totalBytes: 0 });
  });

  test('requires authentication on all /api/files* endpoints and supports cookie sessions', async () => {
    const dummyId = '00000000-0000-4000-8000-000000000000';
    for (const [method, url] of [
      ['GET', `${ctx.baseUrl}/api/files`],
      ['POST', `${ctx.baseUrl}/api/files`],
      ['GET', `${ctx.baseUrl}/api/files/${dummyId}/download`],
      ['GET', `${ctx.baseUrl}/api/files/${dummyId}/raw`],
      ['DELETE', `${ctx.baseUrl}/api/files/${dummyId}`],
    ]) {
      const res = await fetch(url, { method });
      assert.equal(res.status, 401, `${method} ${url} should require auth`);
      assert.equal((await res.json()).code, 'AUTH_REQUIRED');
    }

    const badSession = await fetch(`${ctx.baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'bad-token' }),
    });
    assert.equal(badSession.status, 401);

    const goodSession = await fetch(`${ctx.baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: ctx.token, deviceId: 'test-auth-device-1' }),
    });
    assert.equal(goodSession.status, 200);
    const setCookie = goodSession.headers.get('set-cookie') || '';
    assert.match(setCookie, /^parcel_token=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const cookieHeader = setCookie.split(';')[0];

    const withCookie = await fetch(`${ctx.baseUrl}/api/files`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(withCookie.status, 200);

    const logout = await fetch(`${ctx.baseUrl}/api/auth/logout`, { method: 'POST' });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/i);
  });

  test('rejects an upload with no file', async () => {
    const response = await ctx.authedFetch(`${ctx.baseUrl}/api/files`, {
      method: 'POST',
      body: new FormData(),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'NO_FILE');
  });

  test('uploads a file and returns metadata', async () => {
    const response = await uploadFile(ctx.baseUrl, {
      name: 'notes.txt',
      type: 'text/plain',
      content: 'hello from parcel',
      device: { id: 'laptop-11111111', name: 'Ravi’s laptop', kind: 'laptop' },
      token: ctx.token,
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

    const listed = await (await ctx.authedFetch(`${ctx.baseUrl}/api/files`)).json();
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
      token: ctx.token,
    });
    const second = await uploadFile(ctx.baseUrl, {
      name: 'Report.pdf',
      type: 'application/pdf',
      content: '%PDF-1.4 second',
      token: ctx.token,
    });
    const third = await uploadFile(ctx.baseUrl, {
      name: 'report.pdf',
      type: 'application/pdf',
      content: '%PDF-1.4 third',
      token: ctx.token,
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
      token: ctx.token,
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
      token: ctx.token,
    });
    const { file } = await uploaded.json();

    const response = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${file.id}/download`);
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
      token: ctx.token,
    });
    const { file: textFile } = await textUpload.json();
    const raw = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${textFile.id}/raw`);
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(raw.headers.get('content-disposition'), /^inline;/);
    assert.match(raw.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(raw.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    assert.equal(await raw.text(), '# Hello\n\nThis is **markdown**.');

    const range = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${textFile.id}/raw`, {
      headers: { Range: 'bytes=0-6' },
    });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), '# Hello');

    const htmlUpload = await uploadFile(ctx.baseUrl, {
      name: 'evil.html',
      type: 'text/html',
      content: '<script>alert(1)</script>',
      token: ctx.token,
    });
    const { file: htmlFile } = await htmlUpload.json();
    assert.equal(htmlFile.preview, null);
    const blocked = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${htmlFile.id}/raw`);
    assert.equal(blocked.status, 415);

    const zipUpload = await uploadFile(ctx.baseUrl, {
      name: 'bundle.zip',
      type: 'application/zip',
      content: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      token: ctx.token,
    });
    const { file: zipFile } = await zipUpload.json();
    assert.equal(zipFile.preview, null);
    assert.equal((await ctx.authedFetch(`${ctx.baseUrl}/api/files/${zipFile.id}/raw`)).status, 415);
    const zipDownload = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${zipFile.id}/download`);
    assert.equal(zipDownload.status, 200);
    assert.equal(Number(zipDownload.headers.get('content-length')), 4);
  });

  test('returns 404 JSON for unknown files', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    const download = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${missing}/download`);
    assert.equal(download.status, 404);
    assert.match(download.headers.get('content-type'), /application\/json/);
    const remove = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${missing}`, { method: 'DELETE' });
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
      token: ctx.token,
    });
    const { file } = await upload.json();
    const response = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${file.id}`, { method: 'DELETE' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, id: file.id });
    await assert.rejects(fsp.access(path.join(ctx.dataDir, 'files', file.id)));
    const listed = await (await ctx.authedFetch(`${ctx.baseUrl}/api/files`)).json();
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
    const nameIdx = html.indexOf('id="authDeviceNameInput"');
    const pinIdx = html.indexOf('id="authPinInput"');
    assert.ok(nameIdx > -1 && pinIdx > -1 && nameIdx < pinIdx, 'Device name field must appear above PIN field');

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

describe('saveDeviceInfo', () => {
  test('saves and updates normalized device info in localStorage', () => {
    const store = new Map();
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, val) => store.set(key, String(val)),
        removeItem: (key) => store.delete(key),
      },
    });
    try {
      const saved = saveDeviceInfo({
        id: 'device-12345678',
        name: '  Ravi   Laptop  ',
        kind: 'laptop',
      });
      assert.deepEqual(saved, { id: 'device-12345678', name: 'Ravi Laptop', kind: 'laptop' });

      const raw = JSON.parse(store.get(DEVICE_KEY));
      assert.equal(raw.id, 'device-12345678');
      assert.equal(raw.name, 'Ravi Laptop');
      assert.equal(raw.kind, 'laptop');
      assert.ok(!Number.isNaN(Date.parse(raw.updatedAt)));

      const renamed = saveDeviceInfo({ name: 'Desk PC' });
      assert.deepEqual(renamed, { id: 'device-12345678', name: 'Desk PC', kind: 'laptop' });
      assert.deepEqual(loadStoredDevice(), renamed);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: originalStorage,
      });
    }
  });
});

/* -------------------------------------------------------------------------- */

describe('Upload limits, persistence and real-time events', () => {
  test('rejects oversized and multi-file uploads', async () => {
    const ctx = await startAuthedServer({ maxFileSize: 64 });
    try {
      const tooBig = await uploadFile(ctx.baseUrl, {
        name: 'big.bin',
        type: 'application/octet-stream',
        content: new Uint8Array(200),
        token: ctx.token,
      });
      assert.equal(tooBig.status, 413);
      const tooBigBody = await tooBig.json();
      assert.equal(tooBigBody.code, 'FILE_TOO_LARGE');
      assert.match(tooBigBody.error, /64 B/);

      const form = new FormData();
      form.append('file', new Blob(['a']), 'a.txt');
      form.append('file', new Blob(['b']), 'b.txt');
      const twoFiles = await ctx.authedFetch(`${ctx.baseUrl}/api/files`, { method: 'POST', body: form });
      assert.equal(twoFiles.status, 400);
      assert.equal((await twoFiles.json()).code, 'ONE_FILE');

      const listed = await (await ctx.authedFetch(`${ctx.baseUrl}/api/files`)).json();
      assert.equal(listed.files.length, 0);
      assert.deepEqual(await fsp.readdir(path.join(ctx.dataDir, 'tmp')), []);
    } finally {
      ctx.restoreLog();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });

  test('remembers files across restarts', async () => {
    const dataDir = await makeTempDir();
    let ctx = await startAuthedServer({ dataDir });
    let keptId;
    try {
      const upload = await uploadFile(ctx.baseUrl, {
        name: 'keep.txt',
        type: 'text/plain',
        content: 'still here',
        device: { id: 'phone-12345678', name: 'Pixel 9', kind: 'phone' },
        token: ctx.token,
      });
      const { file } = await upload.json();
      keptId = file.id;

      const duplicate = await uploadFile(ctx.baseUrl, {
        name: 'keep.txt',
        type: 'text/plain',
        content: 'other',
        token: ctx.token,
      });
      await duplicate.json();
    } finally {
      ctx.restoreLog();
      await ctx.parcel.close();
    }

    // A vanished blob early in files.json should be dropped without losing later entries.
    const meta = JSON.parse(await fsp.readFile(path.join(dataDir, 'files.json'), 'utf8'));
    const gone = meta.find((item) => item.name !== 'keep.txt');
    const kept = meta.find((item) => item.name === 'keep.txt');
    await fsp.writeFile(path.join(dataDir, 'files.json'), JSON.stringify([gone, kept], null, 2));
    await fsp.rm(path.join(dataDir, 'files', gone.id), { force: true });

    ctx = await startAuthedServer({ dataDir });
    try {
      const listed = await (await ctx.authedFetch(`${ctx.baseUrl}/api/files`)).json();
      assert.equal(listed.files.length, 1);
      const [restored] = listed.files;
      assert.equal(restored.id, keptId);
      assert.equal(restored.name, 'keep.txt');
      assert.equal(restored.preview, 'text');
      assert.deepEqual(restored.uploader, { id: 'phone-12345678', name: 'Pixel 9', kind: 'phone' });

      const download = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${keptId}/download`);
      assert.equal(await download.text(), 'still here');
    } finally {
      ctx.restoreLog();
      await ctx.parcel.close();
      await fsp.rm(dataDir, { recursive: true, force: true });
    }
  });

  test('tracks presence and broadcasts file and rename events', async () => {
    const ctx = await startAuthedServer();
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
        token: ctx.token,
      });
      const { file } = await upload.json();
      const added = await laptop.next((msg) => msg.type === 'file:added');
      assert.equal(added.file.id, file.id);
      assert.equal(added.file.name, 'from-phone.jpg');
      assert.equal(added.file.uploader.name, 'Ravi’s Pixel');
      assert.equal(added.file.preview, 'image');
      assert.equal(added.file.url, undefined, 'internal urls are not leaked in payloads');

      // Delete broadcasts file:removed.
      const removedResponse = await ctx.authedFetch(`${ctx.baseUrl}/api/files/${file.id}`, {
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
      ctx.restoreLog();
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
      assert.equal(presence.devices[0].pin, undefined);
      assert.equal(presence.devices[0].token, undefined);
      assert.equal(presence.devices[0].authenticated, undefined);
      client.send({ type: 'ping' });
      const pong = await client.next((msg) => msg.type === 'pong');
      assert.equal(pong.type, 'pong');
    } finally {
      await client.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });

  test('authenticates devices with PIN, reconnects with token, and handles invalid tokens safely', async () => {
    const capturedPins = [];
    const originalLog = console.log;
    console.log = (...args) => {
      const line = args.join(' ');
      const match = line.match(/Device PIN .*?:\s*(\d{6})/);
      if (match) capturedPins.push(match[1]);
      else originalLog(...args);
    };

    const ctx = await startServer({ quiet: false });
    const device = { id: 'auth-device-11111', name: 'Test Phone', kind: 'phone' };
    let client;
    let reconnected;
    let imposter;
    let brute;
    try {
      client = await connectWs(ctx.port);
      // Supplying an unknown token must not crash the server.
      client.send({ type: 'hello', device, token: 'nonexistent-token' });
      const authReq = await client.next((msg) => msg.type === 'auth:request');
      assert.equal(authReq.pin, undefined, 'PIN must not be leaked to the client');

      const presence = await client.next((msg) => msg.type === 'presence');
      assert.equal(presence.devices[0].pin, undefined);
      assert.equal(presence.devices[0].token, undefined);
      assert.equal(presence.devices[0].authenticated, undefined);

      assert.equal(capturedPins.length, 1);
      const pin = capturedPins[0];

      // Wrong PIN keeps the socket open and reports attempts left.
      client.send({ type: 'auth:verify', pin: pin === '000000' ? '111111' : '000000' });
      const wrong = await client.next((msg) => msg.type === 'auth:failed');
      assert.equal(wrong.attemptsLeft, 4);

      // Valid PIN issues a token.
      client.send({ type: 'auth:verify', pin });
      const success = await client.next((msg) => msg.type === 'auth:success');
      assert.ok(success.token);

      // Renaming keeps the device authenticated without triggering another auth:request.
      const reqCountBeforeRename = client.messages.filter((m) => m.type === 'auth:request').length;
      client.send({ type: 'rename', device: { name: 'Renamed Phone' } });
      await client.next(
        (msg) => msg.type === 'presence' && msg.devices.some((d) => d.name === 'Renamed Phone')
      );
      assert.equal(
        client.messages.filter((m) => m.type === 'auth:request').length,
        reqCountBeforeRename
      );

      // Reconnecting with the same device id and valid token succeeds without a new PIN.
      reconnected = await connectWs(ctx.port);
      reconnected.send({ type: 'hello', device, token: success.token });
      const resumed = await reconnected.next((msg) => msg.type === 'auth:success');
      assert.equal(resumed.token, success.token);
      assert.equal(
        reconnected.messages.filter((m) => m.type === 'auth:request').length,
        0
      );

      // A different device id cannot hijack another device's token.
      imposter = await connectWs(ctx.port);
      imposter.send({
        type: 'hello',
        device: { id: 'other-device-22222', name: 'Other', kind: 'laptop' },
        token: success.token,
      });
      await imposter.next((msg) => msg.type === 'auth:request');

      // Five invalid attempts close the socket.
      brute = await connectWs(ctx.port);
      brute.send({
        type: 'hello',
        device: { id: 'brute-device-33333', name: 'Brute', kind: 'laptop' },
      });
      await brute.next((msg) => msg.type === 'auth:request');
      const brutePin = capturedPins[capturedPins.length - 1];
      const wrongPin = brutePin === '000000' ? '111111' : '000000';
      const closedPromise = new Promise((resolve) => brute.ws.once('close', resolve));
      for (let i = 0; i < 5; i += 1) {
        brute.send({ type: 'auth:verify', pin: wrongPin });
      }
      await closedPromise;
      const failedMsgs = brute.messages.filter((m) => m.type === 'auth:failed');
      assert.equal(failedMsgs.length, 5);
      assert.equal(failedMsgs[4].attemptsLeft, 0);
    } finally {
      console.log = originalLog;
      await client?.close();
      await reconnected?.close();
      await imposter?.close();
      await brute?.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });

  test('lists connected and token-holding devices and revokes access immediately', async () => {
    const ctx = await startAuthedServer();
    let phone;
    let laptop;
    try {
      // Wait briefly for the server to process the closed auth socket from startAuthedServer.
      let initialList = ctx.parcel.listDevices();
      const deadline = Date.now() + 1000;
      while (initialList[0]?.online && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15));
        initialList = ctx.parcel.listDevices();
      }
      assert.equal(initialList.length, 1);
      assert.equal(initialList[0].id, 'test-auth-device-1');
      assert.equal(initialList[0].online, false);
      assert.equal(initialList[0].hasToken, true);

      // Revoking offline token-holding device blocks HTTP access immediately
      const revokeOffline = ctx.parcel.revokeDevice('test-auth-device-1');
      assert.equal(revokeOffline.ok, true);
      assert.equal(revokeOffline.revokedToken, true);
      assert.equal(revokeOffline.closedSockets, 0);
      const afterOfflineRevoke = await ctx.authedFetch(`${ctx.baseUrl}/api/files`);
      assert.equal(afterOfflineRevoke.status, 401);

      // Connect two online devices and authenticate the phone
      phone = await connectWs(ctx.port);
      laptop = await connectWs(ctx.port);
      const phoneDevice = { id: 'phone-revoke-1111', name: 'Pixel 9', kind: 'phone' };
      const laptopDevice = { id: 'laptop-stay-2222', name: 'ThinkPad', kind: 'laptop' };

      const startLen = ctx.capturedPins.length;
      phone.send({ type: 'hello', device: phoneDevice });
      await phone.next((msg) => msg.type === 'auth:request');
      const phonePin = ctx.capturedPins[startLen];
      phone.send({ type: 'auth:verify', pin: phonePin });
      const phoneAuth = await phone.next((msg) => msg.type === 'auth:success');

      laptop.send({ type: 'hello', device: laptopDevice });
      await laptop.next((msg) => msg.type === 'presence' && msg.devices.length === 2);

      const listNow = ctx.parcel.listDevices();
      assert.equal(listNow.length, 2);
      assert.equal(listNow[0].id, phoneDevice.id);
      assert.equal(listNow[0].online, true);
      assert.equal(listNow[0].authenticated, true);
      assert.equal(listNow[1].id, laptopDevice.id);
      assert.equal(listNow[1].online, true);
      assert.equal(listNow[1].authenticated, false);

      // Revoke the phone while online
      const closedPromise = new Promise((resolve) => phone.ws.once('close', resolve));
      const revokeOnline = ctx.parcel.revokeDevice(phoneDevice.id);
      assert.equal(revokeOnline.ok, true);
      assert.equal(revokeOnline.revokedToken, true);
      assert.equal(revokeOnline.closedSockets, 1);

      const revokedMsg = await phone.next((msg) => msg.type === 'auth:revoked');
      assert.match(revokedMsg.reason, /revoked/i);
      await closedPromise;

      // Remaining laptop receives updated presence without the revoked phone
      const updatedPresence = await laptop.next(
        (msg) => msg.type === 'presence' && msg.devices.every((d) => d.id !== phoneDevice.id)
      );
      assert.equal(updatedPresence.devices.length, 1);

      // Phone's token is now rejected on /api/files
      const blockedRes = await fetch(`${ctx.baseUrl}/api/files`, {
        headers: { Authorization: `Bearer ${phoneAuth.token}` },
      });
      assert.equal(blockedRes.status, 401);

      // Revoking unknown device returns ok: false
      assert.equal(ctx.parcel.revokeDevice('does-not-exist').ok, false);
    } finally {
      ctx.restoreLog();
      await phone?.close();
      await laptop?.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });

  test('enforces unique device names during auth, rename, offline reservation, and upload attribution', async () => {
    const ctx = await startAuthedServer();
    let devA;
    let devB;
    try {
      // Initial device from startAuthedServer holds "Test laptop" offline with an active token.
      assert.equal(ctx.parcel.isDeviceNameUnique('test laptop'), false);
      assert.equal(ctx.parcel.isDeviceNameUnique('Test laptop', 'test-auth-device-1'), true);
      assert.equal(ctx.parcel.findDeviceByName('TEST LAPTOP')?.id, 'test-auth-device-1');

      // Device A connects with a colliding default name ("Test laptop").
      const startLenA = ctx.capturedPins.length;
      devA = await connectWs(ctx.port);
      devA.send({
        type: 'hello',
        device: { id: 'device-unique-aaaa', name: 'Test laptop', kind: 'laptop' },
      });
      const authReqA = await devA.next((msg) => msg.type === 'auth:request');
      assert.equal(authReqA.nameConflict, true);
      const pinA = ctx.capturedPins[startLenA];

      // Blank device name fails without consuming a PIN attempt.
      devA.send({ type: 'auth:verify', pin: '000000', deviceName: '   ' });
      const blankErr = await devA.next((msg) => msg.type === 'auth:failed' && msg.code === 'DEVICE_NAME_REQUIRED');
      assert.equal(blankErr.field, 'deviceName');

      // Duplicate name (case-insensitive) fails without consuming a PIN attempt.
      devA.send({ type: 'auth:verify', pin: '000000', deviceName: '  test   LAPTOP ' });
      const takenErr = await devA.next((msg) => msg.type === 'auth:failed' && msg.code === 'DEVICE_NAME_TAKEN');
      assert.equal(takenErr.field, 'deviceName');

      // Wrong PIN still has all 4 attempts remaining (0 burned by name errors).
      devA.send({
        type: 'auth:verify',
        pin: pinA === '000000' ? '111111' : '000000',
        deviceName: 'Desk Mac',
      });
      const wrongPin = await devA.next((msg) => msg.type === 'auth:failed' && msg.field === 'pin');
      assert.equal(wrongPin.attemptsLeft, 4);

      // Unique name + valid PIN verifies and returns the verified device identity.
      devA.send({ type: 'auth:verify', pin: pinA, deviceName: 'Desk Mac' });
      const authOkA = await devA.next((msg) => msg.type === 'auth:success');
      assert.deepEqual(authOkA.device, {
        id: 'device-unique-aaaa',
        name: 'Desk Mac',
        kind: 'laptop',
      });
      assert.equal(ctx.parcel.findDeviceByName('desk mac')?.id, 'device-unique-aaaa');

      // Upload from devA uses the authoritative verified unique name even if form sends a stale name.
      const uploadRes = await uploadFile(ctx.baseUrl, {
        name: 'from-desk.txt',
        type: 'text/plain',
        content: 'hello',
        device: { id: 'device-unique-aaaa', name: 'Stale Name', kind: 'laptop' },
        token: authOkA.token,
      });
      assert.equal(uploadRes.status, 201);
      const { file } = await uploadRes.json();
      assert.equal(file.uploader.name, 'Desk Mac');

      // Device B connects, tries to verify with Desk Mac (taken), then verifies with Studio Phone.
      const startLenB = ctx.capturedPins.length;
      devB = await connectWs(ctx.port);
      devB.send({
        type: 'hello',
        device: { id: 'device-unique-bbbb', name: 'Studio Phone', kind: 'phone' },
      });
      await devB.next((msg) => msg.type === 'auth:request');
      const pinB = ctx.capturedPins[startLenB];

      devB.send({ type: 'auth:verify', pin: pinB, deviceName: 'desk mac' });
      const takenB = await devB.next((msg) => msg.type === 'auth:failed' && msg.code === 'DEVICE_NAME_TAKEN');
      assert.equal(takenB.field, 'deviceName');

      devB.send({ type: 'auth:verify', pin: pinB, deviceName: 'Studio Phone' });
      const authOkB = await devB.next((msg) => msg.type === 'auth:success');
      assert.equal(authOkB.device.name, 'Studio Phone');

      // Rename rejects duplicate names and empty names, allows unique names.
      devB.send({ type: 'rename', device: { name: 'DESK MAC' } });
      const renameTaken = await devB.next((msg) => msg.type === 'rename:failed' && msg.code === 'DEVICE_NAME_TAKEN');
      assert.equal(renameTaken.currentName, 'Studio Phone');

      devB.send({ type: 'rename', device: { name: 'Field Phone' } });
      const renameOk = await devB.next((msg) => msg.type === 'rename:success');
      assert.equal(renameOk.device.name, 'Field Phone');
      assert.equal(ctx.parcel.isDeviceNameUnique('Studio Phone'), true);
      assert.equal(ctx.parcel.isDeviceNameUnique('Field Phone'), false);

      // Revoking the offline initial device frees its name.
      ctx.parcel.revokeDevice('test-auth-device-1');
      assert.equal(ctx.parcel.isDeviceNameUnique('Test laptop'), true);
    } finally {
      ctx.restoreLog();
      await devA?.close();
      await devB?.close();
      await ctx.parcel.close();
      await fsp.rm(ctx.dataDir, { recursive: true, force: true });
    }
  });
});

describe('isDeviceNameUnique', () => {
  test('checks uniqueness case-insensitively with whitespace normalization and self-exclusion', () => {
    const existing = [
      { id: 'dev-1', name: 'Ravi’s Phone' },
      { id: 'dev-2', name: 'Work Laptop' },
    ];
    for (const fn of [isDeviceNameUnique, isClientDeviceNameUnique]) {
      assert.equal(fn('', existing), false);
      assert.equal(fn('   ', existing), false);
      assert.equal(fn('Work Laptop', existing), false);
      assert.equal(fn('  work   laptop ', existing), false);
      assert.equal(fn('Work Laptop', existing, 'dev-2'), true);
      assert.equal(fn('Work Laptop', existing, 'dev-1'), false);
      assert.equal(fn('Studio iPad', existing), true);
    }
  });
});

describe('Device Manager CLI renderer', () => {
  test('renders aligned box views for list, action, and confirm states', () => {
    const sample = [
      { id: 'phone-11111111', name: 'Pixel 9 Pro', kind: 'phone', online: true, authenticated: true, hasToken: true },
      { id: 'laptop-22222222', name: 'Work Laptop', kind: 'laptop', online: false, authenticated: false, hasToken: true },
    ];
    for (const view of [
      renderDeviceManagerView({ devices: sample, mode: 'list', selectedIndex: 0, columns: 82 }),
      renderDeviceManagerView({ devices: [], mode: 'list', columns: 70 }),
      renderDeviceManagerView({
        devices: sample,
        mode: 'action',
        targetDevice: sample[0],
        actionIndex: 0,
        columns: 82,
      }),
      renderDeviceManagerView({
        devices: sample,
        mode: 'confirm',
        targetDevice: sample[0],
        confirmIndex: 1,
        statusMessage: 'Revoked access for Pixel 9 Pro',
        statusTone: 'success',
        columns: 82,
      }),
    ]) {
      const boxLines = view.split('\n').filter((line) => line.trim().length > 0);
      const widths = new Set(boxLines.map((line) => visibleLength(line)));
      assert.equal(widths.size, 1, `Expected uniform box border width, got ${[...widths].join(', ')}`);
      assert.match(stripAnsi(view), /PARCEL · DEVICE MANAGER/);
    }
  });
});
