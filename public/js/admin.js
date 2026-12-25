import { copyText, deviceIcon, fileCategory, formatBytes, h, icon, timeAgo, truncate } from './utils.js';

const $ = (id) => document.getElementById(id);

const els = {
  sidebarBackdrop: $('sidebarBackdrop'),
  sidebarCloseBtn: $('sidebarCloseBtn'),
  menuToggleBtn: $('menuToggleBtn'),
  sidebarHostName: $('sidebarHostName'),
  sidebarStatusDot: $('sidebarStatusDot'),
  sidebarMiniUrl: $('sidebarMiniUrl'),
  cmdTriggerBtn: $('cmdTriggerBtn'),
  mobileCmdBtn: $('mobileCmdBtn'),
  cmdDialog: $('cmdDialog'),
  cmdSearchInput: $('cmdSearchInput'),
  cmdList: $('cmdList'),
  adminActionDialog: $('adminActionDialog'),
  adminActionForm: $('adminActionForm'),
  adminActionClose: $('adminActionClose'),
  adminActionCancel: $('adminActionCancel'),
  adminActionBadge: $('adminActionBadge'),
  adminActionTitle: $('adminActionTitle'),
  adminActionDesc: $('adminActionDesc'),
  adminActionInputWrap: $('adminActionInputWrap'),
  adminActionInputLabel: $('adminActionInputLabel'),
  adminActionInput: $('adminActionInput'),
  adminActionSubmit: $('adminActionSubmit'),
  adminNav: $('adminNav'),
  badgePending: $('badgePending'),
  badgeDevices: $('badgeDevices'),
  badgeFiles: $('badgeFiles'),
  badgeNotes: $('badgeNotes'),
  badgeLogs: $('badgeLogs'),
  pageTitle: $('pageTitle'),
  adminClock: $('adminClock'),
  serverStatusPill: $('serverStatusPill'),
  serverStatusText: $('serverStatusText'),
  togglePowerBtn: $('togglePowerBtn'),
  togglePowerLabel: $('togglePowerLabel'),
  refreshBtn: $('refreshBtn'),
  pendingBanner: $('pendingBanner'),
  pendingBannerText: $('pendingBannerText'),
  bannerApproveBtn: $('bannerApproveBtn'),
  bannerRejectBtn: $('bannerRejectBtn'),
  kpiOnline: $('kpiOnline'),
  kpiDevicesMeta: $('kpiDevicesMeta'),
  kpiPending: $('kpiPending'),
  kpiPendingMeta: $('kpiPendingMeta'),
  kpiFiles: $('kpiFiles'),
  kpiFilesSize: $('kpiFilesSize'),
  kpiNotes: $('kpiNotes'),
  kpiUptime: $('kpiUptime'),
  breakdownSummary: $('breakdownSummary'),
  segOnline: $('segOnline'),
  segPending: $('segPending'),
  segPaused: $('segPaused'),
  segOffline: $('segOffline'),
  legOnline: $('legOnline'),
  legPending: $('legPending'),
  legPaused: $('legPaused'),
  legOffline: $('legOffline'),
  overviewPortTag: $('overviewPortTag'),
  sparkWrap: $('sparkWrap'),
  sparkTooltip: $('sparkTooltip'),
  diskLabel: $('diskLabel'),
  diskFill: $('diskFill'),
  diskSub: $('diskSub'),
  adminQrBox: $('adminQrBox'),
  adminJoinUrl: $('adminJoinUrl'),
  adminCopyJoinBtn: $('adminCopyJoinBtn'),
  adminGenQrBtn: $('adminGenQrBtn'),
  recentLogs: $('recentLogs'),
  approvalList: $('approvalList'),
  approveAllBtn: $('approveAllBtn'),
  rejectAllBtn: $('rejectAllBtn'),
  deviceFilterGroup: $('deviceFilterGroup'),
  deviceSearch: $('deviceSearch'),
  devicesTableBody: $('devicesTableBody'),
  fileCategoryGroup: $('fileCategoryGroup'),
  fileSearch: $('fileSearch'),
  fileSortSelect: $('fileSortSelect'),
  selectAllFilesChk: $('selectAllFilesChk'),
  bulkSelectedText: $('bulkSelectedText'),
  adminZipBtn: $('adminZipBtn'),
  adminZipLabel: $('adminZipLabel'),
  bulkDeleteFilesBtn: $('bulkDeleteFilesBtn'),
  filesTableBody: $('filesTableBody'),
  adminNoteForm: $('adminNoteForm'),
  adminNoteRecipient: $('adminNoteRecipient'),
  adminNoteInput: $('adminNoteInput'),
  adminNotesList: $('adminNotesList'),
  logLevelGroup: $('logLevelGroup'),
  logSearch: $('logSearch'),
  logConsole: $('logConsole'),
  settingsForm: $('settingsForm'),
  configPathLabel: $('configPathLabel'),
  configPreviewJson: $('configPreviewJson'),
  cfgHostName: $('cfgHostName'),
  cfgMaxDevices: $('cfgMaxDevices'),
  cfgTtl: $('cfgTtl'),
  cfgMaxSizeMb: $('cfgMaxSizeMb'),
  cfgRequirePin: $('cfgRequirePin'),
  cfgAutoQr: $('cfgAutoQr'),
  permUploads: $('permUploads'),
  permDownloads: $('permDownloads'),
  permDeletes: $('permDeletes'),
  permNotes: $('permNotes'),
  permPrivate: $('permPrivate'),
  permZip: $('permZip'),
  toastStack: $('adminToastStack'),
};

const TAB_TITLES = {
  overview: 'Overview',
  approvals: 'Device Approvals',
  devices: 'Connected Devices',
  files: 'Shared Files',
  notes: 'Notes & Links',
  logs: 'Live Event Logs',
  settings: 'Host Settings',
};

