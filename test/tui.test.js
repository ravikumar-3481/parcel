import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

import WebSocket from 'ws';

import {
  DASHBOARD_TABS,
  filterAndSortDevices,
  filterAndSortFiles,
  filterLogs,
  formatClock,
  renderDashboardView,
} from '../cli/dashboard.js';
import {
  SPINNER_FRAMES,
  compositeOverlay,
  drawBox,
  renderBadge,
  renderDropdownControl,
  renderDropdownMenu,
  renderInputField,
  renderKeyHints,
  renderProgressBar,
  renderSparkline,
  renderSpinner,
  renderTable,
  renderTabs,
  renderTabsWithZones,
  renderToast,
  stripAnsi,
  visibleLength,
} from '../cli/tui.js';
import { createParcelServer } from '../server.js';

describe('TUI component library (cli/tui.js)', () => {
  test('spinner, progress bar, sparkline, badge, toast, and hints render cleanly', () => {
    const spin = renderSpinner(3, 'Scanning…');
    assert.ok(stripAnsi(spin).includes(SPINNER_FRAMES[3]));
    assert.ok(stripAnsi(spin).includes('Scanning…'));

    const bar = renderProgressBar({ ratio: 0.72, width: 20, label: 'Disk' });
    assert.match(stripAnsi(bar), /Disk/);
    assert.match(stripAnsi(bar), /72%/);

    const spark = renderSparkline([0, 2, 5, 1, 8, 3], { width: 10 });
    assert.equal(visibleLength(spark), 10);

    assert.match(stripAnsi(renderBadge('ONLINE', 'green')), /ONLINE/);
    assert.match(stripAnsi(renderToast({ message: 'Saved', tone: 'success' })), /Saved/);
    assert.match(stripAnsi(renderKeyHints([['Tab', 'Switch'], ['Q', 'Quit']])), /Tab/);
  });

  test('drawBox keeps uniform border widths with title and badge', () => {
    const lines = drawBox(['First row', 'Second row slightly longer'], {
      width: 44,
      title: 'SERVER',
      badge: 'LIVE',
    });
    const widths = new Set(lines.map((l) => visibleLength(l)));
    assert.equal(widths.size, 1);
    assert.equal([...widths][0], 44);
  });

  test('dropdown control and floating menu render closed and open states', () => {
    const opts = [
      { id: 'all', label: 'All devices' },
      { id: 'online', label: 'Online only' },
    ];
    const closed = renderDropdownControl({ label: 'Filter', options: opts, selectedIndex: 0, width: 26 });
    assert.match(stripAnsi(closed), /Filter: All devices/);
    assert.match(stripAnsi(closed), /▾/);

    const opened = renderDropdownControl({ label: 'Filter', options: opts, selectedIndex: 0, open: true, width: 26 });
    assert.match(stripAnsi(opened), /▴/);

    const menu = renderDropdownMenu({ title: 'Filter', options: opts, selectedIndex: 0, cursorIndex: 1, width: 28 });
    assert.equal(new Set(menu.map((l) => visibleLength(l))).size, 1);
    assert.match(stripAnsi(menu.join('\n')), /✓/);
    assert.match(stripAnsi(menu.join('\n')), /❯/);
  });

  test('tabs, table flex width, scrolling, input field, and modal overlay work', () => {
    const narrow = renderTabsWithZones(
      [
        { label: 'Overview' },
        { label: 'Devices', badge: '(12)' },
        { label: 'Files', badge: '(99)' },
        { label: 'Notes', badge: '(4)' },
        { label: 'Logs', badge: '(120)' },
      ],
      0,
      66
    );
    assert.ok(visibleLength(narrow.line) <= 66);
    assert.match(stripAnsi(narrow.line), /Logs/);

    const [tabLine, underline] = renderTabs([{ label: 'Overview' }, { label: 'Devices', badge: '(2)' }], 1, 70);
    assert.equal(visibleLength(tabLine), 70);
    assert.equal(visibleLength(underline), 70);

    const fixedFirst = renderTable({
      width: 60,
      maxRows: 3,
      rows: [{ id: '1234', name: 'A very long filename value' }],
      columns: [
        { label: 'ID', width: 6, key: 'id' },
        { label: 'NAME', key: 'name' },
      ],
    });
    assert.equal(visibleLength(fixedFirst[0]), 60);
    assert.match(stripAnsi(fixedFirst[2]), /A very long filename value/);

    const rows = Array.from({ length: 12 }, (_, i) => ({ name: `file-${i}.txt`, size: `${i + 1} MB` }));
    const tbl = renderTable({
      width: 60,
      maxRows: 5,
      rows,
      selectedIndex: 9,
      columns: [
        { label: 'FILE', key: 'name' },
        { label: 'SIZE', width: 10, key: 'size', align: 'right' },
      ],
    });
    const plain = stripAnsi(tbl.join('\n'));
    assert.match(plain, /file-9\.txt/);
    assert.match(plain, /Showing 6–10 of 12/);

    const input = renderInputField({ value: 'https://example.com', focused: true, width: 40, error: 'Too short' });
    assert.match(stripAnsi(input.join('\n')), /https:\/\/example\.com▏/);
    assert.match(stripAnsi(input.join('\n')), /Too short/);

    const base = Array.from({ length: 10 }, () => 'x'.repeat(60));
    const modal = drawBox(['Hello Modal'], { width: 30, title: 'INFO' });
    const comp = compositeOverlay(base, modal, { width: 60, height: 10 });
    assert.match(stripAnsi(comp.join('\n')), /Hello Modal/);
  });
});

