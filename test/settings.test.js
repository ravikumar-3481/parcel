import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

import WebSocket from 'ws';

import { getSettingsItems, renderDashboardView } from '../cli/dashboard.js';
import { stripAnsi } from '../cli/tui.js';
import { loadTerminalConfig, normalizeTerminalConfig, saveTerminalConfig } from '../lib/config-store.js';
import { createParcelServer } from '../server.js';

async function makeTempDir(prefix = 'parcel-cfg-') {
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

describe('Terminal config store (device/config.json)', () => {
  test('creates, normalizes, saves, and reloads config JSON', async () => {
    const dir = await makeTempDir();
    try {
      const cfgPath = path.join(dir, 'device', 'config.json');
      const created = await loadTerminalConfig(cfgPath);
      assert.equal(created.hostName, 'Host Terminal');
      assert.equal(created.maxDevices, 0);
      assert.equal(created.permissions.allowUploads, true);

      const saved = await saveTerminalConfig(cfgPath, {
        ...created,
        hostName: 'Studio Desk',
        maxDevices: 3,
        permissions: { ...created.permissions, allowDeletes: false },
      });
      assert.equal(saved.hostName, 'Studio Desk');
      const reloaded = await loadTerminalConfig(cfgPath);
      assert.equal(reloaded.hostName, 'Studio Desk');
      assert.equal(reloaded.maxDevices, 3);
      assert.equal(reloaded.permissions.allowDeletes, false);
      assert.equal(normalizeTerminalConfig({ maxDevices: -5 }).maxDevices, 0);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Settings enforcement, recipient notes, and approval log cleanup', () => {
  test('enforces maxDevices limit, permissions, custom hostName, private host notes, and onDeviceApproved', async () => {
    const dataDir = await makeTempDir();
    const configDir = path.join(dataDir, 'device');
    const approvedEvents = [];
    const parcel = await createParcelServer({
      dataDir,
      configDir,
      port: 0,
      host: '127.0.0.1',
      quiet: true,
      onDeviceApproved: (ev) => approvedEvents.push(ev),
    });
    let ws1;
    let ws2;
    let ws3;
    try {
      const addr = await parcel.listen();
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // Configure maxDevices=1 and custom hostName
      await parcel.updateConfig({ hostName: 'Ravi Mac', maxDevices: 1 });
      const rawCfg = JSON.parse(await fsp.readFile(path.join(configDir, 'config.json'), 'utf8'));
      assert.equal(rawCfg.hostName, 'Ravi Mac');
      assert.equal(rawCfg.maxDevices, 1);

      const j1 = parcel.createJoinUrl();
      ws1 = await connectWs(addr.port);
      ws1.send({ type: 'hello', device: { id: 'lim-dev-1111', name: 'Phone 1', kind: 'phone' }, joinToken: j1.token });
      const ok1 = await ws1.next((m) => m.type === 'auth:success');
      assert.ok(approvedEvents.some((e) => e.id === 'lim-dev-1111'));

      // 2nd device blocked while limit=1
      const j2 = parcel.createJoinUrl();
      ws2 = await connectWs(addr.port);
      ws2.send({ type: 'hello', device: { id: 'lim-dev-2222', name: 'Phone 2', kind: 'phone' }, joinToken: j2.token });
      const denied2 = await ws2.next((m) => m.type === 'auth:failed');
      assert.equal(denied2.code, 'DEVICE_LIMIT_REACHED');

      // Raise limit to 2 -> 2nd device connects!
      await parcel.updateConfig({ maxDevices: 2 });
      const j3 = parcel.createJoinUrl();
      ws3 = await connectWs(addr.port);
      ws3.send({ type: 'hello', device: { id: 'lim-dev-2222', name: 'Phone 2', kind: 'phone' }, joinToken: j3.token });
      const ok2 = await ws3.next((m) => m.type === 'auth:success');

      // Host sends private note specifically to Phone 1
      const note = await parcel.addNoteFromHost('Private OTP 9988', 'lim-dev-1111');
      assert.equal(note.sender.name, 'Ravi Mac');
      assert.equal(note.recipient.id, 'lim-dev-1111');

      const n1 = await (await fetch(`${baseUrl}/api/notes`, { headers: { Authorization: `Bearer ${ok1.token}` } })).json();
      const n2 = await (await fetch(`${baseUrl}/api/notes`, { headers: { Authorization: `Bearer ${ok2.token}` } })).json();
      assert.equal(n1.notes.length, 1);
      assert.equal(n2.notes.length, 0);

      // Disable upload/note/delete/zip permissions and verify 403 enforcement
      await parcel.updateConfig({
        permissions: { allowUploads: false, allowNotes: false, allowDeletes: false, allowZipDownload: false },
      });
      const noteBlocked = await fetch(`${baseUrl}/api/notes`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ok1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Nope' }),
      });
      assert.equal(noteBlocked.status, 403);
      const upBlocked = await fetch(`${baseUrl}/api/uploads/init`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ok1.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'a.txt', size: 5 }),
      });
      assert.equal(upBlocked.status, 403);
      const zipBlocked = await fetch(`${baseUrl}/api/files/archive`, {
        headers: { Authorization: `Bearer ${ok1.token}` },
      });
      assert.equal(zipBlocked.status, 403);

      // Reset config restores defaults
      const reset = await parcel.resetConfig();
      assert.equal(reset.maxDevices, 0);
      assert.equal(reset.permissions.allowUploads, true);
    } finally {
      await ws1?.close();
      await ws2?.close();
      await ws3?.close();
      await parcel.close();
      await fsp.rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe('Settings tab, Compose Note recipient modal, and PIN column rendering', () => {
  test('renders Settings tab, recipient selector modal, Notes TO column, and PIN states', () => {
    const config = {
      hostName: 'Ravi Mac',
      maxDevices: 4,
      requirePin: true,
      autoApproveQr: true,
      fileTtlHours: 24,
      maxFileSizeMb: 2048,
      permissions: {
        allowUploads: true,
        allowDownloads: true,
        allowDeletes: false,
        allowNotes: true,
        allowPrivateDrops: true,
        allowZipDownload: true,
      },
    };
    assert.ok(getSettingsItems(config).length >= 12);

    const state = {
      activeTab: 5,
      config,
      configPath: 'D:\\projects\\parcel\\device\\config.json',
      devices: [
        { id: 'd1', name: 'Pixel 9', kind: 'phone', online: true, authenticated: true, hasToken: true, pin: null },
        { id: 'd2', name: 'iPad', kind: 'tablet', online: true, authenticated: false, hasToken: false, pin: '731920' },
      ],
      pending: [{ id: 'd2', name: 'iPad', kind: 'tablet', pin: '731920' }],
      notes: [{ id: 'n1', text: 'Hello Pixel', urls: [], sender: { name: 'Ravi Mac' }, recipient: { id: 'd1', name: 'Pixel 9' } }],
      files: [],
      logs: [],
      clockText: '13:35:00',
    };

    const settingsView = stripAnsi(renderDashboardView(state, { columns: 100, rows: 28 }));
    assert.match(settingsView, /6 Settings/);
    assert.match(settingsView, /Ravi Mac/);
    assert.match(settingsView, /4 max/);
    assert.match(settingsView, /Allow deletes/);
    assert.match(settingsView, /OFF/);
    assert.match(settingsView, /config\.json/);

    const notesView = stripAnsi(renderDashboardView({ ...state, activeTab: 3 }, { columns: 100, rows: 24 }));
    assert.match(notesView, /TO/);
    assert.match(notesView, /Pixel 9/);

    const composeModal = stripAnsi(
      renderDashboardView(
        {
          ...state,
          activeTab: 3,
          modal: {
            type: 'composeNote',
            value: 'Secret link',
            error: '',
            recipients: [{ id: '', label: 'Everyone' }, { id: 'd1', label: 'Pixel 9' }],
            recipientIndex: 1,
          },
        },
        { columns: 100, rows: 24 }
      )
    );
    assert.match(composeModal, /Send to:/);
    assert.match(composeModal, /◀ Pixel 9 ▶/);

    const devView = stripAnsi(renderDashboardView({ ...state, activeTab: 1 }, { columns: 100, rows: 24 }));
    assert.match(devView, /731920/);
    assert.match(devView, /✓ Auth/);
  });
});
