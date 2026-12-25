/* Small, dependency-free helpers for the Parcel browser app. */

export const DEVICE_KEY = 'parcel.device.v1';

const DOC_EXTS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'markdown', 'csv', 'rtf',
  'odt', 'ods', 'odp', 'json', 'xml', 'log',
]);
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz']);
const CODE_EXTS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'html', 'htm', 'css', 'scss', 'py', 'rb', 'go', 'rs',
  'java', 'c', 'h', 'cpp', 'cs', 'php', 'sh', 'ps1', 'sql', 'yml', 'yaml', 'toml', 'ini',
]);

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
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

export function timeAgo(iso) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const seconds = Math.max(0, (Date.now() - then) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function fullDate(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function truncate(text, max = 42) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const ext = value.includes('.') ? value.slice(value.lastIndexOf('.')) : '';
  const keepExt = ext.length <= 8 ? ext : '';
  const base = keepExt ? value.slice(0, value.length - keepExt.length) : value;
  const room = Math.max(4, max - keepExt.length - 1);
  return `${base.slice(0, room).trimEnd()}…${keepExt}`;
}

export function extensionOf(name) {
  const value = String(name ?? '');
  const dot = value.lastIndexOf('.');
  if (dot <= 0 || dot === value.length - 1) return '';
  return value.slice(dot + 1).toLowerCase();
}

export function kindLabel(file) {
  const ext = extensionOf(file?.name);
  if (ext && ext.length <= 5 && /^[a-z0-9]+$/.test(ext)) return ext.toUpperCase();
  const mime = String(file?.type || '').toLowerCase();
  if (mime && mime !== 'application/octet-stream') {
    const subtype = mime.split('/')[1] || '';
    const cleaned = subtype.replace(/^(x-|vnd\.)/, '').split(/[.+-]/)[0];
    if (cleaned) return cleaned.slice(0, 5).toUpperCase();
  }
  return 'FILE';
}

export function fileCategory(file) {
  const mime = String(file?.type || '').toLowerCase();
  const ext = extensionOf(file?.name);
  if (file?.preview === 'image' || mime.startsWith('image/')) return 'images';
  if (
    file?.preview === 'video' ||
    file?.preview === 'audio' ||
    mime.startsWith('video/') ||
    mime.startsWith('audio/')
  ) {
    return 'media';
  }
  if (
    file?.preview === 'pdf' ||
    file?.preview === 'text' ||
    mime === 'application/pdf' ||
    mime.startsWith('text/') ||
    DOC_EXTS.has(ext) ||
    /(word|excel|powerpoint|opendocument|rtf|msword)/.test(mime)
  ) {
    return 'docs';
  }
  return 'other';
}

export function fileIcon(file) {
  const mime = String(file?.type || '').toLowerCase();
  const ext = extensionOf(file?.name);
  if (file?.preview === 'pdf' || mime === 'application/pdf' || ext === 'pdf') return 'file-pdf';
  if (file?.preview === 'text') return 'file-text';
  if (file?.preview === 'video') return 'file-video';
  if (file?.preview === 'audio') return 'file-audio';
  if (file?.preview === 'image' || mime.startsWith('image/')) return 'file-image';
  if (ARCHIVE_EXTS.has(ext) || /zip|compressed|tar|rar|7z/.test(mime)) return 'file-zip';
  if (['doc', 'docx', 'odt', 'rtf'].includes(ext) || /word|opendocument\.text|rtf/.test(mime)) {
    return 'file-doc';
  }
  if (['xls', 'xlsx', 'ods'].includes(ext) || /spreadsheet|excel|ms-excel/.test(mime)) {
    return 'file-xls';
  }
  if (['ppt', 'pptx', 'odp'].includes(ext) || /presentation|powerpoint/.test(mime)) {
    return 'file-ppt';
  }
  if (CODE_EXTS.has(ext) || /javascript|typescript|x-python|xml|x-sh/.test(mime)) {
    return 'file-code';
  }
  return 'file';
}

export function deviceIcon(kind) {
  switch (kind) {
    case 'phone':
      return 'device-mobile';
    case 'tablet':
      return 'device-tablet';
    case 'desktop':
      return 'desktop';
    case 'laptop':
    default:
      return 'laptop';
  }
}

export function detectDeviceProfile() {
  const ua = navigator.userAgent || '';
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  const combined = `${ua} ${platform}`;
  const touchMac = /Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1;

  if (/iPad/i.test(ua) || touchMac) return { kind: 'tablet', name: 'iPad' };
  if (/iPhone|iPod/i.test(ua)) return { kind: 'phone', name: 'iPhone' };
  if (/Android/i.test(ua)) {
    const phone = /Mobile/i.test(ua);
    return { kind: phone ? 'phone' : 'tablet', name: phone ? 'Android phone' : 'Android tablet' };
  }
  if (/Tablet|PlayBook|Silk/i.test(ua)) return { kind: 'tablet', name: 'Tablet' };
  if (/Windows/i.test(combined)) return { kind: 'laptop', name: 'Windows laptop' };
  if (/Macintosh|Mac OS X|macOS/i.test(combined)) return { kind: 'laptop', name: 'MacBook' };
  if (/CrOS/i.test(combined)) return { kind: 'laptop', name: 'Chromebook' };
  if (/Linux/i.test(combined)) return { kind: 'laptop', name: 'Linux laptop' };
  const small = Math.min(window.innerWidth || 1024, window.innerHeight || 768) < 700;
  return small ? { kind: 'phone', name: 'Phone' } : { kind: 'desktop', name: 'Desktop' };
}

export function normalizeDeviceNameKey(name) {
  return String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .toLowerCase();
}

export function isDeviceNameUnique(name, existingDevices = [], excludeDeviceId = null) {
  const key = normalizeDeviceNameKey(name);
  if (!key) return false;
  for (const device of existingDevices) {
    if (!device || typeof device !== 'object') continue;
    if (excludeDeviceId && device.id === excludeDeviceId) continue;
    if (normalizeDeviceNameKey(device.name) === key) return false;
  }
  return true;
}

export function makeDeviceId() {
  try {
    if (globalThis.crypto?.randomUUID) {
      return globalThis.crypto.randomUUID().replace(/-/g, '');
    }
  } catch {
    // Fall through to getRandomValues.
  }
  const bytes = new Uint8Array(16);
  try {
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
    else throw new Error('no crypto');
  } catch {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function normalizeStoredDevice(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '');
  const name = String(raw.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const kind = ['phone', 'tablet', 'laptop', 'desktop'].includes(raw.kind) ? raw.kind : null;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id) || !name || !kind) return null;
  return { id, name, kind };
}

export function loadDevice() {
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    if (raw) {
      const parsed = normalizeStoredDevice(JSON.parse(raw));
      if (parsed) return parsed;
    }
  } catch {
    // localStorage can be blocked in private modes; a fresh identity still works.
  }
  const profile = detectDeviceProfile();
  return saveDeviceInfo({ id: makeDeviceId(), name: profile.name, kind: profile.kind });
}

