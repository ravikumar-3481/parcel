import readline from 'node:readline';

import QRCode from 'qrcode';

import {
  ANSI,
  compositeOverlay,
  drawBox,
  drawDivider,
  joinColumns,
  padRightVisible,
  renderBadge,
  renderButton,
  renderDropdownControl,
  renderDropdownMenu,
  renderInputField,
  renderKeyHints,
  renderProgressBar,
  renderSparkline,
  renderSpinner,
  renderTable,
  renderTabs,
  renderToast,
  stripAnsi,
  truncateText,
  visibleLength,
  wrapText,
} from './tui.js';

export const DASHBOARD_TABS = ['overview', 'devices', 'files', 'notes', 'logs', 'settings'];

export const MAX_DEVICE_OPTIONS = [0, 1, 2, 3, 4, 5, 8, 10];
export const TTL_OPTIONS = [0, 1, 6, 24, 72, 168];
export const MAX_SIZE_MB_OPTIONS = [100, 512, 1024, 2048, 5120, 10240];

export function getSettingsItems(config = {}) {
  const perms = config.permissions || {};
  const maxDev = Number(config.maxDevices) || 0;
  const ttl = Number(config.fileTtlHours) || 0;
  const maxMb = Number(config.maxFileSizeMb) || 5120;
  return [
    { key: 'hostName', label: 'Host name', type: 'text', value: config.hostName || 'Host Terminal' },
    { key: 'maxDevices', label: 'Device limit', type: 'cycle', value: maxDev === 0 ? 'No limit' : `${maxDev} max` },
    { key: 'requirePin', label: 'Require PIN for new devices', type: 'toggle', value: config.requirePin !== false },
    { key: 'autoApproveQr', label: 'Allow one-time QR auto-join', type: 'toggle', value: config.autoApproveQr !== false },
    { key: 'fileTtlHours', label: 'File auto-expiry (TTL)', type: 'cycle', value: ttl === 0 ? 'Off' : `${ttl}h` },
    { key: 'maxFileSizeMb', label: 'Max file size', type: 'cycle', value: maxMb >= 1024 ? `${(maxMb / 1024).toFixed(maxMb % 1024 === 0 ? 0 : 1)} GB` : `${maxMb} MB` },
    { key: 'permissions.allowUploads', label: 'Permission · Allow uploads', type: 'toggle', value: perms.allowUploads !== false },
    { key: 'permissions.allowDownloads', label: 'Permission · Allow downloads', type: 'toggle', value: perms.allowDownloads !== false },
    { key: 'permissions.allowDeletes', label: 'Permission · Allow deletes', type: 'toggle', value: perms.allowDeletes !== false },
    { key: 'permissions.allowNotes', label: 'Permission · Allow notes & links', type: 'toggle', value: perms.allowNotes !== false },
    { key: 'permissions.allowPrivateDrops', label: 'Permission · Allow private drops', type: 'toggle', value: perms.allowPrivateDrops !== false },
    { key: 'permissions.allowZipDownload', label: 'Permission · Allow ZIP download', type: 'toggle', value: perms.allowZipDownload !== false },
    { key: 'reset', label: 'Reset settings to defaults', type: 'action', danger: true, value: 'Reset' },
  ];
}

export function getQuickActions(serverOnline = true) {
  return [
    {
      id: 'toggleOnline',
      label: serverOnline ? 'Go offline (pause sharing)' : 'Go online (resume sharing)',
      danger: serverOnline,
    },
    { id: 'qr', label: 'Generate new one-time QR' },
    { id: 'note', label: 'Share a note or link' },
    { id: 'approve', label: 'Approve pending device' },
    { id: 'sweep', label: 'Sweep expired items' },
    { id: 'refresh', label: 'Refresh all data' },
    { id: 'clear', label: 'Clear file shelf', danger: true },
  ];
}

export const QUICK_ACTIONS = getQuickActions(true);

export const DEVICE_FILTERS = [
  { id: 'all', label: 'All devices' },
  { id: 'online', label: 'Online' },
  { id: 'pending', label: 'Pending PIN' },
  { id: 'paused', label: 'Paused/Off' },
  { id: 'offline', label: 'Offline token' },
];

export const DEVICE_SORTS = [
  { id: 'status', label: 'Status' },
  { id: 'name', label: 'Name' },
  { id: 'joined', label: 'Joined' },
];

export const FILE_FILTERS = [
  { id: 'all', label: 'All types' },
  { id: 'images', label: 'Images' },
  { id: 'docs', label: 'Docs' },
  { id: 'media', label: 'Media' },
  { id: 'other', label: 'Other' },
];

export const FILE_SORTS = [
  { id: 'newest', label: 'Newest' },
  { id: 'largest', label: 'Largest' },
  { id: 'name', label: 'Name' },
];

