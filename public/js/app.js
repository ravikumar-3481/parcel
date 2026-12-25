import {
  DEVICE_KEY,
  copyText,
  deviceIcon,
  fileCategory,
  fileIcon,
  formatBytes,
  fullDate,
  h,
  icon,
  isDeviceNameUnique,
  kindLabel,
  loadDevice,
  loadStoredDevice,
  saveDeviceInfo,
  timeAgo,
  truncate,
} from './utils.js';

/* -------------------------------------------------------------------------- */
/* Elements + state                                                           */
/* -------------------------------------------------------------------------- */

const $ = (id) => document.getElementById(id);

const els = {
  netPill: $('netPill'),
  netLabel: $('netLabel'),
  deviceChip: $('deviceChip'),
  deviceChipIcon: $('deviceChipIcon'),
  deviceChipName: $('deviceChipName'),
  dropzone: $('dropzone'),
  fileInput: $('fileInput'),
  maxFileSizeLabel: $('maxFileSizeLabel'),
  uploadTray: $('uploadTray'),
  trayLabel: $('trayLabel'),
  uploadList: $('uploadList'),
  fileCount: $('fileCount'),
  searchInput: $('searchInput'),
  searchClear: $('searchClear'),
  filterRow: $('filterRow'),
  fileArea: $('fileArea'),
  shelfSummary: $('shelfSummary'),
  qrBox: $('qrBox'),
  joinUrl: $('joinUrl'),
  copyUrlBtn: $('copyUrlBtn'),
  copyUrlLabel: $('copyUrlLabel'),
  joinWarning: $('joinWarning'),
  roomCount: $('roomCount'),
  deviceList: $('deviceList'),
  storageSection: $('storageSection'),
  storageFree: $('storageFree'),
  storageBar: $('storageBar'),
  storageMeta: $('storageMeta'),
  toastStack: $('toastStack'),
  renameDialog: $('renameDialog'),
  renameForm: $('renameForm'),
  renameInput: $('renameInput'),
  renameError: $('renameError'),
  confirmDialog: $('confirmDialog'),
  confirmFileName: $('confirmFileName'),
  confirmError: $('confirmError'),
  confirmDeleteBtn: $('confirmDeleteBtn'),
  confirmDeleteLabel: $('confirmDeleteLabel'),
  previewDialog: $('previewDialog'),
  previewTitle: $('previewTitle'),
  previewKind: $('previewKind'),
  previewDownload: $('previewDownload'),
  previewBody: $('previewBody'),
  previewFoot: $('previewFoot'),
  authScreen: $('authScreen'),
  authForm: $('authForm'),
  authDeviceNameInput: $('authDeviceNameInput'),
  authDeviceNameError: $('authDeviceNameError'),
  authPinInput: $('authPinInput'),
  authSubmitBtn: $('authSubmitBtn'),
  authError: $('authError'),
  targetSelect: $('targetSelect'),
  notesCount: $('notesCount'),
  notesForm: $('notesForm'),
  noteInput: $('noteInput'),
  noteSendBtn: $('noteSendBtn'),
  notesList: $('notesList'),
  clearNotesBtn: $('clearNotesBtn'),
  sortSelect: $('sortSelect'),
  shelfToolbar: $('shelfToolbar'),
  selectToggleBtn: $('selectToggleBtn'),
  selectToggleLabel: $('selectToggleLabel'),
  selectAllBtn: $('selectAllBtn'),
  selectionSummary: $('selectionSummary'),
  downloadZipBtn: $('downloadZipBtn'),
  downloadZipLabel: $('downloadZipLabel'),
  bulkDeleteBtn: $('bulkDeleteBtn'),
  bulkDeleteLabel: $('bulkDeleteLabel'),
  clearShelfBtn: $('clearShelfBtn'),
  joinInviteBtn: $('joinInviteBtn'),
  previewCounter: $('previewCounter'),
  previewPrev: $('previewPrev'),
  previewNext: $('previewNext'),
};

const ACCESS_TOKEN_KEY = 'parcel.accessToken';

function extractInitialJoinToken() {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('join');
    if (token) {
      params.delete('join');
      const query = params.toString();
      const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
      window.history.replaceState({}, document.title, nextUrl);
      return token.trim() || null;
    }
  } catch {
    // Ignore history API issues.
  }
  return null;
}