const state = {
  tab: 'overview',
  online: true,
  overview: null,
  devices: [],
  pending: [],
  files: [],
  selectedFileIds: new Set(),
  notes: [],
  logs: [],
  config: null,
  configDirty: false,
  deviceFilter: 'all',
  deviceQuery: '',
  fileCategory: 'all',
  fileQuery: '',
  fileSort: 'newest',
  logLevel: 'all',
  logQuery: '',
  joinUrl: null,
  lastActivity: [],
  activeModalHandler: null,
  cmdActiveIndex: 0,
};

function toast(message, tone = 'info', timeout = 3200) {
  const normalized = String(message ?? '');
  for (const el of els.toastStack.children) {
    if (!el.classList.contains('is-leaving') && el.dataset.message === normalized) return;
  }
  const el = h(
    'div',
    { class: 'toast', dataset: { type: tone === 'error' ? 'error' : 'info', message: normalized } },
    h('span', { class: 'toast-icon' }, icon(tone === 'error' ? 'warning-circle' : 'check')),
    h('span', { class: 'toast-text', text: normalized })
  );
  els.toastStack.append(el);
  while (els.toastStack.children.length > 3) els.toastStack.firstElementChild.remove();
  window.setTimeout(() => {
    el.classList.add('is-leaving');
    window.setTimeout(() => el.remove(), 260);
  }, timeout);
}

async function api(url, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (init.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { ...init, headers, cache: 'no-store' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}

function formatUptime(ms) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  const hgt = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (hgt > 0) return `${hgt}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function setDrawerOpen(open) {
  document.body.classList.toggle('drawer-open', open);
  els.sidebarBackdrop.hidden = !open;
  els.menuToggleBtn.setAttribute('aria-expanded', String(open));
}

function updateClock() {
  els.adminClock.textContent = new Date().toTimeString().slice(0, 8);
}

function setTab(next) {
  if (!TAB_TITLES[next]) return;
  state.tab = next;
  els.pageTitle.textContent = TAB_TITLES[next];
  els.adminNav.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tab === next);
  });
  document.querySelectorAll('[data-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.panel !== next;
  });
  setDrawerOpen(false);
}

/* -------------------------------------------------------------------------- */
/* Custom SaaS Action / Rename Modal (replaces native alert/prompt/confirm)   */
/* -------------------------------------------------------------------------- */

function openActionModal({
  title,
  description,
  confirmLabel = 'Confirm',
  danger = false,
  inputLabel = '',
  inputValue = '',
  onConfirm,
}) {
  els.adminActionTitle.textContent = title;
  els.adminActionDesc.textContent = description;
  els.adminActionSubmit.textContent = confirmLabel;
  els.adminActionSubmit.className = danger ? 'btn btn-danger' : 'btn btn-ink';
  els.adminActionBadge.className = danger ? 'modal-badge modal-badge-danger' : 'modal-badge';
  els.adminActionBadge.replaceChildren(icon(danger ? 'warning-circle' : 'pencil-simple'));

  if (inputLabel) {
    els.adminActionInputWrap.hidden = false;
    els.adminActionInputLabel.textContent = inputLabel;
    els.adminActionInput.value = inputValue;
  } else {
    els.adminActionInputWrap.hidden = true;
    els.adminActionInput.value = '';
  }
  state.activeModalHandler = onConfirm;
  els.adminActionDialog.showModal();
  if (inputLabel) {
    window.setTimeout(() => {
      els.adminActionInput.focus();
      els.adminActionInput.select();
    }, 30);
  }
}

/* -------------------------------------------------------------------------- */
/* Command Palette (Ctrl+K)                                                   */
/* -------------------------------------------------------------------------- */

function getCommands() {
  return [
    { label: 'Go to Overview', hint: '1', iconName: 'squares-four', run: () => setTab('overview') },
    { label: 'Go to Approvals', hint: '2', iconName: 'shield-check', run: () => setTab('approvals') },
    { label: 'Go to Devices', hint: '3', iconName: 'devices', run: () => setTab('devices') },
    { label: 'Go to Files', hint: '4', iconName: 'files', run: () => setTab('files') },
    { label: 'Go to Notes & Links', hint: '5', iconName: 'note-pencil', run: () => setTab('notes') },
    { label: 'Go to Live Logs', hint: '6', iconName: 'terminal-window', run: () => setTab('logs') },
    { label: 'Go to Host Settings', hint: '7', iconName: 'sliders-horizontal', run: () => setTab('settings') },
    { label: state.online ? 'Go Offline (Pause sharing)' : 'Go Online (Resume sharing)', hint: 'O', iconName: 'power', run: togglePower },
    { label: 'Generate Fresh One-Time QR', hint: 'QR', iconName: 'qr-code', run: generateQr },
    { label: 'Approve All Pending Devices', hint: 'OK', iconName: 'check-circle', run: approveAllPending },
    { label: 'Sweep Expired Files & Notes', hint: 'TTL', iconName: 'broom', run: sweepExpired },
    { label: 'Refresh Dashboard Data', hint: 'R', iconName: 'arrow-clockwise', run: refreshAll },
    { label: 'Export Config JSON', hint: 'JSON', iconName: 'download-simple', run: exportConfigJson },
  ];
}

function renderCommands() {
  const q = els.cmdSearchInput.value.trim().toLowerCase();
  const list = getCommands().filter((c) => !q || `${c.label} ${c.hint}`.toLowerCase().includes(q));
  state.cmdActiveIndex = Math.max(0, Math.min(state.cmdActiveIndex, Math.max(0, list.length - 1)));
  if (list.length === 0) {
    els.cmdList.replaceChildren(h('p', { class: 'empty-inline', text: 'No matching commands.' }));
    return list;
  }
  els.cmdList.replaceChildren(
    ...list.map((cmd, idx) =>
      h(
        'button',
        {
          type: 'button',
          class: `cmd-item${idx === state.cmdActiveIndex ? ' is-active' : ''}`,
          dataset: { cmdIdx: String(idx) },
        },
        icon(cmd.iconName),
        h('span', { text: cmd.label }),
        h('small', { text: cmd.hint })
      )
    )
  );
  return list;
}

function openCommandPalette() {
  els.cmdSearchInput.value = '';
  state.cmdActiveIndex = 0;
  renderCommands();
  els.cmdDialog.showModal();
  window.setTimeout(() => els.cmdSearchInput.focus(), 20);
}

/* -------------------------------------------------------------------------- */
/* Interactive SVG Activity Chart                                             */
/* -------------------------------------------------------------------------- */

function renderSparkline(values = []) {
  const data = values.length ? values : [0];
  state.lastActivity = data;
  const max = Math.max(1, ...data);
  const w = 400;
  const hgt = 70;
  const step = data.length > 1 ? w / (data.length - 1) : w;
  const coords = data.map((v, i) => ({
    x: i * step,
    y: hgt - 6 - (v / max) * (hgt - 14),
    v,
    i,
  }));
  const pts = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`);
  const area = `M0,${hgt} L${pts.join(' L')} L${w},${hgt} Z`;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('preserveAspectRatio', 'none');

  const pathArea = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  pathArea.setAttribute('d', area);
  pathArea.setAttribute('fill', 'rgba(217, 85, 42, 0.16)');

  const pathLine = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  pathLine.setAttribute('points', pts.join(' '));
  pathLine.setAttribute('fill', 'none');
  pathLine.setAttribute('stroke', '#d9552a');
  pathLine.setAttribute('stroke-width', '2.2');
  pathLine.setAttribute('stroke-linejoin', 'round');

  svg.append(pathArea, pathLine);

  // Hover hit markers
  for (const p of coords) {
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', p.x.toFixed(1));
    c.setAttribute('cy', p.y.toFixed(1));
    c.setAttribute('r', '5');
    c.setAttribute('fill', 'transparent');
    c.style.cursor = 'crosshair';
    c.addEventListener('mouseenter', () => {
      c.setAttribute('fill', '#d9552a');
      els.sparkTooltip.hidden = false;
      els.sparkTooltip.textContent = `${p.v} events`;
    });
    c.addEventListener('mouseleave', () => {
      c.setAttribute('fill', 'transparent');
      els.sparkTooltip.hidden = true;
    });
    svg.append(c);
  }

  const existingSvg = els.sparkWrap.querySelector('svg');
  if (existingSvg) existingSvg.remove();
  els.sparkWrap.prepend(svg);
}