describe('Dashboard view, PIN column, Quick Actions menu, clock, and pending cleanup', () => {
  const sampleDevices = [
    { id: 'dev-1', name: 'Pixel 9', kind: 'phone', online: true, authenticated: true, hasToken: true, pin: null, joinedAt: '2026-12-25T10:00:00Z' },
    { id: 'dev-2', name: 'Guest iPad', kind: 'tablet', online: true, authenticated: false, hasToken: false, pin: '482910', joinedAt: '2026-12-25T10:05:00Z' },
    { id: 'dev-3', name: 'Old Laptop', kind: 'laptop', online: false, authenticated: false, hasToken: true, paused: true, pin: null, joinedAt: '2026-12-24T10:00:00Z' },
  ];
  const sampleFiles = [
    { id: 'f-1', name: 'photo.png', type: 'image/png', size: 2048, uploadedAt: '2026-12-25T10:00:00Z', uploader: { name: 'Pixel 9' } },
    { id: 'f-2', name: 'report.pdf', type: 'application/pdf', size: 102400, uploadedAt: '2026-12-25T10:02:00Z', uploader: { name: 'Host' }, recipient: { name: 'Pixel 9' } },
  ];
  const sampleNotes = [
    { id: 'n-1', text: 'Check https://example.com', urls: ['https://example.com'], sender: { name: 'Pixel 9' } },
  ];
  const sampleLogs = [
    { time: '12:00:01', message: 'Device PIN — Guest iPad (tablet): 482910' },
    { time: '12:00:05', message: 'Uploaded report.pdf' },
    { time: '12:00:10', message: 'Parcel listening on http://localhost:3000' },
  ];

  test('filters and sorts devices, files, and logs accurately', () => {
    assert.equal(filterAndSortDevices(sampleDevices, 'pending').length, 1);
    assert.equal(filterAndSortDevices(sampleDevices, 'paused')[0].id, 'dev-3');
    assert.equal(filterAndSortDevices(sampleDevices, 'all', 'name')[0].name, 'Guest iPad');

    assert.equal(filterAndSortFiles(sampleFiles, 'images').length, 1);
    assert.equal(filterAndSortFiles(sampleFiles, 'all', 'largest')[0].id, 'f-2');
    assert.equal(filterAndSortFiles(sampleFiles, 'all', 'name')[0].id, 'f-1');

    assert.equal(filterLogs(sampleLogs, 'auth').length, 1);
    assert.equal(filterLogs(sampleLogs, 'files').length, 1);
    assert.equal(filterLogs(sampleLogs, 'system').length, 1);
  });

  test('shows clock, vertical Quick Actions selector on Overview, PIN column on Devices, and hides approved pending banner everywhere', () => {
    assert.match(formatClock(new Date('2026-12-25T09:05:07')), /^09:05:07$/);

    const baseState = {
      activeTab: 0,
      serverOnline: true,
      quickActionIndex: 2,
      devices: sampleDevices,
      pending: [{ id: 'dev-2', name: 'Guest iPad', kind: 'tablet', pin: '482910' }],
      files: sampleFiles,
      notes: sampleNotes,
      logs: sampleLogs,
      activity: [0, 1, 3, 2, 5, 1],
      storage: { freeBytes: 50_000_000_000, totalBytes: 200_000_000_000 },
      port: 3000,
      joinUrl: 'http://192.168.1.24:3000',
      clockText: '13:15:42',
      qrLines: ['█▀▀▀▀▀█', '█ ███ █', '▀▀▀▀▀▀▀'],
      qrExpiresLabel: '15m ONE-TIME',
      spinnerFrame: 2,
      loadingLabel: 'Refreshing…',
      toast: { message: 'Ready', tone: 'success' },
    };

    // Overview renders current time + vertical selectable Quick Actions list
    const overview = stripAnsi(renderDashboardView(baseState, { columns: 100, rows: 28 }));
    assert.match(overview, /13:15:42/);
    assert.match(overview, /QUICK ACTIONS \(↑\/↓ · Enter\)/);
    assert.match(overview, /❯\s+Share a note or link/);
    assert.match(overview, /O: Offline/);

    // Devices tab shows PIN column and exact 6-digit PIN for pending device
    const devicesView = stripAnsi(renderDashboardView({ ...baseState, activeTab: 1 }, { columns: 100, rows: 28 }));
    assert.match(devicesView, /PIN/);
    assert.match(devicesView, /482910/);
    assert.match(devicesView, /PAUSED · OFFLINE/);

    // Notes tab displays [X] Reject (no N key conflict)
    const notesView = stripAnsi(renderDashboardView({ ...baseState, activeTab: 3 }, { columns: 100, rows: 28 }));
    assert.match(notesView, /\[X\] Reject/);

    // Once approved, pending banner is HIDDEN on ALL 5 tabs (even if stale pending array was passed)
    const approvedDevices = sampleDevices.map((d) =>
      d.id === 'dev-2' ? { ...d, authenticated: true, hasToken: true, pin: null } : d
    );
    for (let i = 0; i < DASHBOARD_TABS.length; i += 1) {
      const tabView = stripAnsi(
        renderDashboardView(
          { ...baseState, activeTab: i, devices: approvedDevices },
          { columns: 100, rows: 28 }
        )
      );
      assert.doesNotMatch(tabView, /⚠ PENDING/);
    }

    // Offline server banner shows O: Online
    const offView = stripAnsi(
      renderDashboardView({ ...baseState, serverOnline: false, pending: [] }, { columns: 100, rows: 28 })
    );
    assert.match(offView, /O: Online/);
    assert.match(offView, /⏸ OFFLINE/);
  });

  test('server exposes PIN while pending, clears pending/PIN across all sockets on approve, and toggles offline/online', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'parcel-pin-'));
    const parcel = await createParcelServer({ dataDir: dir, port: 0, host: '127.0.0.1', quiet: true });
    let ws1;
    let ws2;
    let ws3;
    try {
      const addr = await parcel.listen();
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // Open two unauthenticated sockets for the same device ID
      ws1 = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
      ws2 = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
      await Promise.all([
        new Promise((r) => ws1.once('open', r)),
        new Promise((r) => ws2.once('open', r)),
      ]);
      const req1 = new Promise((r) => ws1.on('message', (raw) => { const m = JSON.parse(raw); if (m.type === 'auth:request') r(m); }));
      const req2 = new Promise((r) => ws2.on('message', (raw) => { const m = JSON.parse(raw); if (m.type === 'auth:request') r(m); }));
      ws1.send(JSON.stringify({ type: 'hello', device: { id: 'dup-dev-1111', name: 'Dual Tab', kind: 'phone' } }));
      ws2.send(JSON.stringify({ type: 'hello', device: { id: 'dup-dev-1111', name: 'Dual Tab', kind: 'phone' } }));
      await Promise.all([req1, req2]);

      // Deduplicated pending list & PIN exposed in listDevices()
      const pendBefore = parcel.listPendingDevices();
      assert.equal(pendBefore.length, 1);
      assert.match(pendBefore[0].pin, /^\d{6}$/);
      const devBefore = parcel.listDevices().find((d) => d.id === 'dup-dev-1111');
      assert.equal(devBefore.pin, pendBefore[0].pin);

      // Approve promotes both sockets and clears pending & PIN completely
      const auth1 = new Promise((r) => ws1.on('message', (raw) => { const m = JSON.parse(raw); if (m.type === 'auth:success') r(m); }));
      const auth2 = new Promise((r) => ws2.on('message', (raw) => { const m = JSON.parse(raw); if (m.type === 'auth:success') r(m); }));
      const approved = parcel.approvePendingDevice('dup-dev-1111');
      assert.equal(approved.ok, true);
      await Promise.all([auth1, auth2]);

      assert.equal(parcel.listPendingDevices().length, 0);
      const devAfter = parcel.listDevices().find((d) => d.id === 'dup-dev-1111');
      assert.equal(devAfter.pin, null);
      assert.equal(devAfter.authenticated, true);

      // Per-device pause/resume & global offline/online still work seamlessly
      parcel.setDeviceOffline('dup-dev-1111', true);
      assert.equal((await fetch(`${baseUrl}/api/files`, { headers: { Authorization: `Bearer ${approved.token}` } })).status, 403);
      parcel.setDeviceOffline('dup-dev-1111', false);
      assert.equal((await fetch(`${baseUrl}/api/files`, { headers: { Authorization: `Bearer ${approved.token}` } })).status, 200);

      parcel.setServerOnline(false);
      assert.equal((await fetch(`${baseUrl}/api/files`, { headers: { Authorization: `Bearer ${approved.token}` } })).status, 503);
      parcel.setServerOnline(true);
      assert.equal((await fetch(`${baseUrl}/api/files`, { headers: { Authorization: `Bearer ${approved.token}` } })).status, 200);

      ws3 = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
      await new Promise((r) => ws3.once('open', r));
      const re = await new Promise((r) => {
        ws3.on('message', (raw) => { const m = JSON.parse(raw); if (m.type === 'auth:success') r(m); });
        ws3.send(JSON.stringify({ type: 'hello', device: { id: 'dup-dev-1111', name: 'Dual Tab', kind: 'phone' }, token: approved.token }));
      });
      assert.equal(re.token, approved.token);
    } finally {
      ws1?.close();
      ws2?.close();
      ws3?.close();
      await parcel.close();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