function loadAccessToken() {
  try {
    return localStorage.getItem(ACCESS_TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

function saveAccessToken(token) {
  try {
    if (token) localStorage.setItem(ACCESS_TOKEN_KEY, token);
    else localStorage.removeItem(ACCESS_TOKEN_KEY);
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

const state = {
  device: loadDevice(),
  files: [],
  filesLoaded: false,
  filesLoading: false,
  filesError: null,
  notes: [],
  notesLoaded: false,
  query: '',
  filter: 'all',
  sort: 'newest',
  selectMode: false,
  selectedIds: new Set(),
  targetDeviceId: '',
  uploads: [],
  uploadSeq: 0,
  devices: [],
  presenceInitialized: false,
  ws: null,
  wsConnected: false,
  reconnectAttempt: 0,
  reconnectTimer: null,
  info: null,
  infoLoading: false,
  infoLoaded: false,
  joinUrl: null,
  joinToken: extractInitialJoinToken(),
  maxFileSize: null,
  chunkSize: 4 * 1024 * 1024,
  deleteGraceMs: 5000,
  fileTtlHours: 0,
  storage: null,
  removingIds: new Set(),
  pendingDeleteId: null,
  deleteBusy: false,
  previewFileId: null,
  previewTextTruncated: false,
  isAuthenticated: false,
  accessToken: loadAccessToken(),
  httpSessionReady: false,
  revoked: false,
  lastNetNotice: null,
};

let uploadsRunning = false;
let copyResetTimer = null;
let textPreviewToken = 0;
let tickCount = 0;
let lastQr = { url: null, dataUrl: null };
const uploadEls = new Map();

/* -------------------------------------------------------------------------- */
/* Boot                                                                       */
/* -------------------------------------------------------------------------- */

function init() {
  const adminLink = $('adminLink');
  if (adminLink && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(window.location.hostname)) {
    adminLink.hidden = false;
  }
  applyDeviceToUI();
  renderDevices();
  bindEvents();
  loadInfo();
  connectSocket();
  window.setInterval(onTick, 60_000);
}

function applyDeviceToUI() {
  els.deviceChipIcon.className = `ph ph-${deviceIcon(state.device.kind)}`;
  els.deviceChipName.textContent = state.device.name;
}

// Authentication functions

function showAuthDeviceNameError(message) {
  if (!els.authDeviceNameError) return;
  els.authDeviceNameError.textContent = message || '';
  els.authDeviceNameError.hidden = !message;
  if (els.authDeviceNameInput) {
    if (message) els.authDeviceNameInput.setAttribute('aria-invalid', 'true');
    else els.authDeviceNameInput.removeAttribute('aria-invalid');
  }
}

function showAuthError(message) {
  if (!els.authError) return;
  els.authError.textContent = message || '';
  els.authError.hidden = !message;
  if (els.authPinInput) {
    if (message) els.authPinInput.setAttribute('aria-invalid', 'true');
    else els.authPinInput.removeAttribute('aria-invalid');
  }
}

function showAuthScreen({ nameConflict = false } = {}) {
  if (!els.authScreen) return;
  els.authScreen.hidden = false;
  showAuthError('');
  if (els.authSubmitBtn) {
    els.authSubmitBtn.textContent = state.revoked ? 'Request new code' : 'Verify device';
  }
  if (els.authDeviceNameInput) {
    els.authDeviceNameInput.disabled = state.revoked;
    els.authDeviceNameInput.value = state.device.name || '';
  }
  if (nameConflict && !state.revoked) {
    showAuthDeviceNameError('That device name is already in use. Choose a unique name.');
  } else {
    showAuthDeviceNameError('');
  }
  if (els.authPinInput) {
    els.authPinInput.disabled = state.revoked;
    els.authPinInput.value = '';
    els.authPinInput.removeAttribute('data-pin');
  }
  if (!state.revoked) {
    window.setTimeout(() => {
      try {
        const needsName = nameConflict || !els.authDeviceNameInput?.value.trim();
        if (needsName && els.authDeviceNameInput) {
          els.authDeviceNameInput.focus();
          els.authDeviceNameInput.select();
        } else {
          els.authPinInput?.focus();
        }
      } catch {
        // Ignore focus errors.
      }
    }, 30);
  }
  syncModalLock();
}

function hideAuthScreen() {
  if (!els.authScreen) return;
  els.authScreen.hidden = true;
  showAuthDeviceNameError('');
  showAuthError('');
  if (els.authDeviceNameInput) els.authDeviceNameInput.disabled = false;
  if (els.authPinInput) els.authPinInput.disabled = false;
  if (els.authSubmitBtn) els.authSubmitBtn.textContent = 'Verify device';
  syncModalLock();
}

function handleSendAuth(event) {
  if (event) event.preventDefault();
  if (state.revoked) {
    state.revoked = false;
    state.reconnectAttempt = 0;
    showAuthScreen();
    connectSocket();
    return;
  }
  const deviceName = (els.authDeviceNameInput ? els.authDeviceNameInput.value : '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  if (!deviceName) {
    showAuthDeviceNameError('Enter a device name.');
    els.authDeviceNameInput?.focus();
    return;
  }
  if (!isDeviceNameUnique(deviceName, state.devices, state.device.id)) {
    showAuthDeviceNameError('That device name is already in use. Choose a unique name.');
    els.authDeviceNameInput?.focus();
    els.authDeviceNameInput?.select();
    return;
  }
  const pin = (els.authPinInput ? els.authPinInput.value : '').trim();
  if (!/^\d{6}$/.test(pin)) {
    showAuthError('Enter the 6-digit code shown in the server terminal.');
    els.authPinInput?.focus();
    return;
  }
  showAuthDeviceNameError('');
  showAuthError('');
  const sent = sendSocket({ type: 'auth:verify', pin, deviceName });
  if (!sent) {
    showAuthError('Not connected to the server yet. Wait a moment and try again.');
  }
}

function authHeaders(extra = {}) {
  const headers = { ...extra };
  if (state.accessToken) headers.Authorization = `Bearer ${state.accessToken}`;
  return headers;
}

async function syncHttpSession(token) {
  if (!token) return false;
  try {
    const response = await fetch('/api/auth/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, deviceId: state.device.id }),
      cache: 'no-store',
    });
    if (!response.ok) return false;
    state.httpSessionReady = true;
    return true;
  } catch {
    return false;
  }
}

function clearHttpSession() {
  state.httpSessionReady = false;
  fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' }).catch(() => {});
}

function handleUnauthorized(message = 'Verify this device to access shared files.') {
  state.isAuthenticated = false;
  state.accessToken = null;
  state.httpSessionReady = false;
  saveAccessToken(null);
  clearHttpSession();
  showAuthScreen();
  showAuthError(message);
}

function handleRevoked(reason = 'Access was revoked from the host terminal.') {
  state.revoked = true;
  state.isAuthenticated = false;
  state.accessToken = null;
  state.httpSessionReady = false;
  state.files = [];
  state.filesLoaded = false;
  saveAccessToken(null);
  clearHttpSession();
  if (els.previewDialog?.open) els.previewDialog.close();
  if (els.confirmDialog?.open) els.confirmDialog.close();
  window.clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  renderFiles();
  showAuthScreen();
  showAuthError(reason);
  toast(reason, { iconName: 'warning-circle', type: 'error', timeout: 5000 });
}

async function handleAuthSuccess(token, device) {
  const wasAuthenticated = state.isAuthenticated;
  state.isAuthenticated = true;
  if (typeof token === 'string' && token) {
    state.accessToken = token;
    saveAccessToken(token);
  }
  if (device && typeof device.name === 'string' && device.name.trim()) {
    state.device = saveDeviceInfo({ name: device.name }, state.device);
    applyDeviceToUI();
  }
  const activeToken = state.accessToken;
  const sessionOk = await syncHttpSession(activeToken);
  if (!sessionOk) {
    handleUnauthorized('Could not start a verified session. Please try again.');
    return;
  }
  hideAuthScreen();
  const recoveredFromNotice = Boolean(state.lastNetNotice);
  state.lastNetNotice = null;
  if (recoveredFromNotice) {
    toast('Parcel is back online', { iconName: 'check' });
  } else if (!wasAuthenticated) {
    toast('Device verified', { iconName: 'check' });
  }
  state.joinToken = null;
  if (els.joinInviteBtn) els.joinInviteBtn.hidden = !state.joinUrl;
  renderDevices();
  loadNotes({ silent: true });
  if (state.filesLoaded) loadFiles({ silent: true });
  else if (!state.filesLoading) loadFiles();
}

function handleAuthFailed(message) {
  const isNameError = message?.field === 'deviceName';
  const reason =
    message?.reason ||
    (isNameError
      ? 'That device name is already in use. Choose a unique name.'
      : 'Invalid PIN. Please try again.');
  if (isNameError) {
    showAuthError('');
    showAuthDeviceNameError(reason);
    toast(reason, { iconName: 'warning-circle', type: 'error' });
    if (els.authDeviceNameInput) {
      els.authDeviceNameInput.focus();
      els.authDeviceNameInput.select();
    }
    return;
  }
  showAuthDeviceNameError('');
  showAuthError(reason);
  toast(reason, { iconName: 'warning-circle', type: 'error' });
  if (els.authPinInput) {
    els.authPinInput.value = '';
    els.authPinInput.focus();
  }
}

function onTick() {
  if (document.hidden) return;
  if (!els.fileArea.contains(document.activeElement)) renderFiles();
  renderDevices();
  tickCount += 1;
  if (tickCount % 2 === 0) loadInfo({ silent: true });
}

/* -------------------------------------------------------------------------- */
/* Dialogs + toasts                                                           */
/* -------------------------------------------------------------------------- */

function syncModalLock() {
  const authOpen = Boolean(els.authScreen && !els.authScreen.hidden);
  const anyOpen = authOpen || Boolean(document.querySelector('dialog[open]'));
  document.body.classList.toggle('has-modal', anyOpen);
}

function openDialog(dialog) {
  if (!dialog.open) dialog.showModal();
  syncModalLock();
}

function toast(message, { iconName = 'check', type = 'info', timeout = 3600, actionLabel = null, onAction = null } = {}) {
  const normalized = String(message ?? '');
  // Prevent duplicate identical toasts from stacking (e.g. reconnect loops when offline).
  if (!actionLabel) {
    for (const existing of els.toastStack.children) {
      if (!existing.classList.contains('is-leaving') && existing.dataset.message === normalized) {
        if (typeof existing._resetToastTimer === 'function') existing._resetToastTimer(timeout);
        return;
      }
    }
  }
  const actionBtn =
    actionLabel && typeof onAction === 'function'
      ? h(
          'button',
          {
            type: 'button',
            class: 'toast-action',
            text: actionLabel,
          }
        )
      : null;
  const el = h(
    'div',
    {
      class: 'toast',
      dataset: { type, message: normalized },
      role: type === 'error' ? 'alert' : 'status',
      title: 'Dismiss',
    },
    h('span', { class: 'toast-icon' }, icon(iconName)),
    h('span', { class: 'toast-text', text: normalized }),
    actionBtn
  );
  els.toastStack.append(el);
  while (els.toastStack.children.length > 3) els.toastStack.firstElementChild.remove();
  let timer = null;
  const dismiss = () => {
    if (!el.isConnected || el.classList.contains('is-leaving')) return;
    window.clearTimeout(timer);
    el.classList.add('is-leaving');
    window.setTimeout(() => el.remove(), 260);
  };
  el._resetToastTimer = (nextTimeout = timeout) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(dismiss, nextTimeout);
  };
  if (actionBtn) {
    actionBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      dismiss();
      onAction();
    });
  }
  timer = window.setTimeout(dismiss, timeout);
  el.addEventListener('click', dismiss);
}

/* -------------------------------------------------------------------------- */
/* Network status, join card, storage                                         */
/* -------------------------------------------------------------------------- */

function setNetState(next) {
  const labels = {
    live: 'Live',
    connecting: 'Connecting',
    reconnecting: 'Reconnecting',
    offline: 'Offline',
  };
  els.netPill.dataset.state = next;
  els.netLabel.textContent = labels[next] || 'Connecting';
  els.netPill.title =
    next === 'live'
      ? 'Connected to Parcel on this Wi-Fi'
      : next === 'connecting'
        ? 'Looking for Parcel on this Wi-Fi'
        : 'Trying to reconnect to Parcel';
}

async function loadInfo({ silent = false } = {}) {
  if (state.infoLoading) return;
  state.infoLoading = true;
  try {
    const response = await fetch('/api/info', { cache: 'no-store' });
    if (!response.ok) throw new Error('info failed');
    const info = await response.json();
    state.info = info;
    state.joinUrl = info.joinUrl || null;
    state.maxFileSize = Number.isFinite(info.maxFileSize) ? info.maxFileSize : null;
    if (Number.isFinite(info.chunkSize) && info.chunkSize > 0) state.chunkSize = info.chunkSize;
    if (Number.isFinite(info.deleteGraceMs)) state.deleteGraceMs = info.deleteGraceMs;
    if (Number.isFinite(info.fileTtlHours)) state.fileTtlHours = info.fileTtlHours;
    state.storage = info.storage || null;
    state.infoLoaded = true;
    if (state.maxFileSize) els.maxFileSizeLabel.textContent = formatBytes(state.maxFileSize);
    if (els.joinInviteBtn) els.joinInviteBtn.hidden = !(state.isAuthenticated && state.joinUrl);
    renderJoinCard(false);
    renderStorage();
  } catch {
    if (!silent) {
      state.info = null;
      state.joinUrl = null;
      state.infoLoaded = true;
      renderJoinCard(true);
    }
  } finally {
    state.infoLoading = false;
  }
}

function setQrEmpty(iconName, message) {
  els.qrBox.className = 'join-qr is-empty';
  els.qrBox.replaceChildren(icon(iconName), h('span', { text: message }));
  lastQr = { url: null, dataUrl: null };
}

function renderJoinCard(unreachable = false) {
  const joinUrl = state.joinUrl;
  const warningText = els.joinWarning.querySelector('span');
  if (!joinUrl) {
    els.joinWarning.hidden = false;
    warningText.textContent = unreachable
      ? 'Can’t reach Parcel right now. Check that the server window is still open, then refresh this page.'
      : 'No Wi-Fi network address was found. Connect this laptop to Wi-Fi and restart Parcel.';
    els.joinUrl.textContent = unreachable ? 'Server offline' : 'No Wi-Fi address';
    els.joinUrl.removeAttribute('title');
    els.copyUrlBtn.disabled = true;
    resetCopyButton();
    setQrEmpty('wifi-slash', unreachable ? 'Waiting for the server' : 'No Wi-Fi network found');
    return;
  }
  els.joinWarning.hidden = true;
  els.joinUrl.textContent = joinUrl.replace(/^https?:\/\//i, '');
  els.joinUrl.title = joinUrl;
  els.copyUrlBtn.disabled = false;
  if (state.info?.qrDataUrl) {
    if (lastQr.url !== joinUrl || lastQr.dataUrl !== state.info.qrDataUrl) {
      els.qrBox.className = 'join-qr';
      const img = h('img', {
        src: state.info.qrDataUrl,
        alt: `QR code to open Parcel at ${joinUrl}`,
        width: 400,
        height: 400,
        draggable: 'false',
      });
      els.qrBox.replaceChildren(img);
      lastQr = { url: joinUrl, dataUrl: state.info.qrDataUrl };
    }
  } else {
    setQrEmpty('qr-code', 'QR code unavailable');
  }
}

function resetCopyButton() {
  window.clearTimeout(copyResetTimer);
  delete els.copyUrlBtn.dataset.copied;
  els.copyUrlLabel.textContent = 'Copy';
  const copyIcon = els.copyUrlBtn.querySelector('i');
  if (copyIcon) copyIcon.className = 'ph ph-copy';
}

async function handleCopyUrl() {
  if (!state.joinUrl) return;
  const ok = await copyText(state.joinUrl);
  if (!ok) {
    toast('Couldn’t copy automatically. Select the address and copy it manually.', {
      iconName: 'warning-circle',
      type: 'error',
    });
    return;
  }
  els.copyUrlBtn.dataset.copied = 'true';
  els.copyUrlLabel.textContent = 'Copied';
  const copyIcon = els.copyUrlBtn.querySelector('i');
  if (copyIcon) copyIcon.className = 'ph ph-check';
  window.clearTimeout(copyResetTimer);
  copyResetTimer = window.setTimeout(resetCopyButton, 2000);
  toast('Address copied', { iconName: 'copy' });
}

function renderStorage() {
  const storage = state.storage;
  if (
    !storage ||
    !Number.isFinite(storage.freeBytes) ||
    !Number.isFinite(storage.totalBytes) ||
    storage.totalBytes <= 0
  ) {
    els.storageSection.hidden = true;
    return;
  }
  els.storageSection.hidden = false;
  els.storageFree.textContent = `${formatBytes(storage.freeBytes)} free`;
  const parcelBytes = state.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
  els.storageMeta.textContent = `${formatBytes(parcelBytes)} in the parcel · ${formatBytes(storage.totalBytes)} total`;
  const usedRatio = Math.min(1, Math.max(0, (storage.totalBytes - storage.freeBytes) / storage.totalBytes));
  els.storageBar.style.width = `${Math.min(100, Math.max(2, usedRatio * 100))}%`;
}

/* -------------------------------------------------------------------------- */
/* Rename this device                                                         */
/* -------------------------------------------------------------------------- */

function openRenameDialog() {
  if (!els.renameDialog.open) {
    els.renameInput.value = state.device.name;
    els.renameError.hidden = true;
    els.renameError.textContent = '';
    els.renameInput.removeAttribute('aria-invalid');
    openDialog(els.renameDialog);
  }
  window.setTimeout(() => {
    try {
      els.renameInput.focus();
      els.renameInput.select();
    } catch {
      // Focus is a nicety; ignore browsers that refuse it.
    }
  }, 30);
}

function handleRenameSubmit(event) {
  event.preventDefault();
  const name = els.renameInput.value.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) {
    els.renameError.textContent = 'Give this device a name first.';
    els.renameError.hidden = false;
    els.renameInput.setAttribute('aria-invalid', 'true');
    els.renameInput.focus();
    return;
  }
  const previous = state.device.name;
  if (name === previous) {
    els.renameDialog.close();
    return;
  }
  if (!isDeviceNameUnique(name, state.devices, state.device.id)) {
    els.renameError.textContent = 'That device name is already in use. Choose a unique name.';
    els.renameError.hidden = false;
    els.renameInput.setAttribute('aria-invalid', 'true');
    els.renameInput.focus();
    els.renameInput.select();
    return;
  }
  if (sendSocket({ type: 'rename', device: { name } })) {
    return;
  }
  state.device = saveDeviceInfo({ name }, state.device);
  applyDeviceToUI();
  renderDevices();
  toast(`This device is now “${truncate(name, 28)}”`, { iconName: 'pencil-simple' });
  els.renameDialog.close();
}

function handleRenameSuccess(device) {
  if (!device || typeof device.name !== 'string' || !device.name.trim()) return;
  const previous = state.device.name;
  state.device = saveDeviceInfo({ name: device.name }, state.device);
  applyDeviceToUI();
  renderDevices();
  if (els.renameDialog.open) els.renameDialog.close();
  if (device.name !== previous) {
    toast(`This device is now “${truncate(device.name, 28)}”`, { iconName: 'pencil-simple' });
  }
}

function handleRenameFailed(message) {
  const reason = message?.reason || 'That device name is already in use. Choose a unique name.';
  if (els.renameDialog.open) {
    els.renameError.textContent = reason;
    els.renameError.hidden = false;
    els.renameInput.setAttribute('aria-invalid', 'true');
    els.renameInput.focus();
    els.renameInput.select();
  }
  toast(reason, { iconName: 'warning-circle', type: 'error' });
}

/* -------------------------------------------------------------------------- */
/* Presence                                                                   */
/* -------------------------------------------------------------------------- */

function renderDevices() {
  const selfId = state.device.id;
  const presence = state.devices.filter((device) => device && typeof device.id === 'string');
  const selfInPresence = presence.some((device) => device.id === selfId);
  const items = [];

  if (!selfInPresence) items.push({ ...state.device, joinedAt: '', pending: true });
  for (const device of presence) items.push(device);
  items.sort((a, b) => {
    if (a.id === selfId) return -1;
    if (b.id === selfId) return 1;
    return String(a.joinedAt).localeCompare(String(b.joinedAt));
  });

  els.roomCount.textContent = String(items.length);
  els.roomCount.setAttribute('aria-label', `${items.length} ${items.length === 1 ? 'device' : 'devices'} in this room`);

  // Keep target device selector synced with online peers.
  if (els.targetSelect) {
    const others = items.filter((device) => device.id !== selfId && !device.pending);
    if (state.targetDeviceId && !others.some((d) => d.id === state.targetDeviceId)) {
      state.targetDeviceId = '';
    }
    const opts = [
      h('option', { value: '', text: 'Everyone' }),
      ...others.map((d) => h('option', { value: d.id, text: `For ${d.name}` })),
    ];
    els.targetSelect.replaceChildren(...opts);
    els.targetSelect.value = state.targetDeviceId;
  }

  els.deviceList.replaceChildren(
    ...items.map((device) => {
      const isSelf = device.id === selfId;
      const pending = isSelf && (!state.wsConnected || device.pending);
      const meta = isSelf
        ? pending
          ? 'This device · waiting for server'
          : 'This device'
        : `Joined ${timeAgo(device.joinedAt)}`;
      const tag = isSelf ? (pending ? '…' : 'You') : 'Here';
      const name = isSelf ? state.device.name : device.name;
      return h(
        'li',
        { class: `device-item${isSelf ? ' is-self' : ''}${pending ? ' is-pending' : ''}` },
        h('span', { class: 'device-avatar' }, icon(deviceIcon(device.kind))),
        h(
          'div',
          { class: 'device-info' },
          h('span', { class: 'device-name', text: name, title: name }),
          h('span', { class: 'device-meta', text: meta })
        ),
        h('span', { class: 'live-tag' }, h('span', { class: 'live-dot' }), tag)
      );
    })
  );
}

function handlePresence(devices) {
  const selfId = state.device.id;
  const previousIds = new Set(state.devices.map((device) => device.id));
  const valid = devices.filter((device) => device && typeof device.id === 'string');
  if (state.presenceInitialized) {
    for (const device of valid) {
      if (device.id !== selfId && !previousIds.has(device.id)) {
        toast(`${device.name} joined the room`, { iconName: deviceIcon(device.kind) });
      }
    }
  }
  state.presenceInitialized = true;
  state.devices = valid;
  renderDevices();
}

/* -------------------------------------------------------------------------- */
/* WebSocket                                                                  */
/* -------------------------------------------------------------------------- */

function sendSocket(payload) {
  const ws = state.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function connectSocket() {
  window.clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  setNetState(state.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

  let ws;
  try {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
  } catch {
    scheduleReconnect();
    return;
  }
  state.ws = ws;

  ws.addEventListener('open', () => {
    if (state.ws !== ws) return;
    state.wsConnected = true;
    state.reconnectAttempt = 0;

    const hello = { type: 'hello', device: { ...state.device } };
    if (state.accessToken) hello.token = state.accessToken;
    else if (state.joinToken) hello.joinToken = state.joinToken;
    sendSocket(hello);

    setNetState('live');
    if (state.httpSessionReady) {
      if (state.filesLoaded) loadFiles({ silent: true });
      else if (!state.filesLoading) loadFiles();
    }
    if (state.infoLoaded) loadInfo({ silent: true });
    else if (!state.infoLoading) loadInfo();
    renderDevices();
  });

  ws.addEventListener('message', (event) => {
    if (state.ws !== ws) return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;

    if (message.type === 'presence') {
      handlePresence(Array.isArray(message.devices) ? message.devices : []);
    } else if (message.type === 'file:added') {
      handleFileAdded(message.file, { restored: Boolean(message.restored) });
    } else if (message.type === 'file:removed') {
      handleFileRemoved(message.id, { undoable: Boolean(message.undoable) });
    } else if (message.type === 'note:added') {
      handleNoteAdded(message.note);
    } else if (message.type === 'note:removed') {
      handleNoteRemoved(message.id);
    } else if (message.type === 'auth:request') {
      // Server rejected any saved token or requires a fresh PIN verification.
      state.isAuthenticated = false;
      state.accessToken = null;
      state.httpSessionReady = false;
      saveAccessToken(null);
      clearHttpSession();
      showAuthScreen({ nameConflict: Boolean(message.nameConflict) });
      if (message.joinExpired) {
        showAuthError('That QR join link expired or was already used. Enter the 6-digit code instead.');
      }
    } else if (message.type === 'auth:success') {
      handleAuthSuccess(message.token, message.device);
    } else if (message.type === 'auth:failed') {
      handleAuthFailed(message);
    } else if (message.type === 'auth:revoked') {
      handleRevoked(message.reason);
    } else if (message.type === 'server:offline') {
      setNetState('offline');
      if (state.lastNetNotice !== 'server:offline') {
        state.lastNetNotice = 'server:offline';
        toast(message.reason || 'Host paused Parcel temporarily. Waiting to reconnect…', {
          iconName: 'pause-circle',
          type: 'info',
          timeout: 5000,
        });
      }
    } else if (message.type === 'device:paused') {
      setNetState('offline');
      if (state.lastNetNotice !== 'device:paused') {
        state.lastNetNotice = 'device:paused';
        toast(message.reason || 'This device was temporarily set offline by the host.', {
          iconName: 'pause-circle',
          type: 'error',
          timeout: 5000,
        });
      }
    } else if (message.type === 'rename:success') {
      handleRenameSuccess(message.device);
    } else if (message.type === 'rename:failed') {
      handleRenameFailed(message);
    }
  });

  ws.addEventListener('close', () => {
    if (state.ws !== ws) return;
    state.ws = null;
    state.wsConnected = false;
    state.devices = [];
    state.presenceInitialized = false;
    renderDevices();
    if (state.revoked) {
      setNetState('offline');
      return;
    }
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    try {
      ws.close();
    } catch {
      // The close event will schedule a reconnect.
    }
  });
}

function scheduleReconnect() {
  if (state.reconnectTimer || state.revoked) return;
  state.reconnectAttempt = Math.min(state.reconnectAttempt + 1, 12);
  setNetState(navigator.onLine === false ? 'offline' : 'reconnecting');
  const delay = Math.min(600 + state.reconnectAttempt * 450, 5000);
  state.reconnectTimer = window.setTimeout(() => {
    state.reconnectTimer = null;
    connectSocket();
  }, delay);
}

/* -------------------------------------------------------------------------- */
/* Event wiring                                                               */
/* -------------------------------------------------------------------------- */

function bindEvents() {
  // Dropzone opens the native file picker (click + keyboard).
  els.dropzone.addEventListener('click', (event) => {
    if (event.target === els.fileInput) return;
    if (event.target.closest('.dropzone-target')) return;
    els.fileInput.click();
  });
  els.dropzone.addEventListener('keydown', (event) => {
    if (event.target.closest('.dropzone-target')) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      els.fileInput.click();
    }
  });
  if (els.targetSelect) {
    els.targetSelect.addEventListener('change', () => {
      state.targetDeviceId = els.targetSelect.value || '';
    });
  }
  if (els.notesForm) {
    els.notesForm.addEventListener('submit', handleNoteSubmit);
  }
  if (els.noteInput) {
    els.noteInput.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        handleNoteSubmit(event);
      }
    });
  }
  if (els.notesList) {
    els.notesList.addEventListener('click', handleNotesListClick);
  }
  if (els.clearNotesBtn) {
    els.clearNotesBtn.addEventListener('click', handleClearNotes);
  }
  if (els.sortSelect) {
    els.sortSelect.addEventListener('change', () => {
      state.sort = els.sortSelect.value || 'newest';
      renderFiles({ animate: true });
    });
  }
  if (els.selectToggleBtn) {
    els.selectToggleBtn.addEventListener('click', () => {
      state.selectMode = !state.selectMode;
      if (!state.selectMode) state.selectedIds.clear();
      renderFiles();
    });
  }
  if (els.selectAllBtn) {
    els.selectAllBtn.addEventListener('click', () => {
      const visible = getVisibleFiles();
      const allSelected = visible.length > 0 && visible.every((f) => state.selectedIds.has(f.id));
      if (allSelected) {
        for (const f of visible) state.selectedIds.delete(f.id);
      } else {
        for (const f of visible) state.selectedIds.add(f.id);
      }
      renderFiles();
    });
  }
  if (els.bulkDeleteBtn) {
    els.bulkDeleteBtn.addEventListener('click', handleBulkDelete);
  }
  if (els.clearShelfBtn) {
    els.clearShelfBtn.addEventListener('click', handleClearShelf);
  }
  if (els.joinInviteBtn) {
    els.joinInviteBtn.addEventListener('click', handleGenerateJoinInvite);
  }
  if (els.previewPrev) {
    els.previewPrev.addEventListener('click', () => navigatePreview(-1));
  }
  if (els.previewNext) {
    els.previewNext.addEventListener('click', () => navigatePreview(1));
  }
  if (els.previewBody) {
    let touchStartX = null;
    els.previewBody.addEventListener(
      'touchstart',
      (event) => {
        touchStartX = event.touches.length === 1 ? event.touches[0].clientX : null;
      },
      { passive: true }
    );
    els.previewBody.addEventListener(
      'touchend',
      (event) => {
        if (touchStartX === null || event.changedTouches.length !== 1) return;
        const dx = event.changedTouches[0].clientX - touchStartX;
        touchStartX = null;
        if (Math.abs(dx) > 55) navigatePreview(dx < 0 ? 1 : -1);
      },
      { passive: true }
    );
  }
  // Clipboard paste: images/files upload immediately; text fills the note box.
  document.addEventListener('paste', (event) => {
    if (!state.isAuthenticated) return;
    if (document.querySelector('dialog[open]')) return;
    const data = event.clipboardData;
    if (!data) return;
    const pastedFiles = [];
    if (data.files && data.files.length > 0) {
      for (const file of data.files) pastedFiles.push(file);
    } else if (data.items) {
      for (const item of data.items) {
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file) pastedFiles.push(file);
        }
      }
    }
    if (pastedFiles.length > 0) {
      event.preventDefault();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const normalized = pastedFiles.map((file, idx) => {
        if (file.name && file.name !== 'image.png') return file;
        const ext = (file.type?.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
        return new File([file], `pasted-${stamp}${pastedFiles.length > 1 ? `-${idx + 1}` : ''}.${ext}`, {
          type: file.type || 'image/png',
        });
      });
      queueFiles(normalized);
      toast(`Pasted ${normalized.length} ${normalized.length === 1 ? 'file' : 'files'}`, { iconName: 'clipboard' });
      return;
    }
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (!typing && els.noteInput) {
      const text = data.getData('text/plain');
      if (text && text.trim()) {
        event.preventDefault();
        els.noteInput.value = text.trim().slice(0, 16000);
        els.noteInput.focus();
        toast('Pasted into Notes — press Ctrl+Enter to send', { iconName: 'note' });
      }
    }
  });
  els.fileInput.addEventListener('change', () => {
    queueFiles(els.fileInput.files);
    els.fileInput.value = '';
  });

  // Drag and drop anywhere on the page.
  let dragDepth = 0;
  const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
  window.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    document.body.classList.add('is-dragging');
  });
  window.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', () => {
    if (dragDepth === 0) return;
    dragDepth -= 1;
    if (dragDepth === 0) document.body.classList.remove('is-dragging');
  });
  window.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('is-dragging');
    const files = event.dataTransfer?.files;
    if (files && files.length) queueFiles(files);
  });
  window.addEventListener('blur', () => {
    dragDepth = 0;
    document.body.classList.remove('is-dragging');
  });

  // Rename + copy + filters + search.
  els.deviceChip.addEventListener('click', openRenameDialog);
  els.renameForm.addEventListener('submit', handleRenameSubmit);
  els.renameInput.addEventListener('input', () => {
    els.renameError.hidden = true;
    els.renameError.textContent = '';
    els.renameInput.removeAttribute('aria-invalid');
  });
  els.copyUrlBtn.addEventListener('click', handleCopyUrl);
  if (els.authForm) els.authForm.addEventListener('submit', handleSendAuth);
  else if (els.authSubmitBtn) els.authSubmitBtn.addEventListener('click', handleSendAuth);
  if (els.authDeviceNameInput) {
    els.authDeviceNameInput.addEventListener('input', () => showAuthDeviceNameError(''));
  }
  if (els.authPinInput) {
    els.authPinInput.addEventListener('input', () => showAuthError(''));
  }

  els.filterRow.addEventListener('click', (event) => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    const next = button.dataset.filter;
    if (!next || next === state.filter) return;
    state.filter = next;
    renderFilterCounts();
    renderFiles({ animate: true });
  });

  els.searchInput.addEventListener('input', () => {
    state.query = els.searchInput.value;
    els.searchClear.hidden = state.query.length === 0;
    renderFiles();
  });
  els.searchClear.addEventListener('click', () => {
    clearSearchAndFilters();
    els.searchInput.focus();
  });

  els.fileArea.addEventListener('click', handleFileAreaClick);
  els.uploadList.addEventListener('click', handleUploadAreaClick);
  els.confirmDeleteBtn.addEventListener('click', handleConfirmDelete);

  // Dialog close buttons, backdrop clicks, cleanup.
  document.querySelectorAll('[data-close-dialog]').forEach((button) => {
    button.addEventListener('click', () => button.closest('dialog')?.close());
  });
  for (const dialog of [els.renameDialog, els.confirmDialog, els.previewDialog]) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', syncModalLock);
  }
  els.renameDialog.addEventListener('close', () => {
    els.renameError.hidden = true;
    els.renameError.textContent = '';
    els.renameInput.removeAttribute('aria-invalid');
  });
  els.confirmDialog.addEventListener('close', () => {
    state.pendingDeleteId = null;
    resetConfirmUi();
  });
  els.previewDialog.addEventListener('close', cleanupPreview);

  // Reconnect when the tab wakes up or the network returns.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || state.revoked) return;
    if (!state.ws && !state.reconnectTimer) connectSocket();
    if (state.ws && state.ws.readyState === WebSocket.CLOSED) connectSocket();
    renderFiles();
  });
  window.addEventListener('online', () => {
    if (!state.ws && !state.revoked) {
      window.clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
      connectSocket();
    }
  });
  window.addEventListener('offline', () => {
    if (!state.wsConnected) setNetState('offline');
  });

  // Sync device name and auth token across tabs on this device.
  window.addEventListener('storage', (event) => {
    if (event.key === ACCESS_TOKEN_KEY) {
      state.accessToken = event.newValue || null;
      return;
    }
    if (event.key !== DEVICE_KEY) return;
    const updated = loadStoredDevice();
    if (!updated || updated.id !== state.device.id || updated.name === state.device.name) return;
    state.device = { ...state.device, name: updated.name };
    applyDeviceToUI();
    renderDevices();
    sendSocket({ type: 'rename', device: { name: updated.name } });
  });

  // Press "/" to jump to search; ArrowLeft/ArrowRight navigate preview lightbox.
  document.addEventListener('keydown', (event) => {
    if (els.previewDialog?.open) {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        navigatePreview(-1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        navigatePreview(1);
        return;
      }
    }
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (typing) return;
    event.preventDefault();
    els.searchInput.focus();
    els.searchInput.select();
  });
}