export function loadStoredDevice() {
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    if (!raw) return null;
    return normalizeStoredDevice(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveDeviceInfo(updates, base = null) {
  const existing = base && typeof base === 'object' ? base : loadStoredDevice();
  const needsProfile =
    !(updates?.name ?? existing?.name) || !(updates?.kind ?? existing?.kind);
  const profile = needsProfile
    ? detectDeviceProfile()
    : { kind: 'desktop', name: 'Desktop' };
  const merged = {
    id: updates?.id ?? existing?.id ?? makeDeviceId(),
    name: updates?.name ?? existing?.name ?? profile.name,
    kind: updates?.kind ?? existing?.kind ?? profile.kind,
  };
  const normalized = normalizeStoredDevice(merged) || {
    id: makeDeviceId(),
    name: String(merged.name || profile.name).replace(/\s+/g, ' ').trim().slice(0, 40) || profile.name,
    kind: ['phone', 'tablet', 'laptop', 'desktop'].includes(merged.kind) ? merged.kind : profile.kind,
  };
  const record = { ...normalized, updatedAt: new Date().toISOString() };
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(record));
  } catch {
    // Keep the in-memory identity when storage is unavailable.
  }
  return normalized;
}

export function saveDevice(device) {
  return saveDeviceInfo(device);
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path below (also used on plain http:// LAN pages).
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText =
      'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;';
    document.body.appendChild(area);
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* DOM helpers                                                                */
/* -------------------------------------------------------------------------- */

export function icon(name, extraClass = '') {
  const el = document.createElement('i');
  el.className = `ph ph-${name}${extraClass ? ` ${extraClass}` : ''}`;
  el.setAttribute('aria-hidden', 'true');
  return el;
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'disabled' || key === 'hidden' || key === 'required') {
      el[key] = Boolean(value);
    } else {
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}