export const LOG_FILTERS = [
  { id: 'all', label: 'All logs' },
  { id: 'auth', label: 'Auth' },
  { id: 'files', label: 'Files' },
  { id: 'system', label: 'System' },
];

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const precision = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${Number(value.toFixed(precision))} ${units[unit]}`;
}

export function formatClock(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function clampIndex(idx, length) {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(Number(idx) || 0, length - 1));
}

function cycleArrayValue(arr, current, delta = 1) {
  const idx = arr.indexOf(current);
  if (idx < 0) return arr[0];
  return arr[(idx + delta + arr.length) % arr.length];
}

function fileCategory(file) {
  const type = String(file?.type || '').toLowerCase();
  if (type.startsWith('image/')) return 'images';
  if (type.startsWith('video/') || type.startsWith('audio/')) return 'media';
  if (
    type === 'application/pdf' ||
    type.startsWith('text/') ||
    type === 'application/json' ||
    type.includes('document') ||
    type.includes('spreadsheet') ||
    type.includes('presentation')
  ) {
    return 'docs';
  }
  return 'other';
}

function classifyLog(line) {
  const text = String(line || '').toLowerCase();
  if (/pin|verified|approved|rejected|revoked|device|qr link|offline|online|paused/.test(text)) return 'auth';
  if (/file|upload|download|delete|clear|expired|note|zip/.test(text)) return 'files';
  return 'system';
}

export function filterAndSortDevices(devices = [], filterId = 'all', sortId = 'status') {
  const filtered = devices.filter((d) => {
    if (filterId === 'online') return Boolean(d.online && !d.paused);
    if (filterId === 'pending') return Boolean(d.online && !d.authenticated && !d.hasToken && !d.paused);
    if (filterId === 'paused') return Boolean(d.paused);
    if (filterId === 'offline') return !d.online && !d.paused;
    return true;
  });
  return filtered.sort((a, b) => {
    if (sortId === 'name') return String(a.name || '').localeCompare(String(b.name || ''));
    if (sortId === 'joined') return String(b.joinedAt || '').localeCompare(String(a.joinedAt || ''));
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (Boolean(a.paused) !== Boolean(b.paused)) return a.paused ? 1 : -1;
    if (a.authenticated !== b.authenticated) return a.authenticated ? -1 : 1;
    return String(a.joinedAt || '').localeCompare(String(b.joinedAt || ''));
  });
}

export function filterAndSortFiles(files = [], filterId = 'all', sortId = 'newest') {
  const filtered = files.filter((f) => filterId === 'all' || fileCategory(f) === filterId);
  return filtered.sort((a, b) => {
    if (sortId === 'largest') return (Number(b.size) || 0) - (Number(a.size) || 0);
    if (sortId === 'name') return String(a.name || '').localeCompare(String(b.name || ''));
    return String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || ''));
  });
}

export function filterLogs(logs = [], filterId = 'all') {
  if (filterId === 'all') return logs;
  return logs.filter((entry) => classifyLog(entry.message) === filterId);
}

function getUnapprovedPending(pending = [], devices = []) {
  const verifiedIds = new Set();
  for (const d of devices) {
    if (d && (d.authenticated || d.hasToken || d.paused)) verifiedIds.add(d.id);
  }
  return pending.filter((p) => p && !verifiedIds.has(p.id));
}

function buildRecipientOptions(devices = []) {
  const opts = [{ id: '', label: 'Everyone' }];
  for (const d of devices) {
    if (d && (d.authenticated || d.hasToken) && !d.paused) {
      opts.push({ id: d.id, label: d.name || d.id });
    }
  }
  return opts;
}

function overlayDropdown(baseLines, menuLines, startX, startY, width) {
  const out = [...baseLines];
  const menuW = menuLines.reduce((m, l) => Math.max(m, visibleLength(l)), 0);
  for (let i = 0; i < menuLines.length; i += 1) {
    const rowIdx = startY + i;
    while (out.length <= rowIdx) out.push(' '.repeat(width));
    const plain = stripAnsi(out[rowIdx]).padEnd(width);
    const left = plain.slice(0, startX);
    const right = plain.slice(startX + menuW);
    out[rowIdx] = `${ANSI.subtle}${left}${ANSI.reset}${menuLines[i]}${ANSI.subtle}${right}${ANSI.reset}`;
  }
  return out;
}

/**
 * Pure renderer for the keyboard-driven Parcel terminal dashboard.
 */
export function renderDashboardView(state, { columns = 96, rows = 28 } = {}) {
  const width = Math.max(70, Math.min(126, Math.floor(columns) - 2));
  const maxHeight = Math.max(20, Math.floor(rows));
  const innerHeight = Math.max(12, maxHeight - 9);
  const wide = width >= 92;

  const config = state.config || {};
  const serverOnline = state.serverOnline !== false;
  const quickActions = getQuickActions(serverOnline);
  const devices = state.devices || [];
  const pending = getUnapprovedPending(state.pending || [], devices);
  const files = state.files || [];
  const notes = state.notes || [];
  const logs = state.logs || [];
  const storage = state.storage || null;
  const spinnerFrame = state.spinnerFrame || 0;
  const loadingLabel = state.loadingLabel || '';
  const activeTab = clampIndex(state.activeTab || 0, DASHBOARD_TABS.length);
  const tabName = DASHBOARD_TABS[activeTab];
  const clockText = state.clockText || formatClock();

  const lines = [];

  // ── Header Bar ──────────────────────────────────────────────────────────
  const liveBadge = serverOnline
    ? `${ANSI.green}● LIVE${ANSI.reset}`
    : `${ANSI.red}○ OFFLINE${ANSI.reset}`;
  const powerBtn = serverOnline
    ? renderButton('O: Offline', { tone: 'red' })
    : renderButton('O: Online', { tone: 'green' });
  const clockBadge = `${ANSI.bold}${ANSI.cream}${clockText}${ANSI.reset}`;
  const loaderInline = loadingLabel ? `  ${renderSpinner(spinnerFrame, loadingLabel)}` : '';
  const brand = `${ANSI.orange}▣${ANSI.reset}  ${ANSI.bold}${ANSI.cream}PARCEL${ANSI.reset}  ${ANSI.dim}${ANSI.muted}${truncateText(config.hostName || 'live console', 18)}${ANSI.reset}${loaderInline}`;
  const rightMeta = `${liveBadge}  ${powerBtn}  ${ANSI.subtle}│${ANSI.reset}  ${clockBadge}`;
  const gap = Math.max(1, width - visibleLength(brand) - visibleLength(rightMeta));
  lines.push(padRightVisible(`${brand}${' '.repeat(gap)}${rightMeta}`, width));

  // ── Tabs Bar (6 tabs) ───────────────────────────────────────────────────
  const tabs = [
    { label: 'Overview' },
    { label: 'Devices', badge: pending.length ? `${pending.length}!` : devices.length ? `(${devices.length})` : '' },
    { label: 'Files', badge: files.length ? `(${files.length})` : '' },
    { label: 'Notes', badge: notes.length ? `(${notes.length})` : '' },
    { label: 'Logs', badge: logs.length ? `(${logs.length})` : '' },
    { label: 'Settings' },
  ];
  const [tabRow, tabUnderline] = renderTabs(tabs, activeTab, width);
  lines.push(tabRow);
  lines.push(tabUnderline);

  // ── Optional Banner: Offline or Pending Verification ────────────────────
  if (!serverOnline) {
    lines.push(
      padRightVisible(
        `${ANSI.redBg} ${ANSI.red}${ANSI.bold}⏸ OFFLINE${ANSI.reset}${ANSI.redBg} ${ANSI.cream}Sharing is paused — press ${ANSI.bold}O${ANSI.reset}${ANSI.redBg}${ANSI.cream} to go back online (terminal stays open)${ANSI.reset}`,
        width
      )
    );
  } else if (pending.length > 0) {
    const newest = pending[0];
    const extra = pending.length > 1 ? ` (+${pending.length - 1})` : '';
    const rejectKey = tabName === 'notes' ? 'X' : 'N';
    lines.push(
      padRightVisible(
        `${ANSI.amberBg} ${ANSI.amber}${ANSI.bold}⚠ PENDING${ANSI.reset}` +
          `${ANSI.amberBg} ${ANSI.cream}${truncateText(newest.name, 22)}${extra} · PIN ${ANSI.bold}${newest.pin}${ANSI.reset}` +
          `${ANSI.amberBg}  ${ANSI.green}${ANSI.bold}[Y] Approve${ANSI.reset}` +
          `${ANSI.amberBg}  ${ANSI.red}${ANSI.bold}[${rejectKey}] Reject${ANSI.reset}`,
        width
      )
    );
  }

  lines.push('');

  // ── Body by Tab ─────────────────────────────────────────────────────────
  let bodyLines = [];

  if (tabName === 'overview') {
    const onlineCount = devices.filter((d) => d.online && !d.paused).length;
    const pausedCount = devices.filter((d) => d.paused).length;
    const totalBytes = files.reduce((s, f) => s + (Number(f.size) || 0), 0);
    const maxDevLabel = Number(config.maxDevices) > 0 ? `${config.maxDevices} max` : 'No limit';
    const usedRatio =
      storage && storage.totalBytes > 0
        ? Math.max(0, Math.min(1, (storage.totalBytes - storage.freeBytes) / storage.totalBytes))
        : 0;

    const leftWidth = wide ? Math.floor((width - 2) * 0.54) : width;
    const rightWidth = wide ? width - leftWidth - 2 : width;

    const statusText = serverOnline
      ? `${ANSI.green}${ANSI.bold}ONLINE${ANSI.reset} ${ANSI.subtle}(Limit: ${maxDevLabel})${ANSI.reset}`
      : `${ANSI.red}${ANSI.bold}OFFLINE${ANSI.reset} ${ANSI.subtle}(press O to resume)${ANSI.reset}`;

    const statsCard = drawBox(
      [
        `${ANSI.muted}State     ${ANSI.reset}${statusText}`,
        `${ANSI.muted}Local     ${ANSI.reset}${ANSI.bold}${ANSI.cream}http://localhost:${state.port || 3000}${ANSI.reset}`,
        `${ANSI.muted}Wi-Fi     ${ANSI.reset}${ANSI.bold}${ANSI.orangeSoft}${state.joinUrl || 'No LAN address'}${ANSI.reset}`,
        `${ANSI.orange}${ANSI.bold}${onlineCount}${ANSI.reset}${ANSI.muted} on${pausedCount ? ` · ${ANSI.red}${pausedCount} off${ANSI.reset}` : ''} · ${ANSI.cream}${ANSI.bold}${files.length}${ANSI.reset}${ANSI.muted} files (${formatBytes(totalBytes)}) · ${ANSI.cream}${ANSI.bold}${notes.length}${ANSI.reset}${ANSI.muted} notes${ANSI.reset}`,
      ],
      {
        width: leftWidth,
        title: `SERVER STATUS · ${truncateText(config.hostName || 'Host', 16)}`,
        borderColor: serverOnline ? ANSI.orange : ANSI.red,
        titleColor: serverOnline ? ANSI.orange : ANSI.red,
      }
    );

    const sparkWidth = Math.max(12, leftWidth - 16);
    const gaugeWidth = Math.max(10, leftWidth - 18);
    const metricsCard = drawBox(
      [
        `${ANSI.muted}Activity  ${ANSI.reset}${renderSparkline(state.activity || [], { width: sparkWidth, color: ANSI.orangeSoft })}`,
        storage
          ? renderProgressBar({
              ratio: usedRatio,
              width: gaugeWidth,
              label: 'Disk',
              fillColor: usedRatio > 0.85 ? ANSI.red : usedRatio > 0.65 ? ANSI.amber : ANSI.green,
            })
          : `${ANSI.muted}Disk      Unavailable${ANSI.reset}`,
      ],
      { width: leftWidth, title: 'LIVE METRICS', borderColor: ANSI.subtle, titleColor: ANSI.cream }
    );

    const qIdx = clampIndex(state.quickActionIndex || 0, quickActions.length);
    const actionInner = Math.max(14, leftWidth - 4);
    const quickLines = quickActions.map((opt, idx) => {
      const active = idx === qIdx && !state.modal;
      const ptr = active ? `${opt.danger ? ANSI.red : ANSI.orange}❯${ANSI.reset}` : ' ';
      const text = `${opt.danger && active ? ANSI.red : opt.danger ? ANSI.muted : ANSI.cream}${active ? ANSI.bold : ''}${truncateText(opt.label, actionInner - 4)}${ANSI.reset}`;
      const row = padRightVisible(`${ptr}  ${text}`, actionInner);
      return active ? `${opt.danger ? ANSI.redBg : ANSI.orangeBgStrong}${row}${ANSI.reset}` : row;
    });

    const quickCard = drawBox(quickLines, {
      width: leftWidth,
      title: 'QUICK ACTIONS (↑/↓ · Enter)',
      borderColor: ANSI.orangeSoft,
      titleColor: ANSI.orangeSoft,
    });

    const leftCol = [...statsCard, ...metricsCard, ...quickCard];

    const qrContent = [];
    if (state.loadingLabel && state.loadingLabel.toLowerCase().includes('qr')) {
      qrContent.push('');
      qrContent.push(renderSpinner(spinnerFrame, 'Generating one-time QR link…'));
      qrContent.push('');
    } else if (state.qrLines && state.qrLines.length > 0) {
      const maxQrLines = Math.max(6, leftCol.length - 5);
      for (const qLine of state.qrLines.slice(0, maxQrLines)) {
        qrContent.push(qLine);
      }
      qrContent.push('');
      qrContent.push(`${ANSI.subtle}One-time (15m) · G for new QR${ANSI.reset}`);
    } else {
      qrContent.push(`${ANSI.muted}No Wi-Fi QR available right now.${ANSI.reset}`);
      qrContent.push(`${ANSI.subtle}Connect to Wi-Fi or press G to retry.${ANSI.reset}`);
    }

    const rightCard = drawBox(qrContent, {
      width: rightWidth,
      title: 'INSTANT QR JOIN',
      badge: state.qrExpiresLabel ? `${ANSI.green}${state.qrExpiresLabel}${ANSI.reset}` : '',
      borderColor: ANSI.subtle,
      titleColor: ANSI.cream,
    });

    bodyLines = wide
      ? joinColumns(leftCol, rightCard, { leftWidth, rightWidth, gap: 2 })
      : [...leftCol, '', ...rightCard];
  } else if (tabName === 'devices') {
    const fDrop = renderDropdownControl({
      label: 'Filter',
      options: DEVICE_FILTERS,
      selectedIndex: state.deviceFilterIndex || 0,
      focused: state.focusArea === 'filter',
      open: state.dropdownOpen && state.activeDropdown === 'deviceFilter',
      width: 26,
    });
    const sDrop = renderDropdownControl({
      label: 'Sort',
      options: DEVICE_SORTS,
      selectedIndex: state.deviceSortIndex || 0,
      focused: state.focusArea === 'sort',
      open: state.dropdownOpen && state.activeDropdown === 'deviceSort',
      width: 22,
    });
    const maxDevLabel = Number(config.maxDevices) > 0 ? `${config.maxDevices} max` : 'No limit';
    const limitNote = `${ANSI.muted}Limit: ${ANSI.cream}${maxDevLabel}${ANSI.reset}`;
    const visibleDevices = filterAndSortDevices(
      devices,
      DEVICE_FILTERS[state.deviceFilterIndex || 0].id,
      DEVICE_SORTS[state.deviceSortIndex || 0].id
    );
    const sel = clampIndex(state.deviceIndex || 0, visibleDevices.length);
    const maxRows = Math.max(5, innerHeight - 4);
    const tableLines = renderTable({
      width,
      maxRows,
      rows: visibleDevices,
      selectedIndex: sel,
      focused: state.focusArea === 'list' && !state.dropdownOpen && !state.modal,
      emptyTitle: 'No matching devices.',
      emptyHint: 'Open Parcel on your laptop or phone, or change the filter dropdown.',
      columns: [
        { label: 'DEVICE', render: (d, active) => `${active ? ANSI.bold : ''}${ANSI.cream}${d.name || 'Unnamed'}${ANSI.reset}` },
        { label: 'TYPE', width: 8, render: (d) => `${ANSI.muted}${String(d.kind || 'device').toUpperCase()}${ANSI.reset}` },
        {
          label: 'STATUS',
          width: 20,
          render: (d) =>
            d.paused
              ? renderBadge('PAUSED · OFFLINE', 'red')
              : d.online && d.authenticated
                ? renderBadge('ONLINE · VERIFIED', 'green')
                : d.online && !d.hasToken
                  ? renderBadge('ONLINE · PENDING', 'amber')
                  : renderBadge('OFFLINE · TOKEN', 'muted'),
        },
        {
          label: 'PIN',
          width: 8,
          render: (d) =>
            d.online && !d.authenticated && !d.hasToken && !d.paused && d.pin
              ? `${ANSI.bold}${ANSI.amber}${d.pin}${ANSI.reset}`
              : d.authenticated || d.hasToken
                ? `${ANSI.green}✓ Auth${ANSI.reset}`
                : `${ANSI.subtle}—${ANSI.reset}`,
        },
        { label: 'ID', width: 10, render: (d) => `${ANSI.subtle}${String(d.id || '').slice(0, 10)}${ANSI.reset}` },
      ],
    });
    bodyLines = [padRightVisible(`${fDrop}  ${sDrop}   ${limitNote}`, width), '', ...tableLines];

    if (state.dropdownOpen && state.activeDropdown === 'deviceFilter') {
      const menu = renderDropdownMenu({
        title: 'Filter Devices',
        options: DEVICE_FILTERS,
        selectedIndex: state.deviceFilterIndex || 0,
        cursorIndex: clampIndex(state.dropdownCursor || 0, DEVICE_FILTERS.length),
        width: 26,
      });
      bodyLines = overlayDropdown(bodyLines, menu, 0, 1, width);
    } else if (state.dropdownOpen && state.activeDropdown === 'deviceSort') {
      const menu = renderDropdownMenu({
        title: 'Sort Devices',
        options: DEVICE_SORTS,
        selectedIndex: state.deviceSortIndex || 0,
        cursorIndex: clampIndex(state.dropdownCursor || 0, DEVICE_SORTS.length),
        width: 22,
      });
      bodyLines = overlayDropdown(bodyLines, menu, 28, 1, width);
    }
  } else if (tabName === 'files') {
    const fDrop = renderDropdownControl({
      label: 'Type',
      options: FILE_FILTERS,
      selectedIndex: state.fileFilterIndex || 0,
      focused: state.focusArea === 'filter',
      open: state.dropdownOpen && state.activeDropdown === 'fileFilter',
      width: 24,
    });
    const sDrop = renderDropdownControl({
      label: 'Sort',
      options: FILE_SORTS,
      selectedIndex: state.fileSortIndex || 0,
      focused: state.focusArea === 'sort',
      open: state.dropdownOpen && state.activeDropdown === 'fileSort',
      width: 22,
    });
    const totalBytes = files.reduce((s, f) => s + (Number(f.size) || 0), 0);
    const summary = `${ANSI.muted}${files.length} total · ${formatBytes(totalBytes)}${ANSI.reset}`;
    const visibleFiles = filterAndSortFiles(
      files,
      FILE_FILTERS[state.fileFilterIndex || 0].id,
      FILE_SORTS[state.fileSortIndex || 0].id
    );
    const sel = clampIndex(state.fileIndex || 0, visibleFiles.length);
    const maxRows = Math.max(5, innerHeight - 4);
    const tableLines = renderTable({
      width,
      maxRows,
      rows: visibleFiles,
      selectedIndex: sel,
      focused: state.focusArea === 'list' && !state.dropdownOpen && !state.modal,
      emptyTitle: 'The parcel shelf is empty.',
      emptyHint: 'Drop a file in the browser or change the type filter.',
      columns: [
        { label: 'FILE', render: (f, active) => `${active ? ANSI.bold : ''}${ANSI.cream}${f.name || 'untitled'}${ANSI.reset}` },
        { label: 'SIZE', width: 10, align: 'right', render: (f) => `${ANSI.orangeSoft}${formatBytes(Number(f.size) || 0)}${ANSI.reset}` },
        { label: 'FROM', width: 16, render: (f) => `${ANSI.muted}${f.uploader?.name || 'Someone'}${ANSI.reset}` },
        {
          label: 'VISIBILITY',
          width: 14,
          render: (f) => (f.recipient ? renderBadge(`For ${truncateText(f.recipient.name, 8)}`, 'orange') : renderBadge('Shared', 'green')),
        },
      ],
    });
    bodyLines = [padRightVisible(`${fDrop}  ${sDrop}   ${summary}`, width), '', ...tableLines];

    if (state.dropdownOpen && state.activeDropdown === 'fileFilter') {
      const menu = renderDropdownMenu({
        title: 'File Type',
        options: FILE_FILTERS,
        selectedIndex: state.fileFilterIndex || 0,
        cursorIndex: clampIndex(state.dropdownCursor || 0, FILE_FILTERS.length),
        width: 24,
      });
      bodyLines = overlayDropdown(bodyLines, menu, 0, 1, width);
    } else if (state.dropdownOpen && state.activeDropdown === 'fileSort') {
      const menu = renderDropdownMenu({
        title: 'Sort Files',
        options: FILE_SORTS,
        selectedIndex: state.fileSortIndex || 0,
        cursorIndex: clampIndex(state.dropdownCursor || 0, FILE_SORTS.length),
        width: 22,
      });
      bodyLines = overlayDropdown(bodyLines, menu, 26, 1, width);
    }
  } else if (tabName === 'notes') {
    const header = `${ANSI.muted}Shared notes & links (${notes.length})   ${ANSI.subtle}Press ${ANSI.cream}N${ANSI.subtle} to compose & choose recipient${ANSI.reset}`;
    const sel = clampIndex(state.noteIndex || 0, notes.length);
    const maxRows = Math.max(5, innerHeight - 3);
    const tableLines = renderTable({
      width,
      maxRows,
      rows: notes,
      selectedIndex: sel,
      focused: !state.modal,
      emptyTitle: 'No notes or links shared yet.',
      emptyHint: 'Press N to send a note or URL to everyone or a specific device.',
      columns: [
        { label: 'NOTE / LINK', render: (n, active) => `${active ? ANSI.bold : ''}${ANSI.cream}${String(n.text || '').replace(/\s+/g, ' ')}${ANSI.reset}` },
        { label: 'FROM', width: 15, render: (n) => `${ANSI.muted}${n.sender?.name || 'Host'}${ANSI.reset}` },
        {
          label: 'TO',
          width: 14,
          render: (n) => (n.recipient ? renderBadge(truncateText(n.recipient.name, 10), 'orange') : renderBadge('Everyone', 'green')),
        },
        {
          label: 'URLS',
          width: 5,
          align: 'right',
          render: (n) => `${n.urls?.length ? ANSI.blue : ANSI.subtle}${n.urls?.length || 0}${ANSI.reset}`,
        },
      ],
    });
    bodyLines = [padRightVisible(header, width), '', ...tableLines];
  } else if (tabName === 'logs') {
    const lDrop = renderDropdownControl({
      label: 'Level',
      options: LOG_FILTERS,
      selectedIndex: state.logFilterIndex || 0,
      focused: state.focusArea === 'filter',
      open: state.dropdownOpen && state.activeDropdown === 'logFilter',
      width: 24,
    });
    const filtered = filterLogs(logs, LOG_FILTERS[state.logFilterIndex || 0].id);
    const maxLogRows = Math.max(5, innerHeight - 3);
    const maxScroll = Math.max(0, filtered.length - maxLogRows);
    const safeScroll = Math.max(0, Math.min(state.logScroll || 0, maxScroll));
    const start = Math.max(0, filtered.length - maxLogRows - safeScroll);
    const slice = filtered.slice(start, start + maxLogRows);
    const logLines = slice.map((entry) => {
      const cat = classifyLog(entry.message);
      const badge =
        cat === 'auth'
          ? `${ANSI.orangeSoft}AUTH${ANSI.reset}`
          : cat === 'files'
            ? `${ANSI.green}FILE${ANSI.reset}`
            : `${ANSI.subtle}SYS ${ANSI.reset}`;
      return padRightVisible(`${ANSI.subtle}${entry.time}${ANSI.reset}  ${badge}  ${ANSI.cream}${entry.message}${ANSI.reset}`, width - 4);
    });
    while (logLines.length < maxLogRows) logLines.push('');
    const logBox = drawBox(logLines, {
      width,
      title: `LIVE EVENTS (${filtered.length})`,
      badge: safeScroll ? `${ANSI.amber}SCROLLED${ANSI.reset}` : `${ANSI.green}AUTO-SCROLL${ANSI.reset}`,
      borderColor: ANSI.subtle,
      titleColor: ANSI.cream,
    });
    bodyLines = [padRightVisible(lDrop, width), '', ...logBox];

    if (state.dropdownOpen && state.activeDropdown === 'logFilter') {
      const menu = renderDropdownMenu({
        title: 'Log Level',
        options: LOG_FILTERS,
        selectedIndex: state.logFilterIndex || 0,
        cursorIndex: clampIndex(state.dropdownCursor || 0, LOG_FILTERS.length),
        width: 24,
      });
      bodyLines = overlayDropdown(bodyLines, menu, 0, 1, width);
    }
  } else if (tabName === 'settings') {
    const items = getSettingsItems(config);
    const sel = clampIndex(state.settingsIndex || 0, items.length);
    const inner = Math.max(30, width - 4);
    const rowsView = items.map((item, idx) => {
      const active = idx === sel && !state.modal;
      const ptr = active ? `${item.danger ? ANSI.red : ANSI.orange}❯${ANSI.reset}` : ' ';
      const label = `${item.danger && active ? ANSI.red : ANSI.cream}${active ? ANSI.bold : ''}${item.label}${ANSI.reset}`;
      let val;
      if (item.type === 'toggle') {
        val = item.value
          ? `${ANSI.greenBg}${ANSI.green}${ANSI.bold} ON  ${ANSI.reset}`
          : `${ANSI.redBg}${ANSI.red}${ANSI.bold} OFF ${ANSI.reset}`;
      } else if (item.type === 'action') {
        val = `${ANSI.redBg}${ANSI.red}${ANSI.bold} ${item.value} ${ANSI.reset}`;
      } else {
        val = `${ANSI.orangeBgStrong}${ANSI.cream}${ANSI.bold} ${truncateText(item.value, 24)} ${ANSI.reset}`;
      }
      const gapLen = Math.max(2, inner - 3 - visibleLength(item.label) - visibleLength(val));
      const row = `${ptr}  ${label}${' '.repeat(gapLen)}${val}`;
      return active ? `${ANSI.orangeBg}${padRightVisible(row, inner)}${ANSI.reset}` : padRightVisible(row, inner);
    });
    const configPathHint = state.configPath ? truncateText(state.configPath, width - 24) : 'device/config.json';
    const settingsBox = drawBox(
      [
        ...rowsView,
        '',
        `${ANSI.subtle}Saved automatically to ${ANSI.muted}${configPathHint}${ANSI.reset}`,
      ],
      {
        width,
        title: 'HOST TERMINAL SETTINGS & PERMISSIONS',
        borderColor: ANSI.orangeSoft,
        titleColor: ANSI.orangeSoft,
      }
    );
    bodyLines = settingsBox;
  }

  const footerReserve = 2;
  const availBody = Math.max(4, maxHeight - lines.length - footerReserve);
  const finalBody = bodyLines.slice(0, availBody);
  for (const b of finalBody) lines.push(padRightVisible(b, width));
  while (lines.length < maxHeight - footerReserve) lines.push('');

  // ── Toast & Keybind Footer ──────────────────────────────────────────────
  if (state.toast) {
    lines.push(padRightVisible(renderToast(state.toast), width));
  } else {
    lines.push(drawDivider(width, ANSI.subtle));
  }

  let hints;
  if (state.modal) {
    hints = state.modal.type === 'composeNote'
      ? [['←/→', 'Recipient'], ['Enter', 'Send'], ['Esc', 'Cancel']]
      : [['Esc', 'Cancel'], ['Enter', 'Confirm']];
  } else if (state.dropdownOpen) {
    hints = [['↑/↓', 'Move'], ['Enter', 'Select'], ['Esc', 'Close']];
  } else if (tabName === 'overview') {
    hints = [['↑/↓', 'Actions'], ['Enter', 'Run'], ['O', serverOnline ? 'Offline' : 'Online'], ['1-6/Tab', 'Tabs'], ['Q', 'Quit']];
  } else if (tabName === 'devices') {
    hints = [['F', 'Filter ▾'], ['S', 'Sort ▾'], ['P', 'Pause/On'], ['Enter', 'Manage'], ['O', serverOnline ? 'Off' : 'On']];
  } else if (tabName === 'files') {
    hints = [['F', 'Type ▾'], ['S', 'Sort ▾'], ['Enter', 'Delete'], ['C', 'Clear'], ['O', serverOnline ? 'Off' : 'On']];
  } else if (tabName === 'notes') {
    hints = [['N', 'New note'], ['D', 'Delete'], ['R', 'Refresh'], ['O', serverOnline ? 'Off' : 'On'], ['Q', 'Quit']];
  } else if (tabName === 'settings') {
    hints = [['↑/↓', 'Select'], ['←/→/Enter', 'Change'], ['1-6/Tab', 'Tabs'], ['Q', 'Quit']];
  } else {
    hints = [['F', 'Level ▾'], ['↑/↓', 'Scroll'], ['R', 'Latest'], ['O', serverOnline ? 'Off' : 'On'], ['Q', 'Quit']];
  }
  lines.push(padRightVisible(renderKeyHints(hints), width));

  // ── Modal Overlay ───────────────────────────────────────────────────────
  if (state.modal) {
    const modalW = Math.min(64, width - 6);
    let modalLines = [];

    if (state.modal.type === 'composeNote') {
      const recips = state.modal.recipients || [{ id: '', label: 'Everyone' }];
      const rIdx = clampIndex(state.modal.recipientIndex || 0, recips.length);
      const selectedRecip = recips[rIdx] || { id: '', label: 'Everyone' };
      const recipLine =
        `${ANSI.muted}Send to: ${ANSI.reset}` +
        `${ANSI.orangeBgStrong} ${ANSI.orange}◀${ANSI.reset}${ANSI.orangeBgStrong} ${ANSI.bold}${ANSI.cream}${truncateText(selectedRecip.label, 28)}${ANSI.reset}${ANSI.orangeBgStrong} ${ANSI.orange}▶${ANSI.reset}${ANSI.orangeBgStrong} ${ANSI.reset}` +
        `${ANSI.subtle} (${rIdx + 1}/${recips.length})${ANSI.reset}`;

      modalLines = drawBox(
        [
          recipLine,
          '',
          ...renderInputField({
            value: state.modal.value || '',
            placeholder: 'Paste a URL or type a message…',
            focused: true,
            width: modalW - 4,
            error: state.modal.error || '',
          }),
          '',
          `${ANSI.orangeBg} ${ANSI.bold}${ANSI.cream}←/→/Tab${ANSI.reset} ${ANSI.muted}Recipient${ANSI.reset}  ${ANSI.orangeBg} ${ANSI.bold}${ANSI.cream}Enter${ANSI.reset} ${ANSI.muted}Send${ANSI.reset}  ${ANSI.orangeBg} ${ANSI.bold}${ANSI.cream}Esc${ANSI.reset} ${ANSI.muted}Cancel${ANSI.reset}`,
        ],
        { width: modalW, title: 'SHARE NOTE / LINK', borderColor: ANSI.orange, titleColor: ANSI.orange, bg: ANSI.surfaceBg }
      );
    } else if (state.modal.type === 'editHostName') {
      modalLines = drawBox(
        [
          `${ANSI.muted}Enter the new name for this host terminal:${ANSI.reset}`,
          '',
          ...renderInputField({
            value: state.modal.value || '',
            placeholder: 'e.g. Ravi’s Laptop',
            focused: true,
            width: modalW - 4,
            error: state.modal.error || '',
          }),
          '',
          `${ANSI.orangeBg} ${ANSI.bold}${ANSI.cream}Enter${ANSI.reset} ${ANSI.muted}Save${ANSI.reset}   ${ANSI.orangeBg} ${ANSI.bold}${ANSI.cream}Ctrl+U${ANSI.reset} ${ANSI.muted}Clear${ANSI.reset}   ${ANSI.orangeBg} ${ANSI.bold}${ANSI.cream}Esc${ANSI.reset} ${ANSI.muted}Cancel${ANSI.reset}`,
        ],
        { width: modalW, title: 'RENAME HOST TERMINAL', borderColor: ANSI.orange, titleColor: ANSI.orange, bg: ANSI.surfaceBg }
      );
    } else if (state.modal.type === 'confirm') {
      const desc = wrapText(state.modal.description || 'Are you sure?', modalW - 6);
      const opts = [
        { label: state.modal.confirmLabel || 'Yes, continue', danger: Boolean(state.modal.danger) },
        { label: 'Cancel', danger: false },
      ];
      modalLines = drawBox(
        [
          ...desc.map((d) => `${ANSI.cream}${d}${ANSI.reset}`),
          '',
          ...opts.map((opt, idx) => {
            const active = idx === (state.modal.cursor ?? 1);
            const ptr = active ? `${opt.danger ? ANSI.red : ANSI.orange}❯${ANSI.reset}` : ' ';
            const bg = active ? (opt.danger ? ANSI.redBg : ANSI.orangeBgStrong) : '';
            const txt = `${opt.danger && active ? ANSI.red : ANSI.cream}${active ? ANSI.bold : ''}${opt.label}${ANSI.reset}`;
            return `${bg} ${ptr}  ${txt} ${ANSI.reset}`;
          }),
        ],
        {
          width: modalW,
          title: state.modal.title || 'CONFIRM',
          borderColor: state.modal.danger ? ANSI.red : ANSI.orange,
          titleColor: state.modal.danger ? ANSI.red : ANSI.orange,
          bg: ANSI.surfaceBg,
        }
      );
    } else if (state.modal.type === 'deviceAction') {
      const d = state.modal.device;
      const isPending = Boolean(d?.online && !d?.authenticated && !d?.hasToken);
      const isPaused = Boolean(d?.paused);
      const opts = isPending
        ? [
            { label: `Approve device now (PIN ${d.pin || '—'})`, id: 'approve' },
            { label: 'Reject & disconnect', id: 'reject', danger: true },
            { label: 'Cancel', id: 'cancel' },
          ]
        : [
            {
              label: isPaused ? 'Bring device online (allow reconnect)' : 'Set device offline (pause access)',
              id: isPaused ? 'resume' : 'pause',
              danger: !isPaused,
            },
            { label: 'Revoke access & delete token', id: 'revoke', danger: true },
            { label: 'Cancel', id: 'cancel' },
          ];
      modalLines = drawBox(
        [
          `${ANSI.bold}${ANSI.cream}${truncateText(d?.name || 'Unnamed', modalW - 14)}${ANSI.reset}  ${ANSI.muted}[${String(d?.kind || 'device').toUpperCase()}]${ANSI.reset}`,
          `${ANSI.subtle}ID: ${d?.id || '—'}${ANSI.reset}`,
          '',
          ...opts.map((opt, idx) => {
            const active = idx === clampIndex(state.modal.cursor ?? 0, opts.length);
            const ptr = active ? `${opt.danger ? ANSI.red : ANSI.orange}❯${ANSI.reset}` : ' ';
            const bg = active ? (opt.danger ? ANSI.redBg : ANSI.orangeBgStrong) : '';
            const col = opt.id === 'approve' || opt.id === 'resume' ? ANSI.green : opt.danger ? ANSI.red : ANSI.cream;
            return `${bg} ${ptr}  ${active ? ANSI.bold : ''}${col}${opt.label}${ANSI.reset} ${ANSI.reset}`;
          }),
        ],
        { width: modalW, title: 'MANAGE DEVICE', borderColor: ANSI.orange, titleColor: ANSI.orange, bg: ANSI.surfaceBg }
      );
    }

    return compositeOverlay(lines, modalLines, { width, height: lines.length }).join('\n');
  }

  return lines.join('\n');
}