/* -------------------------------------------------------------------------- */
/* Files: loading, filtering, rendering                                       */
/* -------------------------------------------------------------------------- */

function rawUrl(id) {
  return `/api/files/${encodeURIComponent(id)}/raw`;
}

function downloadUrl(id) {
  return `/api/files/${encodeURIComponent(id)}/download`;
}

async function loadFiles({ silent = false } = {}) {
  if (state.filesLoading) return;
  state.filesLoading = true;
  if (!silent) {
    state.filesError = null;
    renderFiles();
  }
  try {
    const response = await fetch('/api/files', {
      cache: 'no-store',
      headers: authHeaders(),
    });
    if (response.status === 401) {
      state.filesLoading = false;
      handleUnauthorized();
      return;
    }
    if (!response.ok) throw new Error('files failed');
    const data = await response.json();
    state.files = Array.isArray(data.files)
      ? data.files.filter((file) => file && typeof file.id === 'string')
      : [];
    state.filesLoaded = true;
    state.filesError = null;
    state.filesLoading = false;
    renderFiles({ animate: true });
  } catch {
    state.filesLoading = false;
    if (silent && state.filesLoaded) return;
    state.filesError =
      'The server didn’t answer. Check that Parcel is still running on the laptop, then try again.';
    renderFiles();
  }
}