/* -------------------------------------------------------------------------- */
/* Renderers                                                                  */
/* -------------------------------------------------------------------------- */

function renderOverview() {
  const ov = state.overview;
  if (!ov) return;
  state.online = Boolean(ov.online);
  els.sidebarHostName.textContent = ov.config?.hostName || 'Host Terminal';
  els.sidebarMiniUrl.textContent = `localhost:${ov.port}`;
  els.sidebarStatusDot.className = `status-dot ${state.online ? 'is-live' : 'is-off'}`;
  els.serverStatusPill.dataset.online = String(state.online);
  els.serverStatusText.textContent = state.online ? 'Online' : 'Offline';
  els.togglePowerBtn.classList.toggle('is-resume', !state.online);
  els.togglePowerLabel.textContent = state.online ? 'Go offline' : 'Go online';

  const st = ov.stats;
  els.badgePending.hidden = st.devicesPending === 0;
  els.badgePending.textContent = String(st.devicesPending);
  els.badgeDevices.textContent = String(st.devicesTotal);
  els.badgeFiles.textContent = String(st.filesTotal);
  els.badgeNotes.textContent = String(st.notesTotal);
  els.badgeLogs.textContent = String(st.logsTotal);

  els.kpiOnline.textContent = String(st.devicesOnline);
  const limitLabel = ov.config?.maxDevices > 0 ? `${ov.config.maxDevices} max` : 'No limit';
  els.kpiDevicesMeta.textContent = `${st.devicesTotal} total · ${limitLabel}`;
  els.kpiPending.textContent = String(st.devicesPending);
  els.kpiPendingMeta.textContent = st.devicesPending > 0 ? 'Action needed' : 'All clear';
  els.kpiFiles.textContent = String(st.filesTotal);
  els.kpiFilesSize.textContent = `${formatBytes(st.filesBytes)} stored`;
  els.kpiNotes.textContent = String(st.notesTotal);
  els.kpiUptime.textContent = `Uptime ${formatUptime(ov.uptimeMs)}`;
  els.overviewPortTag.textContent = `PORT ${ov.port}`;

  // Segmented connection breakdown bar
  const on = state.devices.filter((d) => d.online && d.authenticated && !d.paused).length;
  const pend = state.pending.length;
  const paused = state.devices.filter((d) => d.paused).length;
  const offTok = state.devices.filter((d) => !d.online && !d.paused && d.hasToken).length;
  const sum = Math.max(1, on + pend + paused + offTok);
  els.segOnline.style.width = `${(on / sum) * 100}%`;
  els.segPending.style.width = `${(pend / sum) * 100}%`;
  els.segPaused.style.width = `${(paused / sum) * 100}%`;
  els.segOffline.style.width = `${(offTok / sum) * 100}%`;
  els.legOnline.textContent = String(on);
  els.legPending.textContent = String(pend);
  els.legPaused.textContent = String(paused);
  els.legOffline.textContent = String(offTok);
  els.breakdownSummary.textContent = `${state.devices.length} ${state.devices.length === 1 ? 'device' : 'devices'} · ${limitLabel}`;

  if (ov.storage && ov.storage.totalBytes > 0) {
    const pct = Math.round(((ov.storage.totalBytes - ov.storage.freeBytes) / ov.storage.totalBytes) * 100);
    els.diskLabel.textContent = `${pct}% used`;
    els.diskFill.style.width = `${pct}%`;
    els.diskFill.style.background = pct > 85 ? 'var(--danger)' : pct > 65 ? '#d98a1c' : 'var(--live)';
    els.diskSub.textContent = `${formatBytes(ov.storage.freeBytes)} free of ${formatBytes(ov.storage.totalBytes)}`;
  }

  renderSparkline(ov.activity || []);

  if (state.pending.length > 0) {
    const first = state.pending[0];
    els.pendingBanner.hidden = false;
    els.pendingBannerText.textContent = `${first.name} (${first.kind}) wants to join · PIN ${first.pin}`;
    els.bannerApproveBtn.dataset.id = first.id;
    els.bannerRejectBtn.dataset.id = first.id;
  } else {
    els.pendingBanner.hidden = true;
  }

  if (!ov.recentLogs?.length) {
    els.recentLogs.replaceChildren(h('p', { class: 'empty-inline', text: 'No events yet.' }));
  } else {
    els.recentLogs.replaceChildren(
      ...ov.recentLogs.map((entry) =>
        h(
          'div',
          { class: 'log-row', style: 'color: var(--ink-soft); font-family: var(--font-mono); font-size: 12px;' },
          h('span', { style: 'color: var(--muted)', text: entry.time }),
          h('span', { style: 'color: var(--accent); font-weight: 700', text: (entry.level || 'sys').toUpperCase() }),
          h('span', { text: entry.message })
        )
      )
    );
  }
}

