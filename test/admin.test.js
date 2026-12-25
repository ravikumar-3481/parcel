import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

import WebSocket from 'ws';

import { createParcelServer } from '../server.js';

async function makeTempDir(prefix = 'parcel-admin-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

function connectWs(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString('utf8'));
      msgs.push(m);
      for (const w of [...waiters]) {
        if (w.pred(m)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.res(m);
        }
      }
    });
    ws.once('open', () => {
      resolve({
        ws,
        send: (o) => ws.send(JSON.stringify(o)),
        next: (pred, ms = 3000) => {
          const hit = msgs.findIndex(pred);
          if (hit >= 0) return Promise.resolve(msgs.splice(hit, 1)[0]);
          return new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error(`WS timeout: ${JSON.stringify(msgs)}`)), ms);
            waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
          });
        },
        close: () => new Promise((res) => (ws.readyState === WebSocket.CLOSED ? res() : (ws.once('close', res), ws.close()))),
      });
    });
    ws.once('error', reject);
  });
}

describe('Host-only Admin Console access control', () => {
  test('denies non-host LAN requests with 403 Access Denied HTML and JSON', async () => {
    const dataDir = await makeTempDir();
    const parcel = await createParcelServer({
      dataDir,
      configDir: path.join(dataDir, 'device'),
      port: 0,
      host: '127.0.0.1',
      quiet: true,
      isHostRequest: () => false,
    });
    try {
      const addr = await parcel.listen();
      const base = `http://127.0.0.1:${addr.port}`;

      for (const pagePath of ['/admin', '/admin/', '/admin.html']) {
        const res = await fetch(`${base}${pagePath}`);
        assert.equal(res.status, 403, `Expected 403 for ${pagePath}`);
        const html = await res.text();
        assert.match(html, /Access Denied/i);
        assert.match(html, /HOST ONLY/i);
      }

      const apiRes = await fetch(`${base}/api/admin/overview`, {
        headers: { Host: 'localhost:3000' }, // Spoofed Host header must not bypass
      });
      assert.equal(apiRes.status, 403);
      const body = await apiRes.json();
      assert.equal(body.code, 'HOST_ONLY');
    } finally {
      await parcel.close();
      await fsp.rm(dataDir, { recursive: true, force: true });
    }
  });

  test('blocks requests with X-Forwarded-For even from loopback', async () => {
    const dataDir = await makeTempDir();
    const parcel = await createParcelServer({
      dataDir,
      configDir: path.join(dataDir, 'device'),
      port: 0,
      host: '127.0.0.1',
      quiet: true,
    });
    try {
      const addr = await parcel.listen();
      const base = `http://127.0.0.1:${addr.port}`;

      const res = await fetch(`${base}/api/admin/overview`, {
        headers: { 'X-Forwarded-For': '192.168.1.99' },
      });
      assert.equal(res.status, 403);

      const htmlRes = await fetch(`${base}/admin`, {
        headers: { 'X-Forwarded-For': '192.168.1.99' },
      });
      assert.equal(htmlRes.status, 403);
      assert.match(await htmlRes.text(), /Access Denied/i);
    } finally {
      await parcel.close();
      await fsp.rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe('Host-only Admin Console REST API', () => {
  test('serves /admin and manages server status, devices, files, notes, logs, and config', async () => {
    const dataDir = await makeTempDir();
    const configDir = path.join(dataDir, 'device');
    const parcel = await createParcelServer({
      dataDir,
      configDir,
      port: 0,
      host: '127.0.0.1',
      quiet: true,
      hostIp: '192.168.1.50',
    });
    let ws1;
    let ws2;
    try {
      const addr = await parcel.listen();
      const base = `http://127.0.0.1:${addr.port}`;

      // Host can open /admin HTML
      const pageRes = await fetch(`${base}/admin`);
      assert.equal(pageRes.status, 200);
      assert.match(await pageRes.text(), /Parcel Admin Console/);

      // Overview + QR join link
      const ov = await (await fetch(`${base}/api/admin/overview`)).json();
      assert.equal(ov.online, true);
      assert.equal(ov.port, addr.port);

      const qr = await (await fetch(`${base}/api/admin/join-link`, { method: 'POST' })).json();
      assert.ok(qr.url.includes('?join='));
      assert.ok(qr.qrDataUrl.startsWith('data:image/png;base64,'));

      // Pending device appears with 6-digit PIN, approve via admin API
      ws1 = await connectWs(addr.port);
      ws1.send({ type: 'hello', device: { id: 'adm-dev-1111', name: 'Phone Alpha', kind: 'phone' } });
      await ws1.next((m) => m.type === 'auth:request');

      const devList1 = await (await fetch(`${base}/api/admin/devices`)).json();
      assert.equal(devList1.pending.length, 1);
      assert.match(devList1.pending[0].pin, /^\d{6}$/);

      const appRes = await (await fetch(`${base}/api/admin/devices/adm-dev-1111/approve`, { method: 'POST' })).json();
      assert.equal(appRes.ok, true);
      const auth1 = await ws1.next((m) => m.type === 'auth:success');

      // Rename device from admin API
      const renRes = await (
        await fetch(`${base}/api/admin/devices/adm-dev-1111`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Ravi Phone' }),
        })
      ).json();
      assert.equal(renRes.name, 'Ravi Phone');

      // Pause and bring back online
      const paused = await (
        await fetch(`${base}/api/admin/devices/adm-dev-1111/pause`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paused: true }),
        })
      ).json();
      assert.equal(paused.paused, true);
      const resumed = await (
        await fetch(`${base}/api/admin/devices/adm-dev-1111/pause`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paused: false }),
        })
      ).json();
      assert.equal(resumed.paused, false);

      // Upload a file via client token, manage via admin API (list, ZIP, delete)
      const form = new FormData();
      form.append('file', new Blob(['hello admin'], { type: 'text/plain' }), 'hello.txt');
      const up = await (
        await fetch(`${base}/api/files`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${auth1.token}` },
          body: form,
        })
      ).json();
      assert.ok(up.file?.id);

      const admFiles = await (await fetch(`${base}/api/admin/files`)).json();
      assert.equal(admFiles.files.length, 1);

      const zipRes = await fetch(`${base}/api/admin/files/archive`);
      assert.equal(zipRes.status, 200);
      assert.equal(zipRes.headers.get('content-type'), 'application/zip');

      const delFile = await fetch(`${base}/api/admin/files/${up.file.id}`, { method: 'DELETE' });
      assert.equal(delFile.status, 200);

      // Host sends private note via admin API
      const noteRes = await (
        await fetch(`${base}/api/admin/notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'Admin ping https://example.com', targetDeviceId: 'adm-dev-1111' }),
        })
      ).json();
      assert.equal(noteRes.note.recipient.id, 'adm-dev-1111');
      assert.deepEqual(noteRes.note.urls, ['https://example.com/']);

      const notesClr = await fetch(`${base}/api/admin/notes`, { method: 'DELETE' });
      assert.equal(notesClr.status, 200);

      // Config update persists to device/config.json
      const cfgSave = await (
        await fetch(`${base}/api/admin/config`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hostName: 'Admin Host', maxDevices: 3, permissions: { allowDeletes: false } }),
        })
      ).json();
      assert.equal(cfgSave.config.hostName, 'Admin Host');
      assert.equal(cfgSave.config.maxDevices, 3);
      assert.equal(cfgSave.config.permissions.allowDeletes, false);

      // Global server offline / online toggle
      const off = await (
        await fetch(`${base}/api/admin/server/status`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ online: false }),
        })
      ).json();
      assert.equal(off.online, false);

      const on = await (
        await fetch(`${base}/api/admin/server/status`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ online: true }),
        })
      ).json();
      assert.equal(on.online, true);

      // Logs read & clear
      const logsRes = await (await fetch(`${base}/api/admin/logs`)).json();
      assert.ok(logsRes.logs.length > 0);
      await fetch(`${base}/api/admin/logs`, { method: 'DELETE' });
      const logsAfter = await (await fetch(`${base}/api/admin/logs`)).json();
      assert.equal(logsAfter.logs.length, 0);

      // Pending reject-all
      ws2 = await connectWs(addr.port);
      ws2.send({ type: 'hello', device: { id: 'adm-dev-2222', name: 'Blocked', kind: 'tablet' } });
      await ws2.next((m) => m.type === 'auth:request');
      const rejAll = await (await fetch(`${base}/api/admin/devices/reject-all`, { method: 'POST' })).json();
      assert.equal(rejAll.rejected.length, 1);

      // Revoke device
      const rev = await fetch(`${base}/api/admin/devices/adm-dev-1111`, { method: 'DELETE' });
      assert.equal(rev.status, 200);
    } finally {
      await ws1?.close();
      await ws2?.close();
      await parcel.close();
      await fsp.rm(dataDir, { recursive: true, force: true });
    }
  });
});