function getVisibleFiles() {
  const query = state.query.trim().toLowerCase();
  const filtered = state.files.filter((file) => {
    if (state.filter !== 'all' && fileCategory(file) !== state.filter) return false;
    if (query && !String(file.name || '').toLowerCase().includes(query)) return false;
    return true;
  });
  if (state.sort === 'largest') {
    return filtered.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
  }
  if (state.sort === 'name') {
    return filtered.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }));
  }
  return filtered.sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
}

function getPreviewableFiles() {
  return getVisibleFiles().filter((file) => Boolean(file.preview));
}

function updateShelfToolbar() {
  if (!els.shelfToolbar) return;
  const hasFiles = state.files.length > 0;
  els.shelfToolbar.hidden = !hasFiles;
  if (!hasFiles) {
    state.selectMode = false;
    state.selectedIds.clear();
    return;
  }
  // Drop stale selections
  const existingIds = new Set(state.files.map((f) => f.id));
  for (const id of [...state.selectedIds]) {
    if (!existingIds.has(id)) state.selectedIds.delete(id);
  }
  const selectedCount = state.selectedIds.size;
  if (els.selectToggleLabel) {
    els.selectToggleLabel.textContent = state.selectMode ? 'Cancel' : 'Select';
  }
  if (els.selectAllBtn) {
    els.selectAllBtn.hidden = !state.selectMode;
    const visible = getVisibleFiles();
    const allSelected = visible.length > 0 && visible.every((f) => state.selectedIds.has(f.id));
    els.selectAllBtn.textContent = allSelected ? 'Unselect all' : 'Select all';
  }
  if (els.selectionSummary) {
    els.selectionSummary.hidden = !state.selectMode;
    els.selectionSummary.textContent = `${selectedCount} selected`;
  }
  if (els.downloadZipBtn) {
    els.downloadZipBtn.hidden = false;
    if (selectedCount > 0) {
      els.downloadZipBtn.href = `/api/files/archive?ids=${encodeURIComponent([...state.selectedIds].join(','))}`;
      if (els.downloadZipLabel) els.downloadZipLabel.textContent = `Download ZIP (${selectedCount})`;
    } else {
      els.downloadZipBtn.href = '/api/files/archive';
      if (els.downloadZipLabel) els.downloadZipLabel.textContent = 'Download all ZIP';
    }
  }
  if (els.bulkDeleteBtn) {
    els.bulkDeleteBtn.hidden = !(state.selectMode && selectedCount > 0);
    if (els.bulkDeleteLabel) els.bulkDeleteLabel.textContent = `Delete (${selectedCount})`;
  }
  if (els.clearShelfBtn) {
    els.clearShelfBtn.hidden = state.selectMode;
  }
}