function renderApprovals() {
  if (state.pending.length === 0) {
    els.approvalList.replaceChildren(h('p', { class: 'empty-inline', text: 'No devices waiting for approval.' }));
    return;
  }
  els.approvalList.replaceChildren(
    ...state.pending.map((p) =>
      h(
        'div',
        { class: 'approval-card' },
        h(
          'div',
          {},
          h('strong', { text: `${p.name} ` }),
          h('span', { class: 'badge-pill badge-pending', text: p.kind.toUpperCase() }),
          h('div', { style: 'font-size:12px;color:var(--muted);margin-top:4px', text: `ID: ${p.id} · ${timeAgo(p.joinedAt)}` })
        ),
        h('span', { class: 'approval-pin', text: p.pin }),
        h(
          'div',
          { class: 'card-actions' },
          h('button', { type: 'button', class: 'btn btn-sm btn-ink', dataset: { approveId: p.id } }, 'Approve'),
          h('button', { type: 'button', class: 'btn btn-sm btn-danger-outline', dataset: { rejectId: p.id } }, 'Reject')
        )
      )
    )
  );
}

function renderDevices() {
  const q = state.deviceQuery.trim().toLowerCase();
  const filtered = state.devices.filter((d) => {
    if (state.deviceFilter === 'online' && !(d.online && !d.paused)) return false;
    if (state.deviceFilter === 'pending' && !(d.online && !d.authenticated && !d.hasToken && !d.paused)) return false;
    if (state.deviceFilter === 'paused' && !d.paused) return false;
    if (state.deviceFilter === 'offline' && (d.online || d.paused)) return false;
    if (q && !`${d.name} ${d.id} ${d.kind}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const prevRecip = els.adminNoteRecipient.value;
  els.adminNoteRecipient.replaceChildren(
    h('option', { value: '', text: 'Everyone' }),
    ...state.devices
      .filter((d) => (d.authenticated || d.hasToken) && !d.paused)
      .map((d) => h('option', { value: d.id, text: d.name }))
  );
  els.adminNoteRecipient.value = prevRecip;

  if (filtered.length === 0) {
    els.devicesTableBody.replaceChildren(
      h('tr', {}, h('td', { colspan: '6', class: 'empty-inline', text: 'No matching devices.' }))
    );
    return;
  }

  els.devicesTableBody.replaceChildren(
    ...filtered.map((d) => {
      const isPending = d.online && !d.authenticated && !d.hasToken && !d.paused;
      const badgeClass = d.paused ? 'badge-paused' : isPending ? 'badge-pending' : d.online ? 'badge-online' : 'badge-offline';
      const badgeText = d.paused ? 'Paused · Offline' : isPending ? 'Pending PIN' : d.online ? 'Online · Verified' : 'Offline · Token';
      const pinCell = isPending && d.pin
        ? h('span', { class: 'pin-code', text: d.pin })
        : d.authenticated || d.hasToken
          ? h('span', { style: 'color:var(--live);font-weight:600', text: '✓ Auth' })
          : h('span', { style: 'color:var(--muted)', text: '—' });

      const actions = isPending
        ? [
            h('button', { type: 'button', class: 'btn btn-sm btn-ink', dataset: { approveId: d.id } }, 'Approve'),
            h('button', { type: 'button', class: 'btn btn-sm btn-danger-outline', dataset: { rejectId: d.id } }, 'Reject'),
          ]
        : [
            h(
              'button',
              { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { pauseId: d.id, paused: String(!d.paused) } },
              d.paused ? 'Bring online' : 'Set offline'
            ),
            h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { renameId: d.id, currentName: d.name } }, 'Rename'),
            h('button', { type: 'button', class: 'btn btn-sm btn-danger-outline', dataset: { revokeId: d.id, name: d.name } }, 'Revoke'),
          ];

      return h(
        'tr',
        {},
        h('td', { dataset: { label: 'Device' } }, h('strong', { text: d.name })),
        h('td', { dataset: { label: 'Type' } }, h('span', { style: 'text-transform:uppercase;font-size:11.5px;color:var(--muted)', text: d.kind })),
        h('td', { dataset: { label: 'Status' } }, h('span', { class: `badge-pill ${badgeClass}`, text: badgeText })),
        h('td', { dataset: { label: 'PIN' } }, pinCell),
        h('td', { dataset: { label: 'ID' } }, h('code', { style: 'font-size:11.5px;color:var(--muted)', text: d.id.slice(0, 12) })),
        h('td', { class: 'col-right', dataset: { label: 'Actions' } }, h('div', { class: 'card-actions', style: 'justify-content:flex-end' }, ...actions))
      );
    })
  );
}

function getFilteredFiles() {
  const q = state.fileQuery.trim().toLowerCase();
  const list = state.files.filter((f) => {
    if (state.fileCategory !== 'all' && fileCategory(f) !== state.fileCategory) return false;
    if (q && !`${f.name} ${f.uploader?.name || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
  if (state.fileSort === 'largest') return list.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
  if (state.fileSort === 'name') return list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  return list.sort((a, b) => String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || '')));
}

function renderFiles() {
  const validIds = new Set(state.files.map((f) => f.id));
  for (const id of [...state.selectedFileIds]) {
    if (!validIds.has(id)) state.selectedFileIds.delete(id);
  }
  const filtered = getFilteredFiles();
  const selCount = state.selectedFileIds.size;
  els.bulkSelectedText.textContent = selCount > 0 ? `${selCount} selected` : 'Select files';
  els.selectAllFilesChk.checked = filtered.length > 0 && filtered.every((f) => state.selectedFileIds.has(f.id));
  els.bulkDeleteFilesBtn.hidden = selCount === 0;
  if (selCount > 0) {
    els.adminZipBtn.href = `/api/admin/files/archive?ids=${encodeURIComponent([...state.selectedFileIds].join(','))}`;
    els.adminZipLabel.textContent = `Download ZIP (${selCount})`;
  } else {
    els.adminZipBtn.href = '/api/admin/files/archive';
    els.adminZipLabel.textContent = 'Download all ZIP';
  }

  if (filtered.length === 0) {
    els.filesTableBody.replaceChildren(
      h('tr', {}, h('td', { colspan: '6', class: 'empty-inline', text: 'No matching shared files.' }))
    );
    return;
  }

  els.filesTableBody.replaceChildren(
    ...filtered.map((f) =>
      h(
        'tr',
        {},
        h(
          'td',
          { class: 'col-check', dataset: { label: 'Select' } },
          h('input', { type: 'checkbox', class: 'row-check', checked: state.selectedFileIds.has(f.id), dataset: { selectFileId: f.id }, 'aria-label': `Select ${f.name}` })
        ),
        h('td', { dataset: { label: 'File' } }, h('strong', { text: truncate(f.name, 42) })),
        h('td', { dataset: { label: 'Size' }, text: formatBytes(Number(f.size) || 0) }),
        h('td', { dataset: { label: 'From' }, text: f.uploader?.name || 'Someone' }),
        h(
          'td',
          { dataset: { label: 'Visibility' } },
          f.recipient
            ? h('span', { class: 'badge-pill badge-private', text: `For ${f.recipient.name}` })
            : h('span', { class: 'badge-pill badge-online', text: 'Shared' })
        ),
        h(
          'td',
          { class: 'col-right', dataset: { label: 'Actions' } },
          h(
            'div',
            { class: 'card-actions', style: 'justify-content:flex-end' },
            h('a', { class: 'btn btn-sm btn-ghost', href: `/api/admin/files/${encodeURIComponent(f.id)}/download`, download: f.name }, 'Download'),
            h('button', { type: 'button', class: 'btn btn-sm btn-danger-outline', dataset: { deleteFileId: f.id, fileName: f.name } }, 'Delete')
          )
        )
      )
    )
  );
}

function renderNotes() {
  if (state.notes.length === 0) {
    els.adminNotesList.replaceChildren(h('p', { class: 'empty-inline', text: 'No notes or links yet.' }));
    return;
  }
  els.adminNotesList.replaceChildren(
    ...state.notes.map((n) =>
      h(
        'div',
        { class: 'note-item' },
        h('p', { class: 'note-text', text: n.text }),
        h(
          'div',
          { class: 'note-meta' },
          h(
            'div',
            { class: 'note-meta-left' },
            icon(deviceIcon(n.sender?.kind)),
            h('span', { text: n.sender?.name || 'Host' }),
            n.recipient
              ? h('span', { class: 'badge-pill badge-private', text: `To ${n.recipient.name}` })
              : h('span', { class: 'badge-pill badge-online', text: 'Everyone' })
          ),
          h(
            'div',
            { class: 'note-actions' },
            h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { copyNote: n.text } }, 'Copy'),
            h('button', { type: 'button', class: 'btn btn-sm btn-danger-outline', dataset: { deleteNoteId: n.id } }, 'Delete')
          )
        )
      )
    )
  );
}