/**
 * Starts the interactive keyboard-driven full-screen Parcel dashboard.
 */
export function openDashboard({
  parcel,
  logs = [],
  activity = [],
  onShutdown,
  input = process.stdin,
  output = process.stdout,
}) {
  return new Promise((resolve) => {
    readline.emitKeypressEvents(input);
    const wasRaw = Boolean(input.isRaw);
    input.setRawMode(true);
    input.resume();

    const state = {
      activeTab: 0,
      focusArea: 'list',
      dropdownOpen: false,
      activeDropdown: null,
      dropdownCursor: 0,
      quickActionIndex: 0,
      deviceFilterIndex: 0,
      deviceSortIndex: 0,
      deviceIndex: 0,
      fileFilterIndex: 0,
      fileSortIndex: 0,
      fileIndex: 0,
      noteIndex: 0,
      logFilterIndex: 0,
      logScroll: 0,
      settingsIndex: 0,
      config: typeof parcel.getConfig === 'function' ? parcel.getConfig() : {},
      configPath: parcel.configPath || 'device/config.json',
      serverOnline: typeof parcel.isServerOnline === 'function' ? parcel.isServerOnline() : true,
      devices: [],
      pending: [],
      files: [],
      notes: [],
      logs,
      activity,
      storage: null,
      port: parcel.getPort(),
      joinUrl: parcel.resolveJoinUrl(),
      clockText: formatClock(),
      qrLines: [],
      qrExpiresLabel: '',
      spinnerFrame: 0,
      loadingLabel: '',
      toast: null,
      modal: null,
    };

    let finished = false;
    let refreshing = false;
    let toastTimer = null;
    let spinnerTimer = null;
    let loadingCounter = 0;

    function showToast(message, tone = 'info', durationMs = 3500) {
      if (toastTimer) clearTimeout(toastTimer);
      state.toast = { message, tone };
      toastTimer = setTimeout(() => {
        state.toast = null;
        render();
      }, durationMs);
      toastTimer.unref?.();
      render();
    }

    function clearApprovalNotifications(deviceName = '') {
      const needle = String(deviceName || '').toLowerCase();
      for (let i = state.logs.length - 1; i >= 0; i -= 1) {
        const msg = String(state.logs[i]?.message || '');
        if (msg.startsWith('Device PIN —') && (!needle || msg.toLowerCase().includes(needle))) {
          state.logs.splice(i, 1);
        }
      }
      if (state.toast && /pin|pending|approve/i.test(state.toast.message)) {
        if (toastTimer) clearTimeout(toastTimer);
        state.toast = null;
      }
    }

    function setLoading(label) {
      loadingCounter += 1;
      state.loadingLabel = label;
      if (!spinnerTimer) {
        spinnerTimer = setInterval(() => {
          if (finished) return;
          state.spinnerFrame += 1;
          render();
        }, 85);
        spinnerTimer.unref?.();
      }
      render();
    }

    function clearLoading() {
      loadingCounter = Math.max(0, loadingCounter - 1);
      if (loadingCounter === 0) {
        state.loadingLabel = '';
        if (spinnerTimer) {
          clearInterval(spinnerTimer);
          spinnerTimer = null;
        }
      }
      render();
    }

    async function generateQr() {
      const created = parcel.createJoinUrl();
      if (!created?.url) {
        state.qrLines = [];
        state.qrExpiresLabel = '';
        return false;
      }
      try {
        const raw = await QRCode.toString(created.url, {
          type: 'terminal',
          small: true,
          errorCorrectionLevel: 'L',
          margin: 1,
        });
        state.qrLines = raw.trimEnd().split('\n');
        state.qrExpiresLabel = '15m ONE-TIME';
        return true;
      } catch {
        state.qrLines = [];
        return false;
      }
    }

    function openComposeNoteModal() {
      const recipients = buildRecipientOptions(state.devices);
      state.modal = {
        type: 'composeNote',
        value: '',
        error: '',
        recipients,
        recipientIndex: 0,
      };
      render();
    }

    function clampAllIndexes() {
      const vd = filterAndSortDevices(state.devices, DEVICE_FILTERS[state.deviceFilterIndex].id, DEVICE_SORTS[state.deviceSortIndex].id);
      state.deviceIndex = clampIndex(state.deviceIndex, vd.length);
      const vf = filterAndSortFiles(state.files, FILE_FILTERS[state.fileFilterIndex].id, FILE_SORTS[state.fileSortIndex].id);
      state.fileIndex = clampIndex(state.fileIndex, vf.length);
      state.noteIndex = clampIndex(state.noteIndex, state.notes.length);
      const qa = getQuickActions(state.serverOnline);
      state.quickActionIndex = clampIndex(state.quickActionIndex, qa.length);
      const si = getSettingsItems(state.config);
      state.settingsIndex = clampIndex(state.settingsIndex, si.length);
      if (state.modal?.type === 'deviceAction' && state.modal.device) {
        const fresh = state.devices.find((d) => d.id === state.modal.device.id);
        if (fresh) state.modal.device = fresh;
        else state.modal = null;
      }
    }

    async function refreshData({ withLoader = false, regenQr = false } = {}) {
      if (refreshing && !regenQr && !withLoader) return;
      refreshing = true;
      if (withLoader) setLoading('Refreshing…');
      try {
        if (typeof parcel.getConfig === 'function') state.config = parcel.getConfig();
        state.serverOnline = typeof parcel.isServerOnline === 'function' ? parcel.isServerOnline() : true;
        state.devices = parcel.listDevices();
        state.pending = getUnapprovedPending(parcel.listPendingDevices(), state.devices);
        state.files = parcel.listFiles();
        state.notes = parcel.listNotes();
        state.storage = await parcel.getStorageInfo();
        state.joinUrl = parcel.resolveJoinUrl();
        state.clockText = formatClock();
        // Clean any leftover approval logs for devices now verified.
        for (const d of state.devices) {
          if (d.authenticated || d.hasToken) clearApprovalNotifications(d.name);
        }
        clampAllIndexes();
        if (regenQr) {
          setLoading('Generating QR link…');
          try {
            await generateQr();
          } finally {
            clearLoading();
          }
        }
      } finally {
        refreshing = false;
        if (withLoader) clearLoading();
        else render();
      }
    }

    function render() {
      if (finished) return;
      state.clockText = formatClock();
      const frame = renderDashboardView(state, {
        columns: output.columns || 96,
        rows: output.rows || 28,
      });
      output.write(`${ANSI.cursorHome}${frame}${ANSI.clearToEnd}`);
    }

    function cleanup() {
      if (finished) return;
      finished = true;
      clearInterval(tickTimer);
      clearInterval(clockTimer);
      if (spinnerTimer) clearInterval(spinnerTimer);
      if (toastTimer) clearTimeout(toastTimer);
      input.off('keypress', onKeypress);
      output.off('resize', render);
      output.write(`${ANSI.cursorShow}${ANSI.altLeave}`);
      try {
        input.setRawMode(wasRaw);
      } catch {
        // Ignore if detached.
      }
      resolve();
    }

    async function applySettingChange(item, delta = 1) {
      if (typeof parcel.updateConfig !== 'function') return;
      if (item.key === 'hostName') {
        state.modal = {
          type: 'editHostName',
          value: state.config.hostName || 'Host Terminal',
          error: '',
        };
        render();
        return;
      }
      if (item.key === 'reset') {
        state.modal = {
          type: 'confirm',
          title: 'RESET SETTINGS',
          description: 'Reset all terminal settings and permissions in device/config.json to defaults?',
          confirmLabel: 'Yes, reset defaults',
          danger: true,
          cursor: 1,
          onConfirm: async () => {
            state.config = await parcel.resetConfig();
            showToast('Settings reset to defaults', 'success');
          },
        };
        render();
        return;
      }
      if (item.key === 'maxDevices') {
        const next = cycleArrayValue(MAX_DEVICE_OPTIONS, Number(state.config.maxDevices) || 0, delta);
        state.config = await parcel.updateConfig({ maxDevices: next });
        showToast(`Device limit: ${next === 0 ? 'No limit' : `${next} max`}`, 'success');
        return;
      }
      if (item.key === 'fileTtlHours') {
        const next = cycleArrayValue(TTL_OPTIONS, Number(state.config.fileTtlHours) || 0, delta);
        state.config = await parcel.updateConfig({ fileTtlHours: next });
        showToast(`Auto-expiry: ${next === 0 ? 'Off' : `${next}h`}`, 'success');
        return;
      }
      if (item.key === 'maxFileSizeMb') {
        const next = cycleArrayValue(MAX_SIZE_MB_OPTIONS, Number(state.config.maxFileSizeMb) || 5120, delta);
        state.config = await parcel.updateConfig({ maxFileSizeMb: next });
        showToast(`Max file size: ${next} MB`, 'success');
        return;
      }
      if (item.key.startsWith('permissions.')) {
        const permKey = item.key.slice('permissions.'.length);
        const current = Boolean(state.config.permissions?.[permKey] !== false);
        state.config = await parcel.updateConfig({ permissions: { [permKey]: !current } });
        showToast(`${item.label.replace('Permission · ', '')}: ${!current ? 'ON' : 'OFF'}`, 'success');
        return;
      }
      if (item.type === 'toggle') {
        const current = Boolean(state.config[item.key] !== false);
        state.config = await parcel.updateConfig({ [item.key]: !current });
        showToast(`${item.label}: ${!current ? 'ON' : 'OFF'}`, 'success');
      }
    }

    async function toggleServerOnline() {
      if (typeof parcel.setServerOnline !== 'function') return;
      const res = parcel.setServerOnline(!state.serverOnline);
      state.serverOnline = res.online;
      await refreshData();
      if (res.online) {
        showToast('Parcel is ONLINE — accepting connections', 'success');
      } else {
        showToast(`Parcel is OFFLINE (${res.disconnected} disconnected) — press O to resume`, 'warning', 4500);
      }
    }

    async function toggleSelectedDeviceOffline(device) {
      if (!device || typeof parcel.setDeviceOffline !== 'function') return;
      if (device.online && !device.authenticated && !device.hasToken) {
        showToast('Approve or reject pending device first', 'warning');
        return;
      }
      const res = parcel.setDeviceOffline(device.id, !device.paused);
      await refreshData();
      if (res.ok) {
        showToast(
          res.paused ? `${res.name} set OFFLINE (paused)` : `${res.name} is back ONLINE`,
          res.paused ? 'warning' : 'success'
        );
      }
    }

    function getDropdownSpec(id) {
      if (id === 'deviceFilter') return { options: DEVICE_FILTERS, get: () => state.deviceFilterIndex, set: (v) => { state.deviceFilterIndex = v; state.deviceIndex = 0; } };
      if (id === 'deviceSort') return { options: DEVICE_SORTS, get: () => state.deviceSortIndex, set: (v) => { state.deviceSortIndex = v; } };
      if (id === 'fileFilter') return { options: FILE_FILTERS, get: () => state.fileFilterIndex, set: (v) => { state.fileFilterIndex = v; state.fileIndex = 0; } };
      if (id === 'fileSort') return { options: FILE_SORTS, get: () => state.fileSortIndex, set: (v) => { state.fileSortIndex = v; } };
      if (id === 'logFilter') return { options: LOG_FILTERS, get: () => state.logFilterIndex, set: (v) => { state.logFilterIndex = v; state.logScroll = 0; } };
      return null;
    }

    function openDropdown(id) {
      const spec = getDropdownSpec(id);
      if (!spec) return;
      if (state.dropdownOpen && state.activeDropdown === id) {
        state.dropdownOpen = false;
        state.activeDropdown = null;
        render();
        return;
      }
      state.dropdownOpen = true;
      state.activeDropdown = id;
      state.dropdownCursor = clampIndex(spec.get(), spec.options.length);
      render();
    }

    async function runQuickAction(actionId) {
      if (actionId === 'toggleOnline') {
        await toggleServerOnline();
      } else if (actionId === 'qr') {
        await refreshData({ regenQr: true });
        showToast('New one-time QR link generated (15 min)', 'success');
      } else if (actionId === 'note') {
        openComposeNoteModal();
      } else if (actionId === 'approve') {
        const res = parcel.approvePendingDevice();
        if (res.ok) {
          clearApprovalNotifications(res.device.name);
          await refreshData();
          showToast(`Approved ${res.device.name}`, 'success');
        } else {
          showToast(res.reason || 'No pending devices waiting', 'warning');
        }
      } else if (actionId === 'sweep') {
        setLoading('Sweeping expired items…');
        try {
          await parcel.sweepExpired();
        } finally {
          clearLoading();
        }
        await refreshData();
        showToast('Expired items swept', 'success');
      } else if (actionId === 'refresh') {
        await refreshData({ withLoader: true });
        showToast('Dashboard refreshed', 'info');
      } else if (actionId === 'clear') {
        state.modal = {
          type: 'confirm',
          title: 'CLEAR SHELF',
          description: `Remove all ${state.files.length} shared file(s) from Parcel? This deletes them from disk.`,
          confirmLabel: 'Yes, clear all files',
          danger: true,
          cursor: 1,
          onConfirm: async () => {
            setLoading('Clearing shelf…');
            try {
              await parcel.clearAllFiles();
            } finally {
              clearLoading();
            }
            await refreshData();
            showToast('Cleared file shelf', 'success');
          },
        };
        render();
      }
    }

    async function confirmDeviceActionOption(cursor) {
      const m = state.modal;
      if (!m || m.type !== 'deviceAction') return;
      const d = m.device;
      const isPending = Boolean(d?.online && !d?.authenticated && !d?.hasToken);
      const isPaused = Boolean(d?.paused);
      if (isPending) {
        if (cursor === 0) {
          const res = parcel.approvePendingDevice(d.id);
          state.modal = null;
          if (res.ok) clearApprovalNotifications(res.device.name);
          await refreshData();
          showToast(res.ok ? `Approved ${res.device.name}` : (res.reason || 'Device no longer pending'), res.ok ? 'success' : 'error');
        } else if (cursor === 1) {
          const res = parcel.rejectPendingDevice(d.id);
          state.modal = null;
          if (res.ok) clearApprovalNotifications(res.name);
          await refreshData();
          showToast(res.ok ? `Rejected ${res.name}` : 'Device no longer pending', res.ok ? 'warning' : 'error');
        } else {
          state.modal = null;
          render();
        }
      } else if (cursor === 0) {
        state.modal = null;
        await toggleSelectedDeviceOffline({ ...d, paused: isPaused });
      } else if (cursor === 1) {
        state.modal = {
          type: 'confirm',
          title: 'REVOKE ACCESS',
          description: `Disconnect ${d.name} and invalidate its saved access token?`,
          confirmLabel: 'Yes, revoke access',
          danger: true,
          cursor: 1,
          onConfirm: async () => {
            const res = parcel.revokeDevice(d.id);
            await refreshData();
            showToast(res.ok ? `Revoked ${res.name}` : 'Device already gone', res.ok ? 'success' : 'error');
          },
        };
        render();
      } else {
        state.modal = null;
        render();
      }
    }

    function openFileDeleteModal(target) {
      state.modal = {
        type: 'confirm',
        title: 'DELETE FILE',
        description: `Permanently delete "${target.name}" for everyone?`,
        confirmLabel: 'Yes, delete file',
        danger: true,
        cursor: 1,
        onConfirm: async () => {
          setLoading('Deleting file…');
          try {
            await parcel.deleteFileById(target.id);
          } finally {
            clearLoading();
          }
          await refreshData();
          showToast(`Deleted ${truncateText(target.name, 26)}`, 'success');
        },
      };
      render();
    }

    async function handleModalKey(str, k) {
      const m = state.modal;
      if (m.type === 'composeNote') {
        if (k.name === 'escape') {
          state.modal = null;
          render();
          return;
        }
        if (k.name === 'left' || k.name === 'right' || k.name === 'tab') {
          const recips = m.recipients || [{ id: '', label: 'Everyone' }];
          const delta = k.name === 'left' || (k.name === 'tab' && k.shift) ? -1 : 1;
          m.recipientIndex = (m.recipientIndex + delta + recips.length) % recips.length;
          render();
          return;
        }
        if (k.ctrl && k.name === 'u') {
          m.value = '';
          m.error = '';
          render();
          return;
        }
        if (k.name === 'return' || k.name === 'enter') {
          const text = String(m.value || '').trim();
          if (!text) {
            m.error = 'Enter a message or URL first.';
            render();
            return;
          }
          const recips = m.recipients || [{ id: '', label: 'Everyone' }];
          const chosen = recips[clampIndex(m.recipientIndex || 0, recips.length)];
          setLoading('Sending note…');
          try {
            await parcel.addNoteFromHost(text, chosen?.id || null);
          } finally {
            clearLoading();
          }
          state.modal = null;
          await refreshData();
          showToast(
            chosen?.id ? `Note sent privately to ${chosen.label}` : 'Note broadcast to everyone',
            'success'
          );
          return;
        }
        if (k.name === 'backspace') {
          const chars = Array.from(m.value || '');
          chars.pop();
          m.value = chars.join('');
          m.error = '';
          render();
          return;
        }
        if (str && !k.ctrl && !k.meta && !/[\x00-\x1f\x7f]/.test(str)) {
          m.value = (m.value + str).slice(0, 1000);
          m.error = '';
          render();
        }
        return;
      }

      if (m.type === 'editHostName') {
        if (k.name === 'escape') {
          state.modal = null;
          render();
          return;
        }
        if (k.ctrl && k.name === 'u') {
          m.value = '';
          m.error = '';
          render();
          return;
        }
        if (k.name === 'return' || k.name === 'enter') {
          const nextName = String(m.value || '').trim();
          if (!nextName) {
            m.error = 'Host name cannot be empty.';
            render();
            return;
          }
          state.config = await parcel.updateConfig({ hostName: nextName });
          state.modal = null;
          showToast(`Host name set to "${state.config.hostName}"`, 'success');
          return;
        }
        if (k.name === 'backspace') {
          const chars = Array.from(m.value || '');
          chars.pop();
          m.value = chars.join('');
          m.error = '';
          render();
          return;
        }
        if (str && !k.ctrl && !k.meta && !/[\x00-\x1f\x7f]/.test(str)) {
          m.value = (m.value + str).slice(0, 40);
          m.error = '';
          render();
        }
        return;
      }

      if (m.type === 'confirm') {
        if (k.name === 'escape' || k.name === 'q') {
          state.modal = null;
          render();
          return;
        }
        if (k.name === 'up' || k.name === 'down' || k.name === 'k' || k.name === 'j') {
          m.cursor = m.cursor === 0 ? 1 : 0;
          render();
          return;
        }
        if (k.name === 'return' || k.name === 'enter') {
          const fn = m.cursor === 0 ? m.onConfirm : null;
          state.modal = null;
          render();
          if (fn) await fn();
        }
        return;
      }

      if (m.type === 'deviceAction') {
        const count = 3;
        if (k.name === 'escape' || k.name === 'q') {
          state.modal = null;
          render();
          return;
        }
        if (k.name === 'up' || k.name === 'k') {
          m.cursor = (m.cursor - 1 + count) % count;
          render();
          return;
        }
        if (k.name === 'down' || k.name === 'j') {
          m.cursor = (m.cursor + 1) % count;
          render();
          return;
        }
        if (k.name === 'return' || k.name === 'enter') {
          await confirmDeviceActionOption(m.cursor);
        }
      }
    }

    async function onKeypress(str, key) {
      if (finished) return;
      const k = key || {};
      if (k.ctrl && k.name === 'c') {
        cleanup();
        if (typeof onShutdown === 'function') onShutdown();
        return;
      }

      if (state.modal) {
        await handleModalKey(str, k);
        return;
      }

      if (state.dropdownOpen) {
        const spec = getDropdownSpec(state.activeDropdown);
        if (!spec) {
          state.dropdownOpen = false;
          render();
          return;
        }
        if (k.name === 'escape' || k.name === 'q') {
          state.dropdownOpen = false;
          state.activeDropdown = null;
          render();
          return;
        }
        if (k.name === 'up' || k.name === 'k') {
          state.dropdownCursor = (state.dropdownCursor - 1 + spec.options.length) % spec.options.length;
          render();
          return;
        }
        if (k.name === 'down' || k.name === 'j') {
          state.dropdownCursor = (state.dropdownCursor + 1) % spec.options.length;
          render();
          return;
        }
        if (k.name === 'return' || k.name === 'enter') {
          spec.set(state.dropdownCursor);
          state.dropdownOpen = false;
          state.activeDropdown = null;
          render();
          return;
        }
        return;
      }

      // Global shortcuts
      if (k.name === 'q') {
        cleanup();
        if (typeof onShutdown === 'function') onShutdown();
        return;
      }
      if (k.name === 'o') {
        await toggleServerOnline();
        return;
      }
      if (k.name === 'tab') {
        state.activeTab = (state.activeTab + (k.shift ? -1 : 1) + DASHBOARD_TABS.length) % DASHBOARD_TABS.length;
        state.focusArea = 'list';
        render();
        return;
      }
      if (['1', '2', '3', '4', '5', '6'].includes(str)) {
        state.activeTab = Number(str) - 1;
        state.focusArea = 'list';
        render();
        return;
      }
      if (k.name === 'y' && state.pending.length > 0) {
        const res = parcel.approvePendingDevice();
        if (res.ok) clearApprovalNotifications(res.device.name);
        await refreshData();
        showToast(res.ok ? `Approved ${res.device.name}` : (res.reason || 'No pending device'), res.ok ? 'success' : 'warning');
        return;
      }
      if (
        (k.name === 'x' || (k.name === 'n' && DASHBOARD_TABS[state.activeTab] !== 'notes')) &&
        state.pending.length > 0
      ) {
        const res = parcel.rejectPendingDevice();
        if (res.ok) clearApprovalNotifications(res.name);
        await refreshData();
        showToast(res.ok ? `Rejected ${res.name}` : 'No pending device', res.ok ? 'warning' : 'error');
        return;
      }
      if (k.name === 'r') {
        state.logScroll = 0;
        await refreshData({ withLoader: true });
        showToast('Refreshed', 'info', 2000);
        return;
      }

      const tab = DASHBOARD_TABS[state.activeTab];

      if (tab === 'overview') {
        const quickActions = getQuickActions(state.serverOnline);
        if (k.name === 'g') {
          await refreshData({ regenQr: true });
          showToast('New one-time QR link generated (15 min)', 'success');
        } else if (k.name === 'up' || k.name === 'k') {
          state.quickActionIndex = (state.quickActionIndex - 1 + quickActions.length) % quickActions.length;
          render();
        } else if (k.name === 'down' || k.name === 'j') {
          state.quickActionIndex = (state.quickActionIndex + 1) % quickActions.length;
          render();
        } else if (k.name === 'return' || k.name === 'enter') {
          const action = quickActions[clampIndex(state.quickActionIndex, quickActions.length)];
          if (action) await runQuickAction(action.id);
        }
      } else if (tab === 'devices') {
        const list = filterAndSortDevices(
          state.devices,
          DEVICE_FILTERS[state.deviceFilterIndex].id,
          DEVICE_SORTS[state.deviceSortIndex].id
        );
        if (k.name === 'f') openDropdown('deviceFilter');
        else if (k.name === 's') openDropdown('deviceSort');
        else if (k.name === 'p' && list[state.deviceIndex]) {
          await toggleSelectedDeviceOffline(list[state.deviceIndex]);
        } else if ((k.name === 'up' || k.name === 'k') && list.length > 0) {
          state.deviceIndex = (state.deviceIndex - 1 + list.length) % list.length;
          render();
        } else if ((k.name === 'down' || k.name === 'j') && list.length > 0) {
          state.deviceIndex = (state.deviceIndex + 1) % list.length;
          render();
        } else if ((k.name === 'return' || k.name === 'enter') && list[state.deviceIndex]) {
          state.modal = { type: 'deviceAction', device: list[state.deviceIndex], cursor: 0 };
          render();
        }
      } else if (tab === 'files') {
        const list = filterAndSortFiles(
          state.files,
          FILE_FILTERS[state.fileFilterIndex].id,
          FILE_SORTS[state.fileSortIndex].id
        );
        if (k.name === 'f') openDropdown('fileFilter');
        else if (k.name === 's') openDropdown('fileSort');
        else if (k.name === 'c' && state.files.length > 0) {
          await runQuickAction('clear');
        } else if ((k.name === 'up' || k.name === 'k') && list.length > 0) {
          state.fileIndex = (state.fileIndex - 1 + list.length) % list.length;
          render();
        } else if ((k.name === 'down' || k.name === 'j') && list.length > 0) {
          state.fileIndex = (state.fileIndex + 1) % list.length;
          render();
        } else if ((k.name === 'return' || k.name === 'enter' || k.name === 'd') && list[state.fileIndex]) {
          openFileDeleteModal(list[state.fileIndex]);
        }
      } else if (tab === 'notes') {
        if (k.name === 'n' || k.name === 'c') {
          openComposeNoteModal();
        } else if ((k.name === 'up' || k.name === 'k') && state.notes.length > 0) {
          state.noteIndex = (state.noteIndex - 1 + state.notes.length) % state.notes.length;
          render();
        } else if ((k.name === 'down' || k.name === 'j') && state.notes.length > 0) {
          state.noteIndex = (state.noteIndex + 1) % state.notes.length;
          render();
        } else if ((k.name === 'd' || k.name === 'delete') && state.notes[state.noteIndex]) {
          const target = state.notes[state.noteIndex];
          await parcel.deleteNoteById(target.id);
          await refreshData();
          showToast('Note deleted', 'success');
        }
      } else if (tab === 'logs') {
        const filtered = filterLogs(state.logs, LOG_FILTERS[state.logFilterIndex].id);
        const maxLogRows = Math.max(5, Math.max(12, Math.floor((output.rows || 28) - 9)) - 3);
        const maxScroll = Math.max(0, filtered.length - maxLogRows);
        if (k.name === 'f') openDropdown('logFilter');
        else if (k.name === 'up' || k.name === 'k') {
          state.logScroll = Math.min(maxScroll, state.logScroll + 1);
          render();
        } else if (k.name === 'down' || k.name === 'j') {
          state.logScroll = Math.max(0, state.logScroll - 1);
          render();
        }
      } else if (tab === 'settings') {
        const items = getSettingsItems(state.config);
        if (k.name === 'up' || k.name === 'k') {
          state.settingsIndex = (state.settingsIndex - 1 + items.length) % items.length;
          render();
        } else if (k.name === 'down' || k.name === 'j') {
          state.settingsIndex = (state.settingsIndex + 1) % items.length;
          render();
        } else if (k.name === 'left' || k.name === 'h') {
          await applySettingChange(items[state.settingsIndex], -1);
        } else if (k.name === 'right' || k.name === 'l' || k.name === 'return' || k.name === 'enter' || k.name === 'space') {
          await applySettingChange(items[state.settingsIndex], 1);
        }
      }
    }

    const tickTimer = setInterval(() => {
      if (finished) return;
      refreshData();
    }, 1500);
    tickTimer.unref?.();

    const clockTimer = setInterval(() => {
      if (finished) return;
      const nextClock = formatClock();
      if (nextClock !== state.clockText) {
        state.clockText = nextClock;
        render();
      }
    }, 1000);
    clockTimer.unref?.();

    output.write(`${ANSI.altEnter}${ANSI.cursorHide}${ANSI.screenClear}`);
    output.on('resize', render);
    input.on('keypress', onKeypress);

    refreshData({ withLoader: true, regenQr: true }).then(() => {
      showToast('Parcel ready · Press O to pause/resume', 'success', 3000);
    });
  });
}