/* -------------------------------------------------------------------------- */
/* One-time QR join link                                                      */
/* -------------------------------------------------------------------------- */

async function handleGenerateJoinInvite() {
  if (!els.joinInviteBtn) return;
  els.joinInviteBtn.disabled = true;
  try {
    const response = await fetch('/api/join-link', {
      method: 'POST',
      headers: authHeaders(),
    });
    if (response.status === 401) {
      handleUnauthorized();
      return;
    }
    if (!response.ok) throw new Error('Could not generate invite link.');
    const data = await response.json();
    if (data?.qrDataUrl && data?.url) {
      els.qrBox.className = 'join-qr';
      els.qrBox.replaceChildren(h('img', { src: data.qrDataUrl, alt: 'One-time Parcel join QR code' }));
      els.joinUrl.textContent = data.url.replace(/^https?:\/\//i, '');
      els.joinUrl.title = data.url;
      lastQr = { url: data.url, dataUrl: data.qrDataUrl };
      toast('One-time QR ready — valid for 15 minutes', { iconName: 'qr-code' });
    }
  } catch (error) {
    toast(error.message || 'Could not generate QR link.', { iconName: 'warning-circle', type: 'error' });
  } finally {
    els.joinInviteBtn.disabled = false;
  }
}

/* -------------------------------------------------------------------------- */
/* Notes & links                                                              */
/* -------------------------------------------------------------------------- */

async function loadNotes({ silent = false } = {}) {
  try {
    const response = await fetch('/api/notes', { cache: 'no-store', headers: authHeaders() });
    if (response.status === 401) return;
    if (!response.ok) return;
    const data = await response.json();
    state.notes = Array.isArray(data.notes) ? data.notes : [];
    state.notesLoaded = true;
    renderNotes();
  } catch {
    if (!silent) toast('Could not load notes.', { iconName: 'warning-circle', type: 'error' });
  }
}

function renderNotes() {
  if (!els.notesList) return;
  if (els.notesCount) els.notesCount.textContent = String(state.notes.length);
  if (els.clearNotesBtn) els.clearNotesBtn.hidden = state.notes.length === 0;
  els.notesList.replaceChildren(
    ...state.notes.map((note) => {
      const senderName = note.sender?.name || 'Someone';
      const urls = Array.isArray(note.urls) ? note.urls : [];
      return h(
        'div',
        { class: 'note-item', dataset: { noteId: note.id } },
        h('p', { class: 'note-text', text: note.text }),
        h(
          'div',
          { class: 'note-meta' },
          h(
            'div',
            { class: 'note-meta-left' },
            icon(deviceIcon(note.sender?.kind)),
            h('span', { text: senderName }),
            h('span', { class: 'meta-sep', 'aria-hidden': 'true' }),
            h('time', { datetime: note.createdAt, text: timeAgo(note.createdAt) }),
            note.recipient
              ? h('span', { class: 'recipient-badge', text: `For ${note.recipient.name}` })
              : null
          ),
          h(
            'div',
            { class: 'note-actions' },
            ...urls.slice(0, 2).map((url) =>
              h(
                'a',
                {
                  class: 'note-link',
                  href: url,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  title: url,
                },
                icon('arrow-square-out'),
                'Open link'
              )
            ),
            h(
              'button',
              { type: 'button', class: 'icon-btn', dataset: { noteAction: 'copy' }, title: 'Copy note', 'aria-label': 'Copy note' },
              icon('copy')
            ),
            h(
              'button',
              { type: 'button', class: 'icon-btn danger', dataset: { noteAction: 'delete' }, title: 'Delete note', 'aria-label': 'Delete note' },
              icon('trash')
            )
          )
        )
      );
    })
  );
}

async function handleNoteSubmit(event) {
  if (event) event.preventDefault();
  const text = (els.noteInput?.value || '').trim();
  if (!text) return;
  if (els.noteSendBtn) els.noteSendBtn.disabled = true;
  try {
    const response = await fetch('/api/notes', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        text,
        targetDeviceId: state.targetDeviceId || undefined,
      }),
    });
    if (response.status === 401) {
      handleUnauthorized();
      return;
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not send note.');
    if (els.noteInput) els.noteInput.value = '';
    if (data?.note) handleNoteAdded(data.note, { fromSelf: true });
    toast('Note sent', { iconName: 'check' });
  } catch (error) {
    toast(error.message || 'Could not send note.', { iconName: 'warning-circle', type: 'error' });
  } finally {
    if (els.noteSendBtn) els.noteSendBtn.disabled = false;
  }
}