function renderLogs() {
  const q = state.logQuery.trim().toLowerCase();
  const filtered = state.logs.filter((e) => !q || `${e.message} ${e.level}`.toLowerCase().includes(q));
  if (filtered.length === 0) {
    els.logConsole.replaceChildren(h('div', { style: 'color:rgba(247,243,234,0.5);padding:12px', text: 'No matching log events.' }));
    return;
  }
  els.logConsole.replaceChildren(
    ...filtered.slice(-200).reverse().map((e) =>
      h(
        'div',
        { class: 'log-row' },
        h('span', { class: 'log-time', text: e.time }),
        h('span', { class: `log-tag-${e.level || 'system'}`, text: (e.level || 'sys').toUpperCase() }),
        h('span', { text: e.message })
      )
    )
  );
}

function renderConfig() {
  if (!state.config) return;
  els.configPreviewJson.textContent = JSON.stringify(state.config, null, 2);
  if (state.configDirty) return;
  const c = state.config;
  const p = c.permissions || {};
  els.cfgHostName.value = c.hostName || 'Host Terminal';
  els.cfgMaxDevices.value = String(c.maxDevices ?? 0);
  els.cfgTtl.value = String(c.fileTtlHours ?? 0);
  els.cfgMaxSizeMb.value = String(c.maxFileSizeMb ?? 5120);
  els.cfgRequirePin.checked = c.requirePin !== false;
  els.cfgAutoQr.checked = c.autoApproveQr !== false;
  els.permUploads.checked = p.allowUploads !== false;
  els.permDownloads.checked = p.allowDownloads !== false;
  els.permDeletes.checked = p.allowDeletes !== false;
  els.permNotes.checked = p.allowNotes !== false;
  els.permPrivate.checked = p.allowPrivateDrops !== false;
  els.permZip.checked = p.allowZipDownload !== false;
}