async function handleNotesListClick(event) {
  const button = event.target.closest('[data-note-action]');
  if (!button) return;
  const item = button.closest('[data-note-id]');
  if (!item) return;
  const note = state.notes.find((n) => n.id === item.dataset.noteId);
  if (!note) return;
  const action = button.dataset.noteAction;
  if (action === 'copy') {
    const ok = await copyText(note.text);
    toast(ok ? 'Copied note' : 'Could not copy note', { iconName: ok ? 'check' : 'warning-circle' });
  } else if (action === 'delete') {
    try {
      await fetch(`/api/notes/${encodeURIComponent(note.id)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      handleNoteRemoved(note.id);
    } catch {
      toast('Could not delete note.', { iconName: 'warning-circle', type: 'error' });
    }
  }
}

async function handleClearNotes() {
  try {
    const response = await fetch('/api/notes', {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (response.ok) {
      state.notes = [];
      renderNotes();
      toast('Cleared notes', { iconName: 'broom' });
    }
  } catch {
    toast('Could not clear notes.', { iconName: 'warning-circle', type: 'error' });
  }
}

function handleNoteAdded(note, { fromSelf = false } = {}) {
  if (!note || typeof note.id !== 'string') return;
  if (state.notes.some((item) => item.id === note.id)) return;
  state.notes.unshift(note);
  renderNotes();
  if (!fromSelf && note.sender?.id !== state.device.id) {
    toast(`${note.sender?.name || 'Another device'} shared a note`, { iconName: 'note' });
  }
}

function handleNoteRemoved(id) {
  const idx = state.notes.findIndex((item) => item.id === id);
  if (idx >= 0) {
    state.notes.splice(idx, 1);
    renderNotes();
  }
}

function renderFilterCounts() {
  const counts = { all: state.files.length, images: 0, docs: 0, media: 0, other: 0 };
  for (const file of state.files) counts[fileCategory(file)] += 1;
  els.filterRow.querySelectorAll('[data-filter]').forEach((button) => {
    const key = button.dataset.filter;
    const active = key === state.filter;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    const badge = button.querySelector('[data-count]');
    if (badge) badge.textContent = String(counts[key] ?? 0);
  });
}

function updateShelfMeta(visibleCount) {
  const total = state.files.length;
  els.fileCount.textContent = String(total);
  els.fileCount.setAttribute('aria-label', `${total} ${total === 1 ? 'file' : 'files'} in the parcel`);
  if (total === 0) {
    els.shelfSummary.textContent = '0 files';
    return;
  }
  const filtered = state.filter !== 'all' || state.query.trim() !== '';
  if (filtered) {
    els.shelfSummary.textContent = `Showing ${visibleCount} of ${total} ${total === 1 ? 'file' : 'files'}`;
  } else {
    const bytes = state.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
    els.shelfSummary.textContent = `${total} ${total === 1 ? 'file' : 'files'} · ${formatBytes(bytes)}`;
  }
}

function clearSearchAndFilters() {
  state.query = '';
  state.filter = 'all';
  els.searchInput.value = '';
  els.searchClear.hidden = true;
  renderFilterCounts();
  renderFiles({ animate: true });
}

function actionButton(iconName, ariaLabel, title, action, extraClass = '') {
  return h(
    'button',
    {
      type: 'button',
      class: `icon-btn action-btn${extraClass ? ` ${extraClass}` : ''}`,
      dataset: { action },
      'aria-label': ariaLabel,
      title,
    },
    icon(iconName)
  );
}

function buildFileRow(file, index, { animate = false, fresh = false } = {}) {
  const canPreview = Boolean(file.preview);
  const uploader =
    file.uploader && typeof file.uploader === 'object'
      ? file.uploader
      : { name: 'Someone', kind: 'desktop' };
  const uploaderName = uploader.name || 'Someone';

  const isSelected = state.selectedIds.has(file.id);
  const rowAttrs = {
    class: `file-row${animate ? ' is-entering' : ''}${fresh ? ' is-fresh' : ''}${isSelected ? ' is-selected' : ''}`,
    dataset: { fileId: file.id },
  };
  if (animate) rowAttrs.style = `--i:${Math.min(index, 6)}`;

  const checkboxEl = state.selectMode
    ? h(
        'label',
        { class: 'file-check', title: `Select ${file.name}` },
        h('input', {
          type: 'checkbox',
          checked: isSelected,
          dataset: { action: 'toggle-select' },
          'aria-label': `Select ${file.name}`,
        })
      )
    : null;

  const fallbackIcon = icon(fileIcon(file), 'fallback-icon');
  let thumb;
  if (canPreview) {
    thumb = h(
      'button',
      {
        type: 'button',
        class: 'file-thumb',
        dataset: { action: 'preview' },
        'aria-label': `Preview ${file.name}`,
        title: 'Preview',
      },
      fallbackIcon
    );
  } else {
    thumb = h(
      'span',
      { class: 'file-thumb', 'aria-hidden': 'true', title: kindLabel(file) },
      fallbackIcon
    );
  }
  if (file.preview === 'image') {
    const img = h('img', {
      src: rawUrl(file.id),
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      draggable: 'false',
    });
    img.addEventListener('error', () => img.remove());
    thumb.append(img);
  }

  const nameContent = h('span', { class: 'file-name', text: file.name });
  nameContent.title = file.name;
  const nameEl = canPreview
    ? h(
        'button',
        {
          type: 'button',
          class: 'file-open',
          dataset: { action: 'preview' },
          title: `Preview ${file.name}`,
        },
        nameContent
      )
    : nameContent;

  const meta = h(
    'div',
    { class: 'file-meta' },
    h('span', { class: 'kind-pill', text: kindLabel(file) }),
    h('span', { class: 'meta-sep', 'aria-hidden': 'true' }),
    h('span', { text: formatBytes(Number(file.size) || 0) }),
    h('span', { class: 'meta-sep', 'aria-hidden': 'true' }),
    h('time', {
      datetime: file.uploadedAt,
      title: fullDate(file.uploadedAt),
      text: timeAgo(file.uploadedAt),
    }),
    h('span', { class: 'meta-sep sep-uploader', 'aria-hidden': 'true' }),
    h(
      'span',
      { class: 'meta-uploader', title: `Sent from ${uploaderName}` },
      icon(deviceIcon(uploader.kind)),
      h('span', { text: uploaderName })
    ),
    file.recipient
      ? h('span', { class: 'recipient-badge', title: `Private drop for ${file.recipient.name}`, text: `For ${file.recipient.name}` })
      : null,
    file.expiresAt
      ? h('span', { class: 'ttl-badge', title: `Expires ${fullDate(file.expiresAt)}`, text: 'Auto-expire' })
      : null
  );

  const actions = h(
    'div',
    { class: 'file-actions' },
    canPreview ? actionButton('eye', `Preview ${file.name}`, 'Preview', 'preview', 'action-preview') : null,
    h(
      'a',
      {
        class: 'icon-btn action-btn',
        href: downloadUrl(file.id),
        download: file.name,
        'aria-label': `Download ${file.name}`,
        title: 'Download',
      },
      icon('download-simple')
    ),
    actionButton('trash', `Remove ${file.name}`, 'Remove', 'delete', 'danger')
  );

  return h('div', rowAttrs, checkboxEl, thumb, h('div', { class: 'file-info' }, nameEl, meta), actions);
}

function buildSkeletons() {
  const wrap = h('div', {
    class: 'skeleton-list',
    role: 'status',
    'aria-label': 'Loading files',
  });
  for (let i = 0; i < 3; i += 1) {
    wrap.append(
      h(
        'div',
        { class: 'skeleton-row' },
        h('span', { class: 'sk sk-thumb' }),
        h('div', {}, h('div', { class: 'sk sk-line' }), h('div', { class: 'sk sk-line short' })),
        h('span', { class: 'sk sk-actions' })
      )
    );
  }
  return wrap;
}

function buildEmptyState() {
  const art = h(
    'div',
    { class: 'empty-art', 'aria-hidden': 'true' },
    h('span', { class: 'empty-stamp' }, icon('package')),
    h('span', { class: 'empty-art-badge' }, icon('plus'))
  );
  return h(
    'div',
    { class: 'empty-state' },
    art,
    h('h3', { text: 'The parcel is empty' }),
    h('p', { text: 'Drop a file above and it will appear on every device in this room.' })
  );
}

function buildNoMatches() {
  const query = state.query.trim();
  let title = 'Nothing matches';
  let body = 'Try another name, or clear the filters to see everything in the parcel.';
  if (query && state.filter === 'all') {
    title = `No files match “${truncate(query, 28)}”`;
    body = 'Try a shorter name, or clear the search to see everything in the parcel.';
  } else if (!query && state.filter !== 'all') {
    const labels = { images: 'images', docs: 'documents', media: 'audio or video', other: 'other files' };
    body = `There’s nothing under ${labels[state.filter] || 'this filter'} yet. Try another filter or show everything.`;
  }
  return h(
    'div',
    { class: 'empty-state is-compact' },
    h('span', { class: 'empty-compact-icon' }, icon('magnifying-glass')),
    h('h3', { text: title }),
    h('p', { text: body }),
    h(
      'button',
      { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { action: 'clear-filters' } },
      icon('arrow-counter-clockwise'),
      'Show all files'
    )
  );
}

function buildFileErrorState() {
  return h(
    'div',
    { class: 'state-error' },
    h('span', { class: 'state-icon' }, icon('warning-circle')),
    h('h3', { text: 'Couldn’t open the parcel' }),
    h('p', { text: state.filesError || 'The server didn’t answer. Please try again.' }),
    h(
      'button',
      { type: 'button', class: 'btn btn-ink', dataset: { action: 'retry-files' } },
      icon('arrow-clockwise'),
      'Try again'
    )
  );
}

function renderFiles({ animate = false, freshId = null } = {}) {
  renderStorage();
  if (!state.filesLoaded) {
    renderFilterCounts();
    if (state.filesLoading) {
      els.fileArea.setAttribute('aria-busy', 'true');
      els.fileArea.replaceChildren(buildSkeletons());
      els.fileCount.textContent = '…';
      els.shelfSummary.textContent = 'Loading files';
    } else {
      els.fileArea.removeAttribute('aria-busy');
      els.fileArea.replaceChildren(buildFileErrorState());
      els.fileCount.textContent = '0';
      els.shelfSummary.textContent = 'Not connected';
    }
    return;
  }

  els.fileArea.removeAttribute('aria-busy');
  renderFilterCounts();
  updateShelfToolbar();
  const visible = getVisibleFiles();
  const total = state.files.length;
  if (total === 0) {
    els.fileArea.replaceChildren(buildEmptyState());
    updateShelfMeta(0);
    return;
  }
  if (visible.length === 0) {
    els.fileArea.replaceChildren(buildNoMatches());
    updateShelfMeta(0);
    return;
  }

  const list = h(
    'div',
    { class: 'file-list' },
    visible.map((file, index) =>
      buildFileRow(file, index, { animate, fresh: freshId === file.id })
    )
  );
  els.fileArea.replaceChildren(list);
  updateShelfMeta(visible.length);
}

function handleFileAreaClick(event) {
  const trigger = event.target.closest('[data-action]');
  if (!trigger) return;
  const action = trigger.dataset.action;
  if (action === 'retry-files') {
    loadFiles();
    return;
  }
  if (action === 'clear-filters') {
    clearSearchAndFilters();
    return;
  }
  const row = trigger.closest('[data-file-id]');
  if (!row) return;
  const file = state.files.find((item) => item.id === row.dataset.fileId);
  if (!file) return;
  if (action === 'preview') openPreview(file);
  else if (action === 'delete') openDeleteDialog(file);
  else if (action === 'toggle-select') {
    if (state.selectedIds.has(file.id)) state.selectedIds.delete(file.id);
    else state.selectedIds.add(file.id);
    renderFiles();
  }
}

/* -------------------------------------------------------------------------- */
/* File events from WebSocket                                                 */
/* -------------------------------------------------------------------------- */

function addOrUpdateFile(file, { fresh = false } = {}) {
  const index = state.files.findIndex((item) => item.id === file.id);
  if (index >= 0) state.files[index] = file;
  else state.files.unshift(file);
  renderFiles({ freshId: fresh ? file.id : null });
}

function handleFileAdded(file, { restored = false } = {}) {
  if (!file || typeof file.id !== 'string') return;
  if (state.files.some((item) => item.id === file.id)) return;
  const fromSelf = file.uploader?.id === state.device.id;
  addOrUpdateFile(file, { fresh: !fromSelf });
  if (restored) {
    toast(`${truncate(file.name, 34)} restored`, { iconName: 'arrow-counter-clockwise' });
  } else if (!fromSelf) {
    const sender = file.uploader?.name || 'Another device';
    toast(`${sender} sent ${truncate(file.name, 34)}`, {
      iconName: deviceIcon(file.uploader?.kind),
      timeout: 4200,
    });
  }
}

function handleFileRemoved(id, { undoable = false } = {}) {
  if (typeof id !== 'string') return;
  const index = state.files.findIndex((item) => item.id === id);
  const known = index >= 0 ? state.files[index] : null;
  if (index >= 0) {
    state.files.splice(index, 1);
    state.selectedIds.delete(id);
    renderFiles();
  }
  if (known && !state.removingIds.has(id) && !undoable) {
    toast(`${truncate(known.name, 36)} was removed`, { iconName: 'trash' });
  }
  if (state.previewFileId === id) els.previewDialog.close();
  if (state.pendingDeleteId === id && els.confirmDialog.open && !state.deleteBusy) {
    els.confirmDialog.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Remove a file                                                              */
/* -------------------------------------------------------------------------- */

function resetConfirmUi() {
  els.confirmDeleteBtn.disabled = false;
  els.confirmDeleteLabel.textContent = 'Remove file';
  const arrowIcon = els.confirmDeleteBtn.querySelector('i');
  if (arrowIcon) arrowIcon.classList.remove('spin');
  els.confirmError.hidden = true;
  els.confirmError.textContent = '';
}

function openDeleteDialog(file) {
  state.pendingDeleteId = file.id;
  els.confirmFileName.textContent = file.name;
  resetConfirmUi();
  openDialog(els.confirmDialog);
}

async function handleConfirmDelete() {
  if (state.deleteBusy) return;
  const file = state.files.find((item) => item.id === state.pendingDeleteId);
  if (!file) {
    els.confirmDialog.close();
    return;
  }
  state.deleteBusy = true;
  state.removingIds.add(file.id);
  els.confirmDeleteBtn.disabled = true;
  els.confirmDeleteLabel.textContent = 'Removing…';
  els.confirmDeleteBtn.querySelector('i')?.classList.add('spin');
  els.confirmError.hidden = true;

  try {
    const response = await fetch(`/api/files/${encodeURIComponent(file.id)}?grace=1`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (response.status === 401) {
      handleUnauthorized();
      throw new Error('Authentication required. Please verify this device.');
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok && response.status !== 404) {
      throw new Error(payload?.error || 'Couldn’t remove that file. Check the connection and try again.');
    }
    const index = state.files.findIndex((item) => item.id === file.id);
    if (index >= 0) {
      state.files.splice(index, 1);
      state.selectedIds.delete(file.id);
      renderFiles();
    }
    if (els.confirmDialog.open) els.confirmDialog.close();
    const canUndo = Boolean(payload?.undoable);
    toast(`${truncate(file.name, 34)} removed`, {
      iconName: 'trash',
      timeout: canUndo ? Math.max(payload.expiresInMs || 5000, 5000) : 3600,
      actionLabel: canUndo ? 'Undo' : null,
      onAction: canUndo ? () => restoreFiles([file.id]) : null,
    });
  } catch (error) {
    els.confirmError.textContent = error.message || 'Couldn’t remove that file. Try again.';
    els.confirmError.hidden = false;
    els.confirmDeleteBtn.disabled = false;
    els.confirmDeleteLabel.textContent = 'Remove file';
    els.confirmDeleteBtn.querySelector('i')?.classList.remove('spin');
  } finally {
    state.deleteBusy = false;
    state.removingIds.delete(file.id);
  }
}

async function restoreFiles(ids) {
  let restored = 0;
  for (const id of ids) {
    try {
      const response = await fetch(`/api/files/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
        headers: authHeaders(),
      });
      if (response.ok) {
        const data = await response.json().catch(() => null);
        if (data?.file) {
          addOrUpdateFile(data.file, { fresh: true });
          restored += 1;
        }
      }
    } catch {
      // Ignore individual restore failure.
    }
  }
  if (restored === 0) {
    toast('Undo window expired.', { iconName: 'warning-circle', type: 'error' });
  }
}