/* -------------------------------------------------------------------------- */
/* Actions                                                                    */
/* -------------------------------------------------------------------------- */

async function refreshAll() {
  try {
    const [ov, devData, fileData, noteData, logData, cfgData] = await Promise.all([
      api('/api/admin/overview'),
      api('/api/admin/devices'),
      api('/api/admin/files'),
      api('/api/admin/notes'),
      api(`/api/admin/logs?level=${encodeURIComponent(state.logLevel)}`),
      api('/api/admin/config'),
    ]);
    state.overview = ov;
    state.devices = devData.devices || [];
    state.pending = devData.pending || [];
    state.files = fileData.files || [];
    state.notes = noteData.notes || [];
    state.logs = logData.logs || [];
    state.config = cfgData.config;
    els.configPathLabel.textContent = cfgData.configPath || 'device/config.json';
    renderOverview();
    renderApprovals();
    renderDevices();
    renderFiles();
    renderNotes();
    renderLogs();
    renderConfig();
  } catch (err) {
    toast(err.message || 'Could not reach host API', 'error');
  }
}

async function togglePower() {
  try {
    const res = await api('/api/admin/server/status', {
      method: 'POST',
      body: JSON.stringify({ online: !state.online }),
    });
    toast(res.online ? 'Parcel is now ONLINE' : `Parcel is now OFFLINE (${res.disconnected} disconnected)`);
    await refreshAll();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function generateQr() {
  try {
    const data = await api('/api/admin/join-link', { method: 'POST' });
    state.joinUrl = data.url;
    els.adminQrBox.replaceChildren(h('img', { src: data.qrDataUrl, alt: 'One-time QR join code' }));
    els.adminJoinUrl.textContent = data.url.replace(/^https?:\/\//i, '');
    els.adminCopyJoinBtn.disabled = false;
    toast('Fresh one-time QR generated (valid 15 min)');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function approveAllPending() {
  const res = await api('/api/admin/devices/approve-all', { method: 'POST' });
  toast(`Approved ${res.approved.length} device(s)`);
  await refreshAll();
}

async function sweepExpired() {
  const res = await api('/api/admin/sweep', { method: 'POST' });
  toast(`Swept ${res.removedFiles} files, ${res.removedNotes} notes`);
  await refreshAll();
}

function exportConfigJson() {
  if (!state.config) return;
  const blob = new Blob([JSON.stringify(state.config, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: 'config.json' });
  a.click();
}

function bindEvents() {
  els.menuToggleBtn.addEventListener('click', () => setDrawerOpen(!document.body.classList.contains('drawer-open')));
  els.sidebarCloseBtn.addEventListener('click', () => setDrawerOpen(false));
  els.sidebarBackdrop.addEventListener('click', () => setDrawerOpen(false));

  els.cmdTriggerBtn.addEventListener('click', openCommandPalette);
  els.mobileCmdBtn.addEventListener('click', openCommandPalette);
  els.cmdSearchInput.addEventListener('input', () => { state.cmdActiveIndex = 0; renderCommands(); });
  els.cmdSearchInput.addEventListener('keydown', (e) => {
    const list = renderCommands();
    if (e.key === 'ArrowDown') { e.preventDefault(); state.cmdActiveIndex = (state.cmdActiveIndex + 1) % Math.max(1, list.length); renderCommands(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); state.cmdActiveIndex = (state.cmdActiveIndex - 1 + Math.max(1, list.length)) % Math.max(1, list.length); renderCommands(); }
    else if (e.key === 'Enter' && list[state.cmdActiveIndex]) {
      e.preventDefault();
      els.cmdDialog.close();
      list[state.cmdActiveIndex].run();
    }
  });
  els.cmdList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cmd-idx]');
    if (!btn) return;
    const list = renderCommands();
    const cmd = list[Number(btn.dataset.cmdIdx)];
    if (cmd) { els.cmdDialog.close(); cmd.run(); }
  });
  els.cmdDialog.addEventListener('click', (e) => { if (e.target === els.cmdDialog) els.cmdDialog.close(); });

  els.adminActionClose.addEventListener('click', () => els.adminActionDialog.close());
  els.adminActionCancel.addEventListener('click', () => els.adminActionDialog.close());
  els.adminActionDialog.addEventListener('click', (e) => { if (e.target === els.adminActionDialog) els.adminActionDialog.close(); });
  els.adminActionForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fn = state.activeModalHandler;
    const val = els.adminActionInput.value;
    state.activeModalHandler = null;
    els.adminActionDialog.close();
    if (fn) await fn(val);
  });

  els.adminNav.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (btn) setTab(btn.dataset.tab);
  });

  document.addEventListener('click', async (e) => {
    const jump = e.target.closest('[data-jump-tab]');
    if (jump) { setTab(jump.dataset.jumpTab); return; }

    const appBtn = e.target.closest('[data-approve-id]');
    if (appBtn) {
      try {
        const res = await api(`/api/admin/devices/${encodeURIComponent(appBtn.dataset.approveId)}/approve`, { method: 'POST' });
        toast(`Approved ${res.device?.name || 'device'}`);
        await refreshAll();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const rejBtn = e.target.closest('[data-reject-id]');
    if (rejBtn) {
      try {
        await api(`/api/admin/devices/${encodeURIComponent(rejBtn.dataset.rejectId)}/reject`, { method: 'POST' });
        toast('Device rejected');
        await refreshAll();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const pauseBtn = e.target.closest('[data-pause-id]');
    if (pauseBtn) {
      const paused = pauseBtn.dataset.paused === 'true';
      try {
        const res = await api(`/api/admin/devices/${encodeURIComponent(pauseBtn.dataset.pauseId)}/pause`, {
          method: 'POST',
          body: JSON.stringify({ paused }),
        });
        toast(res.paused ? `${res.name} set OFFLINE` : `${res.name} back ONLINE`);
        await refreshAll();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const renBtn = e.target.closest('[data-rename-id]');
    if (renBtn) {
      const id = renBtn.dataset.renameId;
      openActionModal({
        title: 'Rename device',
        description: 'Choose a unique display name for this device.',
        confirmLabel: 'Save name',
        inputLabel: 'Device name',
        inputValue: renBtn.dataset.currentName || '',
        onConfirm: async (next) => {
          if (!next.trim()) return;
          try {
            await api(`/api/admin/devices/${encodeURIComponent(id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ name: next.trim() }),
            });
            toast(`Renamed to ${next.trim()}`);
            await refreshAll();
          } catch (err) { toast(err.message, 'error'); }
        },
      });
      return;
    }
    const revBtn = e.target.closest('[data-revoke-id]');
    if (revBtn) {
      const { revokeId, name } = revBtn.dataset;
      openActionModal({
        title: 'Revoke device access?',
        description: `Disconnect ${name} and invalidate its saved access token. It will need to re-verify next time.`,
        confirmLabel: 'Yes, revoke access',
        danger: true,
        onConfirm: async () => {
          try {
            await api(`/api/admin/devices/${encodeURIComponent(revokeId)}`, { method: 'DELETE' });
            toast(`Revoked ${name}`);
            await refreshAll();
          } catch (err) { toast(err.message, 'error'); }
        },
      });
      return;
    }
    const delFileBtn = e.target.closest('[data-delete-file-id]');
    if (delFileBtn) {
      try {
        await api(`/api/admin/files/${encodeURIComponent(delFileBtn.dataset.deleteFileId)}`, { method: 'DELETE' });
        toast(`Deleted ${delFileBtn.dataset.fileName}`);
        await refreshAll();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const delNoteBtn = e.target.closest('[data-delete-note-id]');
    if (delNoteBtn) {
      try {
        await api(`/api/admin/notes/${encodeURIComponent(delNoteBtn.dataset.deleteNoteId)}`, { method: 'DELETE' });
        toast('Note deleted');
        await refreshAll();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const copyNoteBtn = e.target.closest('[data-copy-note]');
    if (copyNoteBtn) {
      const ok = await copyText(copyNoteBtn.dataset.copyNote);
      toast(ok ? 'Copied note' : 'Copy failed', ok ? 'info' : 'error');
    }
  });

  els.togglePowerBtn.addEventListener('click', togglePower);
  $('qaTogglePower').addEventListener('click', togglePower);
  els.refreshBtn.addEventListener('click', refreshAll);
  els.adminGenQrBtn.addEventListener('click', generateQr);
  $('qaNewQr').addEventListener('click', generateQr);
  els.adminCopyJoinBtn.addEventListener('click', async () => {
    if (state.joinUrl) { await copyText(state.joinUrl); toast('Join link copied'); }
  });

  els.bannerApproveBtn.addEventListener('click', async () => {
    const id = els.bannerApproveBtn.dataset.id;
    if (!id) return;
    try { await api(`/api/admin/devices/${encodeURIComponent(id)}/approve`, { method: 'POST' }); toast('Device approved'); await refreshAll(); } catch (err) { toast(err.message, 'error'); }
  });
  els.bannerRejectBtn.addEventListener('click', async () => {
    const id = els.bannerRejectBtn.dataset.id;
    if (!id) return;
    try { await api(`/api/admin/devices/${encodeURIComponent(id)}/reject`, { method: 'POST' }); toast('Device rejected'); await refreshAll(); } catch (err) { toast(err.message, 'error'); }
  });

  els.approveAllBtn.addEventListener('click', approveAllPending);
  $('qaApproveAll').addEventListener('click', approveAllPending);
  els.rejectAllBtn.addEventListener('click', async () => {
    const res = await api('/api/admin/devices/reject-all', { method: 'POST' });
    toast(`Rejected ${res.rejected.length} device(s)`);
    await refreshAll();
  });
  $('qaSweep').addEventListener('click', sweepExpired);

  const confirmClearFiles = () => {
    openActionModal({
      title: 'Clear all shared files?',
      description: `Permanently remove all ${state.files.length} shared file(s) from the shelf and disk.`,
      confirmLabel: 'Yes, clear shelf',
      danger: true,
      onConfirm: async () => {
        const res = await api('/api/admin/files/clear', { method: 'POST' });
        state.selectedFileIds.clear();
        toast(`Cleared ${res.removed} file(s)`);
        await refreshAll();
      },
    });
  };
  $('adminClearFilesBtn').addEventListener('click', confirmClearFiles);
  $('qaClearFiles').addEventListener('click', confirmClearFiles);

  els.fileCategoryGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-file-cat]');
    if (!btn) return;
    state.fileCategory = btn.dataset.fileCat;
    els.fileCategoryGroup.querySelectorAll('[data-file-cat]').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderFiles();
  });
  els.fileSortSelect.addEventListener('change', () => { state.fileSort = els.fileSortSelect.value; renderFiles(); });
  els.fileSearch.addEventListener('input', () => { state.fileQuery = els.fileSearch.value; renderFiles(); });
  els.filesTableBody.addEventListener('change', (e) => {
    const chk = e.target.closest('[data-select-file-id]');
    if (!chk) return;
    const id = chk.dataset.selectFileId;
    if (chk.checked) state.selectedFileIds.add(id);
    else state.selectedFileIds.delete(id);
    renderFiles();
  });
  els.selectAllFilesChk.addEventListener('change', () => {
    const visible = getFilteredFiles();
    if (els.selectAllFilesChk.checked) visible.forEach((f) => state.selectedFileIds.add(f.id));
    else visible.forEach((f) => state.selectedFileIds.delete(f.id));
    renderFiles();
  });
  els.bulkDeleteFilesBtn.addEventListener('click', () => {
    const ids = [...state.selectedFileIds];
    if (!ids.length) return;
    openActionModal({
      title: `Delete ${ids.length} selected file(s)?`,
      description: 'Selected files will be removed permanently.',
      confirmLabel: 'Delete selected',
      danger: true,
      onConfirm: async () => {
        const res = await api('/api/admin/files/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) });
        state.selectedFileIds.clear();
        toast(`Deleted ${res.removed} file(s)`);
        await refreshAll();
      },
    });
  });

  $('adminClearNotesBtn').addEventListener('click', async () => {
    const res = await api('/api/admin/notes', { method: 'DELETE' });
    toast(`Cleared ${res.removed} note(s)`);
    await refreshAll();
  });
  els.adminNoteForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = els.adminNoteInput.value.trim();
    if (!text) return;
    try {
      await api('/api/admin/notes', {
        method: 'POST',
        body: JSON.stringify({ text, targetDeviceId: els.adminNoteRecipient.value || null }),
      });
      els.adminNoteInput.value = '';
      toast(els.adminNoteRecipient.value ? 'Private note sent' : 'Note sent to everyone');
      await refreshAll();
    } catch (err) { toast(err.message, 'error'); }
  });
  els.adminNoteInput.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') els.adminNoteForm.requestSubmit();
  });

  els.deviceFilterGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dev-filter]');
    if (!btn) return;
    state.deviceFilter = btn.dataset.devFilter;
    els.deviceFilterGroup.querySelectorAll('[data-dev-filter]').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderDevices();
  });
  els.deviceSearch.addEventListener('input', () => { state.deviceQuery = els.deviceSearch.value; renderDevices(); });

  els.logLevelGroup.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-log-level]');
    if (!btn) return;
    state.logLevel = btn.dataset.logLevel;
    els.logLevelGroup.querySelectorAll('[data-log-level]').forEach((b) => b.classList.toggle('is-active', b === btn));
    await refreshAll();
  });
  els.logSearch.addEventListener('input', () => { renderLogs(); });
  $('clearLogsBtn').addEventListener('click', async () => {
    await api('/api/admin/logs', { method: 'DELETE' });
    toast('Logs cleared');
    await refreshAll();
  });
  $('downloadLogsBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.logs, null, 2)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'parcel-logs.json' });
    a.click();
  });

  els.settingsForm.addEventListener('input', () => { state.configDirty = true; });
  els.settingsForm.addEventListener('change', () => { state.configDirty = true; });
  els.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const payload = {
        hostName: els.cfgHostName.value.trim(),
        maxDevices: Number(els.cfgMaxDevices.value) || 0,
        fileTtlHours: Number(els.cfgTtl.value) || 0,
        maxFileSizeMb: Number(els.cfgMaxSizeMb.value) || 5120,
        requirePin: els.cfgRequirePin.checked,
        autoApproveQr: els.cfgAutoQr.checked,
        permissions: {
          allowUploads: els.permUploads.checked,
          allowDownloads: els.permDownloads.checked,
          allowDeletes: els.permDeletes.checked,
          allowNotes: els.permNotes.checked,
          allowPrivateDrops: els.permPrivate.checked,
          allowZipDownload: els.permZip.checked,
        },
      };
      const res = await api('/api/admin/config', { method: 'PUT', body: JSON.stringify(payload) });
      state.config = res.config;
      state.configDirty = false;
      toast('Settings saved to device/config.json');
      await refreshAll();
    } catch (err) { toast(err.message, 'error'); }
  });
  $('resetConfigBtn').addEventListener('click', () => {
    openActionModal({
      title: 'Reset all settings?',
      description: 'This restores device/config.json and all permissions back to defaults.',
      confirmLabel: 'Yes, reset defaults',
      danger: true,
      onConfirm: async () => {
        const res = await api('/api/admin/config/reset', { method: 'POST' });
        state.config = res.config;
        state.configDirty = false;
        renderConfig();
        toast('Settings reset to defaults');
      },
    });
  });
  $('exportConfigBtn').addEventListener('click', exportConfigJson);
  $('copyConfigJsonBtn').addEventListener('click', async () => {
    if (state.config) {
      await copyText(JSON.stringify(state.config, null, 2));
      toast('Config JSON copied');
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
      return;
    }
    if (e.key === 'Escape' && document.body.classList.contains('drawer-open')) {
      setDrawerOpen(false);
      return;
    }
    if (els.cmdDialog.open || els.adminActionDialog.open) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;
    const tabs = ['overview', 'approvals', 'devices', 'files', 'notes', 'logs', 'settings'];
    if (['1', '2', '3', '4', '5', '6', '7'].includes(e.key)) setTab(tabs[Number(e.key) - 1]);
    else if (e.key === 'o' || e.key === 'O') togglePower();
    else if (e.key === 'r' || e.key === 'R') refreshAll();
  });
}

updateClock();
window.setInterval(updateClock, 1000);
bindEvents();
refreshAll();
generateQr();
window.setInterval(() => {
  if (!document.hidden) refreshAll();
}, 2500);