async function handleBulkDelete() {
  const ids = [...state.selectedIds];
  if (ids.length === 0) return;
  ids.forEach((id) => state.removingIds.add(id));
  try {
    const response = await fetch('/api/files/bulk-delete', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ ids, grace: true }),
    });
    if (response.status === 401) {
      handleUnauthorized();
      return;
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || 'Could not remove selected files.');
    const removedIds = (payload?.removed || []).map((r) => r.id);
    state.files = state.files.filter((f) => !removedIds.includes(f.id));
    state.selectedIds.clear();
    state.selectMode = false;
    renderFiles();
    const canUndo = Boolean(payload?.undoable && removedIds.length > 0);
    toast(`Removed ${removedIds.length} ${removedIds.length === 1 ? 'file' : 'files'}`, {
      iconName: 'trash',
      timeout: canUndo ? Math.max(payload.expiresInMs || 5000, 5000) : 3600,
      actionLabel: canUndo ? 'Undo' : null,
      onAction: canUndo ? () => restoreFiles(removedIds) : null,
    });
  } catch (error) {
    toast(error.message || 'Could not remove selected files.', { iconName: 'warning-circle', type: 'error' });
  } finally {
    ids.forEach((id) => state.removingIds.delete(id));
  }
}

async function handleClearShelf() {
  if (state.files.length === 0) return;
  const ids = state.files.map((f) => f.id);
  ids.forEach((id) => state.removingIds.add(id));
  try {
    const response = await fetch('/api/files/clear', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ grace: true }),
    });
    if (response.status === 401) {
      handleUnauthorized();
      return;
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(payload?.error || 'Could not clear shelf.');
    const removedIds = (payload?.removed || []).map((r) => r.id);
    state.files = state.files.filter((f) => !removedIds.includes(f.id));
    state.selectedIds.clear();
    renderFiles();
    const canUndo = Boolean(payload?.undoable && removedIds.length > 0);
    toast(`Cleared ${removedIds.length} ${removedIds.length === 1 ? 'file' : 'files'}`, {
      iconName: 'broom',
      timeout: canUndo ? Math.max(payload.expiresInMs || 5000, 5000) : 3600,
      actionLabel: canUndo ? 'Undo' : null,
      onAction: canUndo ? () => restoreFiles(removedIds) : null,
    });
  } catch (error) {
    toast(error.message || 'Could not clear shelf.', { iconName: 'warning-circle', type: 'error' });
  } finally {
    ids.forEach((id) => state.removingIds.delete(id));
  }
}

/* -------------------------------------------------------------------------- */
/* Preview                                                                    */
/* -------------------------------------------------------------------------- */

function setPreviewFoot(file, truncated) {
  const label = `${kindLabel(file)} · ${formatBytes(Number(file.size) || 0)}${
    truncated ? ' · First 200 KB shown' : ''
  }`;
  const uploaderName = file.uploader?.name || 'Someone';
  els.previewFoot.replaceChildren(
    h('span', { text: label }),
    h('span', { text: `From ${uploaderName} · ${fullDate(file.uploadedAt)}` })
  );
}

function showPreviewError(message) {
  els.previewBody.replaceChildren(
    h(
      'div',
      { class: 'preview-error' },
      icon('warning-circle'),
      h('strong', { text: 'Preview unavailable' }),
      h('span', { text: message })
    )
  );
}

async function loadTextPreview(file, token) {
  els.previewBody.replaceChildren(
    h(
      'div',
      { class: 'preview-loading' },
      h('span', { class: 'sk sk-line' }),
      h('span', { class: 'sk sk-line' }),
      h('span', { class: 'sk sk-line short' })
    )
  );
  try {
    if ((Number(file.size) || 0) === 0) {
      if (token !== textPreviewToken || state.previewFileId !== file.id) return;
      els.previewBody.replaceChildren(
        h('div', { class: 'preview-text-wrap' }, h('pre', { class: 'preview-text', text: 'This file is empty.' }))
      );
      return;
    }
    const response = await fetch(rawUrl(file.id), {
      headers: authHeaders({ Range: 'bytes=0-204799' }),
      cache: 'no-store',
    });
    if (response.status === 401) {
      if (token !== textPreviewToken || state.previewFileId !== file.id) return;
      els.previewDialog.close();
      handleUnauthorized();
      return;
    }
    if (response.status !== 200 && response.status !== 206) throw new Error('text preview failed');
    const text = await response.text();
    if (token !== textPreviewToken || state.previewFileId !== file.id || !els.previewDialog.open) return;
    const truncated = (Number(file.size) || 0) > 200_000 || text.length > 200_000;
    const shown = text.slice(0, 200_000);
    els.previewBody.replaceChildren(
      h(
        'div',
        { class: 'preview-text-wrap' },
        h('pre', { class: 'preview-text', text: shown || 'This file is empty.' })
      )
    );
    if (truncated) setPreviewFoot(file, true);
  } catch {
    if (token !== textPreviewToken || state.previewFileId !== file.id) return;
    showPreviewError('We couldn’t load a preview of this text file. You can still download it.');
  }
}

function buildPreviewContent(file, token) {
  const url = rawUrl(file.id);
  if (file.preview === 'image') {
    const img = h('img', { src: url, alt: file.name, draggable: 'false' });
    img.addEventListener('error', () =>
      showPreviewError('This image couldn’t be loaded. You can still download it.')
    );
    els.previewBody.replaceChildren(img);
  } else if (file.preview === 'video') {
    const video = h('video', { src: url, controls: true, playsinline: true, preload: 'metadata' });
    video.addEventListener('error', () =>
      showPreviewError('This video couldn’t play in the browser. Try downloading it instead.')
    );
    els.previewBody.replaceChildren(video);
  } else if (file.preview === 'audio') {
    const audio = h('audio', { src: url, controls: true, preload: 'metadata' });
    audio.addEventListener('error', () =>
      showPreviewError('This audio file couldn’t play in the browser. Try downloading it instead.')
    );
    els.previewBody.replaceChildren(
      h(
        'div',
        { class: 'preview-audio' },
        h('span', { class: 'preview-audio-art' }, icon('music-notes')),
        audio,
        h('p', { text: 'Streaming from this laptop over Wi-Fi' })
      )
    );
  } else if (file.preview === 'pdf') {
    els.previewBody.replaceChildren(
      h('iframe', {
        class: 'preview-pdf',
        src: url,
        title: `Preview of ${file.name}`,
      })
    );
  } else if (file.preview === 'text') {
    loadTextPreview(file, token);
  }
}

function updatePreviewNav(file) {
  const list = getPreviewableFiles();
  const idx = list.findIndex((item) => item.id === file.id);
  const showNav = list.length > 1 && idx >= 0;
  if (els.previewCounter) {
    els.previewCounter.hidden = !showNav;
    if (showNav) els.previewCounter.textContent = `${idx + 1} / ${list.length}`;
  }
  if (els.previewPrev) els.previewPrev.hidden = !showNav;
  if (els.previewNext) els.previewNext.hidden = !showNav;
}

function navigatePreview(delta) {
  if (!state.previewFileId || !els.previewDialog?.open) return;
  const list = getPreviewableFiles();
  if (list.length <= 1) return;
  const idx = list.findIndex((item) => item.id === state.previewFileId);
  if (idx < 0) return;
  const next = list[(idx + delta + list.length) % list.length];
  if (next) openPreview(next);
}

function openPreview(file) {
  if (!file.preview) return;
  textPreviewToken += 1;
  const token = textPreviewToken;
  state.previewFileId = file.id;
  els.previewKind.textContent = `${kindLabel(file)} preview`;
  els.previewTitle.textContent = file.name;
  els.previewTitle.title = file.name;
  els.previewDownload.href = downloadUrl(file.id);
  els.previewDownload.setAttribute('download', file.name);
  updatePreviewNav(file);
  setPreviewFoot(file, false);
  els.previewBody.replaceChildren();
  buildPreviewContent(file, token);
  openDialog(els.previewDialog);
}

function cleanupPreview() {
  textPreviewToken += 1;
  state.previewFileId = null;
  els.previewBody.querySelectorAll('video, audio').forEach((media) => {
    try {
      media.pause();
      media.removeAttribute('src');
      media.load();
    } catch {
      // The element is being removed anyway.
    }
  });
  els.previewBody.replaceChildren();
  els.previewDownload.href = '#';
  els.previewFoot.replaceChildren();
}

/* -------------------------------------------------------------------------- */
/* Uploads                                                                    */
/* -------------------------------------------------------------------------- */

async function sendResumableUpload(task) {
  const controller = new AbortController();
  task.abortController = controller;
  try {
    let uploadId = task.uploadId || null;
    let offset = 0;
    let chunkSize = state.chunkSize || 4 * 1024 * 1024;

    if (uploadId) {
      const headRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}`, {
        method: 'HEAD',
        headers: authHeaders(),
        signal: controller.signal,
      });
      if (headRes.ok) {
        const remoteOffset = Number(headRes.headers.get('upload-offset'));
        if (Number.isFinite(remoteOffset) && remoteOffset >= 0 && remoteOffset <= task.size) {
          offset = remoteOffset;
        }
      } else {
        uploadId = null;
      }
    }

    if (!uploadId) {
      const initRes = await fetch('/api/uploads/init', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          name: task.file.name,
          size: task.size,
          type: task.file.type || 'application/octet-stream',
          deviceId: state.device.id,
          deviceName: state.device.name,
          deviceKind: state.device.kind,
          targetDeviceId: task.targetDeviceId || undefined,
        }),
        signal: controller.signal,
      });
      if (initRes.status === 401) {
        handleUnauthorized();
        throw new Error('Authentication required. Please verify this device.');
      }
      const initData = await initRes.json().catch(() => null);
      if (!initRes.ok || !initData?.uploadId) {
        throw new Error(initData?.error || `Upload failed (${initRes.status}).`);
      }
      uploadId = initData.uploadId;
      task.uploadId = uploadId;
      offset = Number(initData.offset) || 0;
      if (Number.isFinite(initData.chunkSize) && initData.chunkSize > 0) chunkSize = initData.chunkSize;
    }

    while (offset < task.size) {
      const end = Math.min(offset + chunkSize, task.size);
      const slice = task.file.slice(offset, end);
      const patchRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}`, {
        method: 'PATCH',
        headers: authHeaders({
          'Content-Type': 'application/octet-stream',
          'Upload-Offset': String(offset),
        }),
        body: slice,
        signal: controller.signal,
      });
      if (patchRes.status === 401) {
        handleUnauthorized();
        throw new Error('Authentication required. Please verify this device.');
      }
      const patchData = await patchRes.json().catch(() => null);
      if (patchRes.status === 409 && Number.isFinite(patchData?.offset)) {
        offset = patchData.offset;
        continue;
      }
      if (!patchRes.ok) {
        throw new Error(patchData?.error || `Upload failed (${patchRes.status}).`);
      }
      offset = Number.isFinite(patchData?.offset) ? patchData.offset : end;
      task.progress = task.size > 0 ? Math.min(0.99, offset / task.size) : 0.99;
      updateUploadRow(task);
    }

    const doneRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
      method: 'POST',
      headers: authHeaders(),
      signal: controller.signal,
    });
    const doneData = await doneRes.json().catch(() => null);
    if (!doneRes.ok || !doneData?.file) {
      throw new Error(doneData?.error || 'Could not finalize upload.');
    }
    task.progress = 1;
    task.uploadId = null;
    return doneData.file;
  } catch (error) {
    if (error?.name === 'AbortError') {
      const aborted = new Error('Upload cancelled');
      aborted.aborted = true;
      throw aborted;
    }
    throw error;
  } finally {
    task.abortController = null;
  }
}

function queueFiles(fileList) {
  const incoming = Array.from(fileList || []).filter(Boolean);
  if (incoming.length === 0) return;
  for (const file of incoming) {
    state.uploads.push({
      id: `u${(state.uploadSeq += 1)}`,
      file,
      name: file.name || 'Untitled file',
      size: Number(file.size) || 0,
      targetDeviceId: state.targetDeviceId || null,
      uploadId: null,
      abortController: null,
      status: 'queued',
      progress: 0,
      error: null,
      xhr: null,
    });
  }
  renderUploads();
  processUploads();
}

function updateTrayLabel() {
  const sending = state.uploads.filter(
    (task) => task.status === 'queued' || task.status === 'uploading'
  ).length;
  const failed = state.uploads.filter((task) => task.status === 'error').length;
  const parts = [];
  if (sending > 0) parts.push(`Sending ${sending} ${sending === 1 ? 'file' : 'files'}`);
  if (failed > 0) parts.push(`${failed} failed`);
  els.trayLabel.textContent = parts.join(' · ') || 'Transfers';
}

function updateUploadRow(task, row = uploadEls.get(task.id)) {
  if (!row) return;
  const pct = Math.round((task.progress || 0) * 100);
  row.className = `upload-item is-${task.status}`;

  const iconWrap = row.querySelector('.upload-icon');
  const iconName =
    task.status === 'error' ? 'warning-circle' : task.status === 'uploading' ? 'upload-simple' : 'clock';
  let iconEl = iconWrap.firstElementChild;
  if (!iconEl) {
    iconEl = icon(iconName);
    iconWrap.append(iconEl);
  } else {
    iconEl.className = `ph ph-${iconName}`;
  }

  const fill = row.querySelector('.upload-fill');
  if (task.status === 'error') fill.style.width = '100%';
  else if (task.status === 'queued') fill.style.width = '0%';
  else fill.style.width = `${Math.min(100, pct)}%`;

  const pctEl = row.querySelector('.upload-pct');
  if (task.status === 'queued') pctEl.textContent = 'Waiting';
  else if (task.status === 'error') pctEl.textContent = 'Failed';
  else pctEl.textContent = `${Math.min(100, pct)}%`;

  const subEl = row.querySelector('.upload-sub');
  if (task.status === 'queued') {
    subEl.textContent = `Queued · ${formatBytes(task.size)}`;
  } else if (task.status === 'error') {
    subEl.textContent = task.error || 'Upload failed.';
  } else {
    const sent = Math.round(task.size * Math.min(1, task.progress || 0));
    subEl.textContent = `${formatBytes(sent)} of ${formatBytes(task.size)} · over Wi-Fi`;
  }

  if (row.dataset.status !== task.status) {
    row.dataset.status = task.status;
    const actions = row.querySelector('.upload-actions');
    if (task.status === 'error') {
      actions.replaceChildren(
        h(
          'button',
          {
            type: 'button',
            class: 'text-btn',
            dataset: { uploadAction: 'retry' },
            'aria-label': `Retry uploading ${task.name}`,
          },
          'Retry'
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'icon-btn',
            dataset: { uploadAction: 'remove' },
            'aria-label': `Dismiss failed upload ${task.name}`,
            title: 'Dismiss',
          },
          icon('x')
        )
      );
    } else {
      const uploading = task.status === 'uploading';
      actions.replaceChildren(
        h(
          'button',
          {
            type: 'button',
            class: 'icon-btn',
            dataset: { uploadAction: uploading ? 'cancel' : 'remove' },
            'aria-label': uploading
              ? `Cancel upload of ${task.name}`
              : `Remove ${task.name} from the queue`,
            title: uploading ? 'Cancel upload' : 'Remove from queue',
          },
          icon('x')
        )
      );
    }
  }
}

function renderUploads() {
  if (state.uploads.length === 0) {
    els.uploadTray.hidden = true;
    els.uploadList.replaceChildren();
    uploadEls.clear();
    return;
  }
  els.uploadTray.hidden = false;
  updateTrayLabel();

  const currentIds = new Set(state.uploads.map((task) => task.id));
  for (const [id, row] of uploadEls) {
    if (!currentIds.has(id)) {
      row.remove();
      uploadEls.delete(id);
    }
  }

  for (const task of state.uploads) {
    let row = uploadEls.get(task.id);
    if (!row) {
      row = h(
        'div',
        { class: 'upload-item', dataset: { uploadId: task.id } },
        h('span', { class: 'upload-icon' }),
        h(
          'div',
          { class: 'upload-main' },
          h(
            'div',
            { class: 'upload-line' },
            h('span', { class: 'upload-name', text: task.name, title: task.name }),
            h('span', { class: 'upload-pct' })
          ),
          h('div', { class: 'upload-track' }, h('span', { class: 'upload-fill' })),
          h('div', { class: 'upload-sub' })
        ),
        h('div', { class: 'upload-actions' })
      );
      uploadEls.set(task.id, row);
    }
    if (row.parentElement !== els.uploadList) els.uploadList.append(row);
    updateUploadRow(task, row);
  }

  // Keep DOM order in sync with the queue without disturbing focused nodes.
  let cursor = els.uploadList.firstElementChild;
  for (const task of state.uploads) {
    const row = uploadEls.get(task.id);
    if (row !== cursor) els.uploadList.insertBefore(row, cursor);
    else cursor = cursor.nextElementSibling;
  }
}

function removeUploadTask(id) {
  const index = state.uploads.findIndex((task) => task.id === id);
  if (index >= 0) state.uploads.splice(index, 1);
}

function sendUpload(task) {
  const resumableThreshold = Math.max(8 * 1024 * 1024, state.chunkSize * 2);
  if (task.size >= resumableThreshold) {
    return sendResumableUpload(task);
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    task.xhr = xhr;
    const form = new FormData();
    form.append('file', task.file, task.file.name);
    form.append('deviceId', state.device.id);
    form.append('deviceName', state.device.name);
    form.append('deviceKind', state.device.kind);
    if (task.targetDeviceId) form.append('targetDeviceId', task.targetDeviceId);

    xhr.open('POST', '/api/files', true);
    if (state.accessToken) xhr.setRequestHeader('Authorization', `Bearer ${state.accessToken}`);
    xhr.responseType = 'json';

    xhr.upload.addEventListener('progress', (event) => {
      if (task.status !== 'uploading' || task.xhr !== xhr) return;
      if (event.lengthComputable && event.total > 0) {
        task.progress = Math.min(0.99, event.loaded / event.total);
      } else if (task.size > 0) {
        task.progress = Math.min(0.99, event.loaded / task.size);
      }
      updateUploadRow(task);
    });

    xhr.addEventListener('load', () => {
      task.xhr = null;
      const body = xhr.response && typeof xhr.response === 'object' ? xhr.response : null;
      if (xhr.status >= 200 && xhr.status < 300 && body?.file) {
        task.progress = 1;
        resolve(body.file);
        return;
      }
      let message = body?.error;
      if (xhr.status === 401) {
        handleUnauthorized();
        message = message || 'Authentication required. Please verify this device.';
      } else if (!message) {
        if (xhr.status === 413) message = 'That file is too large for Parcel.';
        else if (xhr.status === 0) message = 'Could not reach the laptop. Check Wi-Fi and try again.';
        else message = `Upload failed (${xhr.status}). Try again.`;
      }
      reject(new Error(message));
    });
    xhr.addEventListener('error', () => {
      task.xhr = null;
      reject(new Error('Could not reach the laptop. Check Wi-Fi and try again.'));
    });
    xhr.addEventListener('abort', () => {
      task.xhr = null;
      const error = new Error('Upload cancelled');
      error.aborted = true;
      reject(error);
    });
    xhr.addEventListener('timeout', () => {
      task.xhr = null;
      reject(new Error('The upload timed out. Try again.'));
    });

    xhr.send(form);
  });
}

async function processUploads() {
  if (uploadsRunning) return;
  uploadsRunning = true;
  try {
    while (true) {
      const task = state.uploads.find((item) => item.status === 'queued');
      if (!task) break;

      if (state.maxFileSize && task.size > state.maxFileSize) {
        task.status = 'error';
        task.error = `Larger than the ${formatBytes(state.maxFileSize)} limit for one file.`;
        renderUploads();
        continue;
      }

      task.status = 'uploading';
      task.progress = 0;
      task.error = null;
      renderUploads();

      try {
        const file = await sendUpload(task);
        removeUploadTask(task.id);
        renderUploads();
        addOrUpdateFile(file, { fresh: true });
        toast(`${truncate(file.name, 36)} is in the parcel`, { iconName: 'check' });
      } catch (error) {
        if (error?.aborted) {
          removeUploadTask(task.id);
          renderUploads();
        } else {
          task.status = 'error';
          task.error = error?.message || 'Upload failed. Try again.';
          task.xhr = null;
          renderUploads();
        }
      }
    }
  } finally {
    uploadsRunning = false;
  }
}

function handleUploadAreaClick(event) {
  const button = event.target.closest('[data-upload-action]');
  if (!button) return;
  const row = button.closest('[data-upload-id]');
  const task = row ? state.uploads.find((item) => item.id === row.dataset.uploadId) : null;
  if (!task) return;
  const action = button.dataset.uploadAction;

  if (action === 'cancel') {
    if (task.status === 'uploading') {
      if (task.xhr) task.xhr.abort();
      if (task.abortController) task.abortController.abort();
      if (task.uploadId) {
        fetch(`/api/uploads/${encodeURIComponent(task.uploadId)}`, {
          method: 'DELETE',
          headers: authHeaders(),
        }).catch(() => {});
        task.uploadId = null;
      }
    }
  } else if (action === 'remove') {
    if (task.uploadId) {
      fetch(`/api/uploads/${encodeURIComponent(task.uploadId)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      }).catch(() => {});
      task.uploadId = null;
    }
    removeUploadTask(task.id);
    renderUploads();
  } else if (action === 'retry') {
    if (task.status !== 'error') return;
    task.status = 'queued';
    task.progress = 0;
    task.error = null;
    renderUploads();
    processUploads();
  }
}

init();
