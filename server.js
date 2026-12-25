import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import express from 'express';
import mime from 'mime-types';
import multer from 'multer';
import QRCode from 'qrcode';
import { WebSocketServer, WebSocket } from 'ws';

import { openDashboard } from './cli/dashboard.js';
import { openDeviceManager } from './cli/devices.js';
import {
  DEFAULT_TERMINAL_CONFIG,
  loadTerminalConfig,
  normalizePermissions,
  normalizeTerminalConfig,
  saveTerminalConfig,
} from './lib/config-store.js';
import { hashToken, loadPersistedDevices, savePersistedDevices } from './lib/devices-store.js';
import { streamZipToWritable } from './lib/zip.js';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024; // 5 GB
const DEFAULT_DISK_BUFFER_BYTES = 100 * 1024 * 1024; // 100 MB safety margin
const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB
const DELETE_GRACE_MS = 5000;
const JOIN_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_NOTE_LENGTH = 16000;
const DEVICE_KINDS = new Set(['phone', 'tablet', 'laptop', 'desktop']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
]);
const VIDEO_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
]);
const AUDIO_TYPES = new Set([
  'audio/mpeg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/wav',
  'audio/ogg',
  'audio/webm',
  'audio/aac',
  'audio/flac',
]);
const TEXT_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/x-ndjson',
]);

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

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

function cleanText(value, maxLength) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function cleanFilename(input) {
  let name = String(input ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  name = name.replace(/[. ]+$/g, '');
  if (!name || name === '.' || name === '..') name = 'untitled';
  if (name.length > 160) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    const base = ext ? name.slice(0, dot) : name;
    name = `${base.slice(0, 160 - ext.length)}${ext}`;
  }
  return name;
}

function normalizeMime(clientMime, filename) {
  const supplied = String(clientMime ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const valid = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(supplied);
  if (valid && supplied !== 'application/octet-stream') return supplied;
  return (mime.lookup(filename) || 'application/octet-stream').toLowerCase();
}

function previewCategoryFor(type) {
  if (IMAGE_TYPES.has(type)) return 'image';
  if (VIDEO_TYPES.has(type)) return 'video';
  if (AUDIO_TYPES.has(type)) return 'audio';
  if (type === 'application/pdf') return 'pdf';
  if (TEXT_TYPES.has(type)) return 'text';
  return null;
}

function rawContentTypeFor(type) {
  if (TEXT_TYPES.has(type)) return 'text/plain; charset=utf-8';
  return type;
}

function downloadContentTypeFor(type) {
  if (type.startsWith('text/') || type === 'application/json') return `${type}; charset=utf-8`;
  return type;
}

export function normalizeDeviceNameKey(name) {
  return cleanText(name, 40).toLowerCase();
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

function normalizeDevice(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const kind = DEVICE_KINDS.has(raw.kind) ? raw.kind : 'desktop';
  const id =
    typeof raw.id === 'string' && DEVICE_ID_RE.test(raw.id)
      ? raw.id
      : crypto.randomUUID();
  const fallback = kind === 'phone' ? 'Phone' : kind === 'tablet' ? 'Tablet' : 'Laptop';
  const name = cleanText(raw.name, 40) || fallback;
  return { id, name, kind };
}

function contentDisposition(filename, disposition = 'attachment') {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function parseMaxFileSize(value) {
  const mb = Number(value);
  if (Number.isFinite(mb) && mb > 0) return Math.floor(mb * 1024 * 1024);
  return DEFAULT_MAX_FILE_SIZE;
}

function parseTtlHours(value) {
  const hours = Number(value);
  if (Number.isFinite(hours) && hours > 0) return hours;
  return 0;
}

function normalizeRecipient(input) {
  if (!input || typeof input !== 'object') return null;
  const id = typeof input.id === 'string' && DEVICE_ID_RE.test(input.id) ? input.id : null;
  if (!id) return null;
  const kind = DEVICE_KINDS.has(input.kind) ? input.kind : 'desktop';
  const name = cleanText(input.name, 40) || 'Device';
  return { id, name, kind };
}

function extractNoteUrls(text) {
  const matches = String(text ?? '').match(/https?:\/\/[^\s<>'"]+/gi) || [];
  const seen = new Set();
  const urls = [];
  for (const raw of matches) {
    const trimmed = raw.replace(/[),.;!?]+$/, '');
    if (seen.has(trimmed)) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        seen.add(trimmed);
        urls.push(parsed.href);
        if (urls.length >= 10) break;
      }
    } catch {
      // Ignore malformed URLs.
    }
  }
  return urls;
}

/* -------------------------------------------------------------------------- */
/* Network helpers                                                            */
/* -------------------------------------------------------------------------- */

const VIRTUAL_IFACE_RE =
  /(vmware|virtualbox|vbox|hyper-v|vethernet|wsl|docker|loopback|tailscale|zerotier|wireguard|vpn|tap|tun|bluetooth|hamachi|radmin|utun|host-only|npcap)/i;
const PHYSICAL_IFACE_RE = /(wi-?fi|wlan|wireless|ethernet|eth\d|en\d|wlp|enp|local area connection)/i;

export function listLanAddresses(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [iface, addresses] of Object.entries(interfaces)) {
    for (const address of addresses || []) {
      const family = typeof address.family === 'string' ? address.family : String(address.family);
      if (family !== 'IPv4' && family !== '4') continue;
      if (address.internal) continue;
      const ip = address.address;
      let score = 0;
      if (/^192\.168\./.test(ip)) score += 40;
      else if (/^10\./.test(ip)) score += 30;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score += 30;
      else if (/^169\.254\./.test(ip)) score -= 100;
      else score += 5;
      if (VIRTUAL_IFACE_RE.test(iface)) score -= 60;
      if (PHYSICAL_IFACE_RE.test(iface)) score += 25;
      found.push({ iface, address: ip, score });
    }
  }
  return found.sort((a, b) => b.score - a.score);
}

export function pickPrimaryAddress(interfaces = os.networkInterfaces()) {
  const [best] = listLanAddresses(interfaces);
  return best ? best.address : null;
}

/* -------------------------------------------------------------------------- */
/* Server                                                                     */
/* -------------------------------------------------------------------------- */

export async function createParcelServer(options = {}) {
  const dataDir = path.resolve(
    options.dataDir ||
      (process.env.PARCEL_DATA_DIR
        ? process.env.PARCEL_DATA_DIR
        : path.join(ROOT_DIR, 'data'))
  );
  const filesDir = path.join(dataDir, 'files');
  const tmpDir = path.join(dataDir, 'tmp');
  const resumableDir = path.join(dataDir, 'resumable');
  const metaFile = path.join(dataDir, 'files.json');
  const notesFile = path.join(dataDir, 'notes.json');
  const devicesFile = path.join(dataDir, 'devices.json');
  const configDir = path.resolve(
    options.configDir ||
      (options.dataDir ? path.join(dataDir, 'device') : path.join(ROOT_DIR, 'device'))
  );
  const configFile = path.join(configDir, 'config.json');
  const publicDir = path.resolve(options.publicDir || path.join(ROOT_DIR, 'public'));
  const initialPort =
    options.port !== undefined ? Number(options.port) : Number(process.env.PORT) || 3000;
  const host = options.host || process.env.HOST || '0.0.0.0';
  let maxFileSize =
    options.maxFileSize !== undefined
      ? Number(options.maxFileSize)
      : parseMaxFileSize(process.env.MAX_FILE_SIZE_MB);
  const diskBufferBytes =
    options.diskBufferBytes !== undefined
      ? Number(options.diskBufferBytes)
      : DEFAULT_DISK_BUFFER_BYTES;
  let fileTtlHours = parseTtlHours(
    options.fileTtlHours !== undefined ? options.fileTtlHours : process.env.FILE_TTL_HOURS
  );
  let fileTtlMs = fileTtlHours > 0 ? Math.round(fileTtlHours * 60 * 60 * 1000) : 0;
  const deleteGraceMs =
    options.deleteGraceMs !== undefined ? Number(options.deleteGraceMs) : DELETE_GRACE_MS;
  const chunkSize =
    options.chunkSize !== undefined ? Number(options.chunkSize) : DEFAULT_CHUNK_SIZE;
  const publicUrl = String(
    options.publicUrl !== undefined ? options.publicUrl : process.env.PUBLIC_URL || ''
  ).replace(/\/+$/, '');
  const hostIpOverride =
    options.hostIp !== undefined ? options.hostIp : process.env.HOST_IP || '';
  const quiet = options.quiet === true;
  const log = typeof options.log === 'function' ? options.log : (message) => console.log(message);
  const onPendingAuth = typeof options.onPendingAuth === 'function' ? options.onPendingAuth : null;
  const onDeviceApproved = typeof options.onDeviceApproved === 'function' ? options.onDeviceApproved : null;
  const storageStatsProvider =
    typeof options.storageInfo === 'function' ? options.storageInfo : null;
  const serverStartedAt = Date.now();
  const adminLogs = Array.isArray(options.logs) ? options.logs : [];
  const adminActivity = Array.isArray(options.activity) ? options.activity : new Array(32).fill(0);
  let adminActivityBucket = 0;

  function classifyAdminLog(line) {
    const text = String(line || '').toLowerCase();
    if (/pin|verified|approved|rejected|revoked|device|qr link|offline|online|paused/.test(text)) return 'auth';
    if (/file|upload|download|delete|clear|expired|note|zip/.test(text)) return 'files';
    return 'system';
  }

  function recordEvent(message) {
    const clean = String(message ?? '').trim();
    if (!clean) return;
    adminActivityBucket += 1;
    // Avoid duplicating lines if main()'s `log` already pushes into the same shared array.
    if (!Array.isArray(options.logs)) {
      const now = new Date();
      const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
      adminLogs.push({ time, message: clean, level: classifyAdminLog(clean) });
      if (adminLogs.length > 300) adminLogs.shift();
    }
  }

  const adminActivityTimer = setInterval(() => {
    adminActivity.push(adminActivityBucket);
    if (adminActivity.length > 40) adminActivity.shift();
    adminActivityBucket = 0;
  }, 3000);
  adminActivityTimer.unref?.();

  function isLoopbackAddress(addr) {
    const raw = String(addr || '').trim().toLowerCase();
    return raw === '127.0.0.1' || raw === '::1' || raw === '::ffff:127.0.0.1';
  }

  function isLoopbackRequest(req) {
    // Never trust Host or X-Forwarded-For headers; validate the actual TCP socket address.
    if (req.headers?.['x-forwarded-for'] || req.headers?.forwarded) return false;
    const remote = options.isHostRequest
      ? options.isHostRequest(req)
      : isLoopbackAddress(req.socket?.remoteAddress);
    return Boolean(remote);
  }

  function requireHostOnly(req, res, next) {
    res.setHeader('Cache-Control', 'no-store');
    if (!isLoopbackRequest(req)) {
      if (req.originalUrl.startsWith('/api/')) {
        res.status(403).json({
          error: 'Access denied. The Admin Console can only be opened on the host device.',
          code: 'HOST_ONLY',
        });
        return;
      }
      res.status(403).sendFile(path.join(publicDir, 'admin-denied.html'));
      return;
    }
    next();
  }

  await fsp.mkdir(configDir, { recursive: true });
  let terminalConfig = await loadTerminalConfig(configFile, {
    fileTtlHours,
    maxFileSizeMb: Math.max(1, Math.round(maxFileSize / (1024 * 1024))),
  });
  if (options.fileTtlHours === undefined && process.env.FILE_TTL_HOURS === undefined) {
    fileTtlHours = parseTtlHours(terminalConfig.fileTtlHours);
    fileTtlMs = fileTtlHours > 0 ? Math.round(fileTtlHours * 60 * 60 * 1000) : 0;
  }
  if (options.maxFileSize === undefined && process.env.MAX_FILE_SIZE_MB === undefined) {
    maxFileSize = Math.max(1, terminalConfig.maxFileSizeMb) * 1024 * 1024;
  }

  function hasPermission(key) {
    return terminalConfig?.permissions?.[key] !== false;
  }

  function countOnlineAuthenticatedDevices(excludeId = null) {
    const ids = new Set();
    for (const conn of connections.values()) {
      if (conn.authenticated && (!excludeId || conn.id !== excludeId)) {
        ids.add(conn.id);
      }
    }
    return ids.size;
  }

  function isDeviceLimitReached(deviceId = null) {
    const limit = Number(terminalConfig.maxDevices) || 0;
    if (limit <= 0) return false;
    return countOnlineAuthenticatedDevices(deviceId) >= limit;
  }

  async function updateConfig(patch = {}) {
    const merged = {
      ...terminalConfig,
      ...patch,
      permissions: patch.permissions
        ? normalizePermissions({ ...terminalConfig.permissions, ...patch.permissions })
        : terminalConfig.permissions,
    };
    terminalConfig = await saveTerminalConfig(configFile, merged);
    fileTtlHours = parseTtlHours(terminalConfig.fileTtlHours);
    fileTtlMs = fileTtlHours > 0 ? Math.round(fileTtlHours * 60 * 60 * 1000) : 0;
    if (options.maxFileSize === undefined) {
      maxFileSize = Math.max(1, terminalConfig.maxFileSizeMb) * 1024 * 1024;
    }
    return { ...terminalConfig, permissions: { ...terminalConfig.permissions } };
  }

  async function resetConfig() {
    terminalConfig = await saveTerminalConfig(configFile, DEFAULT_TERMINAL_CONFIG);
    fileTtlHours = parseTtlHours(terminalConfig.fileTtlHours);
    fileTtlMs = fileTtlHours > 0 ? Math.round(fileTtlHours * 60 * 60 * 1000) : 0;
    return { ...terminalConfig, permissions: { ...terminalConfig.permissions } };
  }

  function getConfig() {
    return normalizeTerminalConfig(terminalConfig);
  }

  await fsp.mkdir(filesDir, { recursive: true });
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.mkdir(tmpDir, { recursive: true });
  await fsp.rm(resumableDir, { recursive: true, force: true });
  await fsp.mkdir(resumableDir, { recursive: true });

  /** @type {Map<string, any>} */
  const files = new Map();
  /** @type {Map<string, { meta: any, timer: NodeJS.Timeout, expiresAt: number }>} */
  const trashedFiles = new Map();
  /** @type {Map<string, any>} */
  const notes = new Map();
  /** @type {Map<string, any>} */
  const resumableUploads = new Map();
  /** @type {Map<string, { createdAt: number, expiresAt: number }>} */
  const joinTokens = new Map();

  // Restore metadata from the previous run and drop entries whose bytes vanished.
  try {
    const raw = JSON.parse(await fsp.readFile(metaFile, 'utf8'));
    if (Array.isArray(raw)) {
      const nowMs = Date.now();
      for (const item of raw) {
        if (!item || !UUID_RE.test(String(item.id))) continue;
        if (item.expiresAt && Date.parse(item.expiresAt) <= nowMs) {
          await fsp.rm(path.join(filesDir, item.id), { force: true }).catch(() => {});
          continue;
        }
        try {
          await fsp.access(path.join(filesDir, item.id));
        } catch {
          continue;
        }
        const type = normalizeMime(item.type, item.name);
        files.set(item.id, {
          id: item.id,
          name: cleanFilename(item.name),
          size: Number(item.size) || 0,
          type,
          preview: previewCategoryFor(type),
          uploadedAt: item.uploadedAt || new Date().toISOString(),
          expiresAt: item.expiresAt || null,
          uploader: normalizeDevice(item.uploader),
          recipient: normalizeRecipient(item.recipient),
        });
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn(`[parcel] Could not read saved file list: ${error.message}`);
    }
  }

  // Restore shared notes/links from previous run.
  try {
    const rawNotes = JSON.parse(await fsp.readFile(notesFile, 'utf8'));
    if (Array.isArray(rawNotes)) {
      const nowMs = Date.now();
      for (const item of rawNotes) {
        if (!item || !UUID_RE.test(String(item.id))) continue;
        if (item.expiresAt && Date.parse(item.expiresAt) <= nowMs) continue;
        const text = String(item.text ?? '').slice(0, MAX_NOTE_LENGTH).trim();
        if (!text) continue;
        notes.set(item.id, {
          id: item.id,
          text,
          urls: extractNoteUrls(text),
          createdAt: item.createdAt || new Date().toISOString(),
          expiresAt: item.expiresAt || null,
          sender: normalizeDevice(item.sender),
          recipient: normalizeRecipient(item.recipient),
        });
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn(`[parcel] Could not read saved notes list: ${error.message}`);
    }
  }

  let saveChain = Promise.resolve();
  function saveMeta() {
    const snapshot = JSON.stringify([...files.values()], null, 2);
    saveChain = saveChain
      .then(async () => {
        const temp = `${metaFile}.${process.pid}.tmp`;
        await fsp.writeFile(temp, snapshot, 'utf8');
        await fsp.rename(temp, metaFile);
      })
      .catch((error) => {
        console.error(`[parcel] Could not save file list: ${error.message}`);
      });
    return saveChain;
  }

  let saveNotesChain = Promise.resolve();
  function saveNotes() {
    const snapshot = JSON.stringify([...notes.values()], null, 2);
    saveNotesChain = saveNotesChain
      .then(async () => {
        const temp = `${notesFile}.${process.pid}.tmp`;
        await fsp.writeFile(temp, snapshot, 'utf8');
        await fsp.rename(temp, notesFile);
      })
      .catch((error) => {
        console.error(`[parcel] Could not save notes list: ${error.message}`);
      });
    return saveNotesChain;
  }

  let saveDevicesChain = Promise.resolve();
  function saveDevices() {
    const records = [];
    for (const [id, entry] of deviceRegistry.entries()) {
      const tokenHash = deviceTokenHashMap.get(id);
      if (!tokenHash) continue;
      records.push({
        id,
        name: entry.name,
        kind: entry.kind,
        tokenHash,
        joinedAt: entry.joinedAt,
        lastSeenAt: entry.lastSeenAt,
      });
    }
    saveDevicesChain = saveDevicesChain
      .then(() => savePersistedDevices(devicesFile, records))
      .catch((error) => {
        console.error(`[parcel] Could not save devices list: ${error.message}`);
      });
    return saveDevicesChain;
  }

  function uniqueName(desired) {
    const taken = new Set([...files.values()].map((file) => file.name.toLowerCase()));
    if (!taken.has(desired.toLowerCase())) return desired;
    const dot = desired.lastIndexOf('.');
    const hasExt = dot > 0;
    const base = hasExt ? desired.slice(0, dot) : desired;
    const ext = hasExt ? desired.slice(dot) : '';
    for (let n = 2; n < 10000; n += 1) {
      const candidate = `${base} (${n})${ext}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${base} (${Date.now()})${ext}`;
  }

  function canDeviceSee(item, deviceId) {
    if (!item?.recipient) return true;
    if (!deviceId) return false;
    const ownerId = item.uploader?.id || item.sender?.id || null;
    return ownerId === deviceId || item.recipient.id === deviceId;
  }

  function resolveRecipient(targetDeviceId) {
    if (!hasPermission('allowPrivateDrops')) return null;
    if (typeof targetDeviceId !== 'string' || !DEVICE_ID_RE.test(targetDeviceId)) return null;
    const entry = deviceRegistry.get(targetDeviceId);
    if (entry) return { id: entry.id, name: entry.name, kind: entry.kind };
    for (const conn of connections.values()) {
      if (conn.id === targetDeviceId) {
        return { id: conn.id, name: conn.name, kind: conn.kind };
      }
    }
    return null;
  }

  function computeExpiresAt() {
    if (fileTtlMs <= 0) return null;
    return new Date(Date.now() + fileTtlMs).toISOString();
  }

  function sortedFiles(viewerDeviceId = null) {
    return [...files.values()]
      .filter((file) => (viewerDeviceId === null ? true : canDeviceSee(file, viewerDeviceId)))
      .sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
  }

  function sortedNotes(viewerDeviceId = null) {
    return [...notes.values()]
      .filter((note) => (viewerDeviceId === null ? true : canDeviceSee(note, viewerDeviceId)))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  function totalSharedBytes(viewerDeviceId = null) {
    let total = 0;
    for (const file of files.values()) {
      if (viewerDeviceId !== null && !canDeviceSee(file, viewerDeviceId)) continue;
      total += Number(file.size) || 0;
    }
    return total;
  }

  function fileView(meta) {
    return {
      id: meta.id,
      name: meta.name,
      size: meta.size,
      type: meta.type,
      preview: meta.preview,
      uploadedAt: meta.uploadedAt,
      expiresAt: meta.expiresAt || null,
      uploader: meta.uploader,
      recipient: meta.recipient || null,
    };
  }

  function noteView(item) {
    return {
      id: item.id,
      text: item.text,
      urls: item.urls || extractNoteUrls(item.text),
      createdAt: item.createdAt,
      expiresAt: item.expiresAt || null,
      sender: item.sender,
      recipient: item.recipient || null,
    };
  }

  /* ------------------------------- HTTP app ------------------------------- */

  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "style-src 'self' 'unsafe-inline'",
        "script-src 'self'",
        "font-src 'self'",
        "connect-src 'self' ws: wss:",
        "frame-src 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; ')
    );
    next();
  });

  const storage = multer.diskStorage({
    destination(_req, _file, callback) {
      callback(null, tmpDir);
    },
    filename(_req, _file, callback) {
      callback(null, `${Date.now()}-${crypto.randomUUID()}.part`);
    },
  });

  const upload = multer({
    storage,
    // Browsers send UTF-8 filenames in multipart headers; Busboy defaults to latin1.
    defParamCharset: 'utf8',
    limits: {
      fileSize: maxFileSize,
      files: 1,
      fields: 10,
      fieldSize: 8 * 1024,
    },
  });
  const uploadOne = upload.single('file');

  let qrCache = { url: null, dataUrl: null };

  function resolveJoinUrl(port) {
    if (publicUrl) return publicUrl;
    const ip = hostIpOverride || pickPrimaryAddress();
    return ip ? `http://${ip}:${port}` : null;
  }

  async function qrFor(url) {
    if (!url) return null;
    if (qrCache.url === url) return qrCache.dataUrl;
    const dataUrl = await QRCode.toDataURL(url, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 520,
      color: { dark: '#1e1c19', light: '#f7f3ea' },
    });
    qrCache = { url, dataUrl };
    return dataUrl;
  }

  async function storageInfo() {
    if (storageStatsProvider) {
      return await storageStatsProvider();
    }
    try {
      const stats = await fsp.statfs(dataDir);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);
      if (!Number.isFinite(freeBytes) || !Number.isFinite(totalBytes)) return null;
      return { freeBytes, totalBytes };
    } catch {
      return null;
    }
  }

  async function checkDiskSpace(expectedBytes = 0) {
    const info = await storageInfo();
    if (!info || !Number.isFinite(info.freeBytes)) return { ok: true, freeBytes: null };
    const needed = Math.max(0, Number(expectedBytes) || 0) + Math.max(0, diskBufferBytes);
    if (info.freeBytes < needed) {
      return { ok: false, freeBytes: info.freeBytes, requiredBytes: needed };
    }
    return { ok: true, freeBytes: info.freeBytes };
  }

  function createJoinToken() {
    const now = Date.now();
    for (const [key, meta] of joinTokens.entries()) {
      if (meta.expiresAt <= now) joinTokens.delete(key);
    }
    const token = crypto.randomBytes(18).toString('base64url');
    const expiresAt = now + JOIN_TOKEN_TTL_MS;
    joinTokens.set(token, { createdAt: now, expiresAt });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  function consumeJoinToken(token) {
    if (typeof token !== 'string' || !token) return false;
    const entry = joinTokens.get(token);
    if (!entry) return false;
    joinTokens.delete(token);
    return entry.expiresAt > Date.now();
  }

  function createJoinUrl() {
    const base = resolveJoinUrl(currentPort());
    if (!base) return null;
    const { token, expiresAt } = createJoinToken();
    const sep = base.includes('?') ? '&' : '?';
    return { url: `${base}${sep}join=${encodeURIComponent(token)}`, token, expiresAt };
  }

  function currentPort() {
    const address = server.address();
    return address && typeof address === 'object' ? address.port : initialPort;
  }

  /* --------------------------- Auth & sessions ---------------------------- */

  const AUTH_COOKIE_NAME = 'parcel_token';
  /** @type {Map<string, string>} - tokenHash -> deviceId */
  const tokenHashToDevice = new Map();
  /** @type {Map<string, string>} - deviceId -> tokenHash */
  const deviceTokenHashMap = new Map();
  /** @type {Set<string>} - temporarily paused (offline) device IDs */
  const pausedDevices = new Set();
  let serverOnline = true;
  const MAX_AUTH_ATTEMPTS = 5;

  function parseCookies(header) {
    const cookies = {};
    if (typeof header !== 'string' || !header) return cookies;
    for (const part of header.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const key = part.slice(0, idx).trim();
      const rawValue = part.slice(idx + 1).trim();
      if (!key) continue;
      try {
        cookies[key] = decodeURIComponent(rawValue);
      } catch {
        cookies[key] = rawValue;
      }
    }
    return cookies;
  }

  function extractAuthToken(req) {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string') {
      const match = authHeader.match(/^Bearer\s+(.+)$/i);
      if (match && match[1].trim()) return match[1].trim();
    }
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[AUTH_COOKIE_NAME];
    return typeof cookieToken === 'string' && cookieToken ? cookieToken : null;
  }

  function lookupDeviceByToken(token) {
    if (typeof token !== 'string' || !token) return null;
    return tokenHashToDevice.get(hashToken(token)) || null;
  }

  function isValidToken(token, expectedDeviceId = null) {
    const ownerId = lookupDeviceByToken(token);
    if (!ownerId) return false;
    if (expectedDeviceId && ownerId !== expectedDeviceId) return false;
    return true;
  }

  function issueTokenForDevice(deviceId) {
    const previousHash = deviceTokenHashMap.get(deviceId);
    if (previousHash) tokenHashToDevice.delete(previousHash);
    const token = generateToken();
    const tokenHash = hashToken(token);
    tokenHashToDevice.set(tokenHash, deviceId);
    deviceTokenHashMap.set(deviceId, tokenHash);
    return token;
  }

  function setAuthCookie(res, token) {
    const encoded = encodeURIComponent(token);
    res.setHeader(
      'Set-Cookie',
      `${AUTH_COOKIE_NAME}=${encoded}; HttpOnly; SameSite=Lax; Path=/`
    );
  }

  function clearAuthCookie(res) {
    res.setHeader(
      'Set-Cookie',
      `${AUTH_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
    );
  }

  function requireAuth(req, res, next) {
    if (!serverOnline) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).json({
        error: 'Parcel is temporarily offline (paused by host).',
        code: 'SERVER_OFFLINE',
      });
      return;
    }
    const token = extractAuthToken(req);
    const deviceId = lookupDeviceByToken(token);
    if (!deviceId) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(401).json({
        error: 'Authentication required. Verify this device first.',
        code: 'AUTH_REQUIRED',
      });
      return;
    }
    if (pausedDevices.has(deviceId)) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(403).json({
        error: 'This device is temporarily paused (offline) by the host.',
        code: 'DEVICE_OFFLINE',
      });
      return;
    }
    req.authToken = token;
    req.deviceId = deviceId;
    next();
  }

  /* ----------------------------- Soft trash ------------------------------- */

  function finalizeTrashedFile(id) {
    const entry = trashedFiles.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    trashedFiles.delete(id);
    fsp.rm(path.join(filesDir, id), { force: true }).catch(() => {});
  }

  function removeFileRecord(meta, { grace = false, reason = 'deleted' } = {}) {
    files.delete(meta.id);
    if (grace && deleteGraceMs > 0) {
      const existing = trashedFiles.get(meta.id);
      if (existing) clearTimeout(existing.timer);
      const timer = setTimeout(() => finalizeTrashedFile(meta.id), deleteGraceMs);
      timer.unref?.();
      trashedFiles.set(meta.id, {
        meta,
        timer,
        expiresAt: Date.now() + deleteGraceMs,
      });
      broadcastVisible(meta, 'file:removed', {
        id: meta.id,
        name: meta.name,
        reason,
        undoable: true,
        expiresInMs: deleteGraceMs,
      });
      return { undoable: true, expiresInMs: deleteGraceMs };
    }
    fsp.rm(path.join(filesDir, meta.id), { force: true }).catch(() => {});
    broadcastVisible(meta, 'file:removed', { id: meta.id, name: meta.name, reason });
    return { undoable: false };
  }

  function restoreTrashedFile(id) {
    const entry = trashedFiles.get(id);
    if (!entry) return null;
    clearTimeout(entry.timer);
    trashedFiles.delete(id);
    files.set(id, entry.meta);
    return entry.meta;
  }

  /* --------------------------------- API ---------------------------------- */

  app.use('/api/auth', express.json({ limit: '4kb' }));

  app.post('/api/auth/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const token =
      (typeof req.body?.token === 'string' && req.body.token.trim()) ||
      extractAuthToken(req);
    const deviceId =
      typeof req.body?.deviceId === 'string' && DEVICE_ID_RE.test(req.body.deviceId)
        ? req.body.deviceId
        : null;
    if (!isValidToken(token, deviceId)) {
      clearAuthCookie(res);
      res.status(401).json({ error: 'Invalid or expired authentication token.', code: 'AUTH_INVALID' });
      return;
    }
    setAuthCookie(res, token);
    res.json({ ok: true, authenticated: true });
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    clearAuthCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/info', async (_req, res, next) => {
    try {
      const port = currentPort();
      const joinUrl = resolveJoinUrl(port);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        name: 'Parcel',
        hostName: terminalConfig.hostName,
        port,
        online: serverOnline,
        joinUrl,
        localUrl: `http://localhost:${port}`,
        qrDataUrl: await qrFor(joinUrl),
        maxFileSize,
        maxDevices: terminalConfig.maxDevices,
        permissions: { ...terminalConfig.permissions },
        chunkSize,
        fileTtlHours,
        deleteGraceMs,
        storage: await storageInfo(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/join-link', requireAuth, async (_req, res, next) => {
    try {
      const created = createJoinUrl();
      if (!created) {
        res.status(503).json({ error: 'No LAN address available for a join link.' });
        return;
      }
      const qrDataUrl = await QRCode.toDataURL(created.url, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 520,
        color: { dark: '#1e1c19', light: '#f7f3ea' },
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        url: created.url,
        qrDataUrl,
        expiresAt: created.expiresAt,
      });
    } catch (error) {
      next(error);
    }
  });

  /* -------------------------------- Notes --------------------------------- */

  app.get('/api/notes', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      notes: sortedNotes(req.deviceId).map(noteView),
    });
  });

  app.post('/api/notes', requireAuth, express.json({ limit: '32kb' }), async (req, res) => {
    if (!hasPermission('allowNotes')) {
      res.status(403).json({ error: 'Notes sharing is disabled by the host.', code: 'PERMISSION_DENIED' });
      return;
    }
    const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
    const text = rawText.replace(/\r\n/g, '\n').trim();
    if (!text) {
      res.status(400).json({ error: 'Enter some text or a link first.', code: 'EMPTY_NOTE' });
      return;
    }
    if (text.length > MAX_NOTE_LENGTH) {
      res.status(413).json({ error: `Notes are limited to ${MAX_NOTE_LENGTH} characters.`, code: 'NOTE_TOO_LARGE' });
      return;
    }
    const registered = deviceRegistry.get(req.deviceId);
    const sender = normalizeDevice({
      id: req.deviceId,
      name: registered?.name || req.body?.deviceName,
      kind: registered?.kind || req.body?.deviceKind,
    });
    const recipient = resolveRecipient(req.body?.targetDeviceId);
    const note = {
      id: crypto.randomUUID(),
      text,
      urls: extractNoteUrls(text),
      createdAt: new Date().toISOString(),
      expiresAt: computeExpiresAt(),
      sender,
      recipient,
    };
    notes.set(note.id, note);
    await saveNotes();
    const view = noteView(note);
    broadcastVisible(note, 'note:added', { note: view });
    res.status(201).json({ note: view });
  });

  app.delete('/api/notes/:id', requireAuth, async (req, res) => {
    const note = notes.get(req.params.id);
    if (!note || !canDeviceSee(note, req.deviceId)) {
      res.status(404).json({ error: 'That note is no longer here.' });
      return;
    }
    notes.delete(note.id);
    await saveNotes();
    broadcastVisible(note, 'note:removed', { id: note.id });
    res.json({ ok: true, id: note.id });
  });

  app.delete('/api/notes', requireAuth, async (req, res) => {
    const visible = [...notes.values()].filter((note) => canDeviceSee(note, req.deviceId));
    for (const note of visible) {
      notes.delete(note.id);
      broadcastVisible(note, 'note:removed', { id: note.id });
    }
    if (visible.length > 0) await saveNotes();
    res.json({ ok: true, removed: visible.length });
  });

  /* --------------------------- Resumable uploads -------------------------- */

  app.post('/api/uploads/init', requireAuth, express.json({ limit: '8kb' }), async (req, res) => {
    if (!hasPermission('allowUploads')) {
      res.status(403).json({ error: 'Uploads are disabled by the host.', code: 'PERMISSION_DENIED' });
      return;
    }
    const name = cleanFilename(req.body?.name);
    const size = Number(req.body?.size);
    if (!Number.isFinite(size) || size < 0) {
      res.status(400).json({ error: 'Invalid file size.', code: 'INVALID_SIZE' });
      return;
    }
    if (size > maxFileSize) {
      res.status(413).json({
        error: `That file is larger than the ${formatBytes(maxFileSize)} limit.`,
        code: 'FILE_TOO_LARGE',
      });
      return;
    }
    const space = await checkDiskSpace(size);
    if (!space.ok) {
      res.status(507).json({
        error: `Not enough free disk space (${formatBytes(space.freeBytes)} available).`,
        code: 'INSUFFICIENT_STORAGE',
      });
      return;
    }
    const uploadId = crypto.randomUUID();
    const partPath = path.join(resumableDir, `${uploadId}.part`);
    await fsp.writeFile(partPath, Buffer.alloc(0));

    const registered = deviceRegistry.get(req.deviceId);
    const uploader = normalizeDevice({
      id: req.deviceId,
      name: registered?.name || req.body?.deviceName,
      kind: req.body?.deviceKind || registered?.kind,
    });
    const session = {
      id: uploadId,
      ownerDeviceId: req.deviceId,
      name,
      size,
      type: normalizeMime(req.body?.type, name),
      offset: 0,
      partPath,
      uploader,
      recipient: resolveRecipient(req.body?.targetDeviceId),
      createdAt: Date.now(),
      writing: false,
    };
    resumableUploads.set(uploadId, session);
    res.status(201).json({ uploadId, offset: 0, chunkSize });
  });

  app.head('/api/uploads/:uploadId', requireAuth, (req, res) => {
    const session = resumableUploads.get(req.params.uploadId);
    if (!session || session.ownerDeviceId !== req.deviceId) {
      res.status(404).end();
      return;
    }
    res.setHeader('Upload-Offset', String(session.offset));
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).end();
  });

  app.patch(
    '/api/uploads/:uploadId',
    requireAuth,
    express.raw({ type: () => true, limit: Math.max(chunkSize * 2, 16 * 1024 * 1024) }),
    async (req, res) => {
      const session = resumableUploads.get(req.params.uploadId);
      if (!session || session.ownerDeviceId !== req.deviceId) {
        res.status(404).json({ error: 'Upload session not found.', code: 'UPLOAD_NOT_FOUND' });
        return;
      }
      if (session.writing) {
        res.status(409).json({ error: 'Another chunk is currently being written.', code: 'UPLOAD_BUSY' });
        return;
      }
      const headerOffset = Number(req.headers['upload-offset']);
      if (!Number.isFinite(headerOffset) || headerOffset !== session.offset) {
        res.setHeader('Upload-Offset', String(session.offset));
        res.status(409).json({
          error: 'Upload offset mismatch.',
          code: 'OFFSET_MISMATCH',
          offset: session.offset,
        });
        return;
      }
      const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (session.offset + chunk.length > session.size || session.offset + chunk.length > maxFileSize) {
        res.status(413).json({
          error: 'Chunk exceeds expected file size.',
          code: 'FILE_TOO_LARGE',
        });
        return;
      }
      const space = await checkDiskSpace(chunk.length);
      if (!space.ok) {
        res.status(507).json({
          error: `Not enough free disk space (${formatBytes(space.freeBytes)} available).`,
          code: 'INSUFFICIENT_STORAGE',
        });
        return;
      }
      session.writing = true;
      try {
        if (chunk.length > 0) {
          await fsp.appendFile(session.partPath, chunk);
          session.offset += chunk.length;
        }
        res.setHeader('Upload-Offset', String(session.offset));
        res.json({ offset: session.offset });
      } catch (error) {
        console.error(`[parcel] Could not append upload chunk: ${error.message}`);
        res.status(500).json({ error: 'Could not write upload chunk.', code: 'CHUNK_FAILED' });
      } finally {
        session.writing = false;
      }
    }
  );

  app.post('/api/uploads/:uploadId/complete', requireAuth, async (req, res) => {
    const session = resumableUploads.get(req.params.uploadId);
    if (!session || session.ownerDeviceId !== req.deviceId) {
      res.status(404).json({ error: 'Upload session not found.', code: 'UPLOAD_NOT_FOUND' });
      return;
    }
    if (session.offset !== session.size) {
      res.status(409).json({
        error: 'Upload is incomplete.',
        code: 'UPLOAD_INCOMPLETE',
        offset: session.offset,
        size: session.size,
      });
      return;
    }
    const id = crypto.randomUUID();
    const finalPath = path.join(filesDir, id);
    const meta = {
      id,
      name: uniqueName(session.name),
      size: session.size,
      type: session.type,
      preview: previewCategoryFor(session.type),
      uploadedAt: new Date().toISOString(),
      expiresAt: computeExpiresAt(),
      uploader: session.uploader,
      recipient: session.recipient,
    };
    try {
      await fsp.rename(session.partPath, finalPath);
      resumableUploads.delete(session.id);
      files.set(id, meta);
      await saveMeta();
      const view = fileView(meta);
      broadcastVisible(meta, 'file:added', { file: view });
      res.status(201).json({ file: view });
    } catch (error) {
      console.error(`[parcel] Could not finalize upload: ${error.message}`);
      res.status(500).json({ error: 'Could not finalize upload.', code: 'SAVE_FAILED' });
    }
  });

  app.delete('/api/uploads/:uploadId', requireAuth, async (req, res) => {
    const session = resumableUploads.get(req.params.uploadId);
    if (!session || session.ownerDeviceId !== req.deviceId) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    resumableUploads.delete(session.id);
    await fsp.rm(session.partPath, { force: true }).catch(() => {});
    res.json({ ok: true });
  });

  /* -------------------------------- Files --------------------------------- */

  app.get('/api/files', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      files: sortedFiles(req.deviceId).map(fileView),
      totalBytes: totalSharedBytes(req.deviceId),
    });
  });

  // Must be registered BEFORE /api/files/:id/*
  app.get('/api/files/archive', requireAuth, async (req, res) => {
    if (!hasPermission('allowZipDownload') || !hasPermission('allowDownloads')) {
      res.status(403).json({ error: 'ZIP downloads are disabled by the host.', code: 'PERMISSION_DENIED' });
      return;
    }
    const rawIds = typeof req.query.ids === 'string' ? req.query.ids.trim() : '';
    const requestedIds = rawIds
      ? new Set(rawIds.split(',').map((s) => s.trim()).filter(Boolean))
      : null;
    const selected = sortedFiles(req.deviceId).filter(
      (meta) => !requestedIds || requestedIds.has(meta.id)
    );
    if (selected.length === 0) {
      res.status(404).json({ error: 'No matching files to download.' });
      return;
    }
    const entries = [];
    for (const meta of selected) {
      const filePath = path.join(filesDir, meta.id);
      try {
        await fsp.access(filePath);
        entries.push({
          name: meta.name,
          path: filePath,
          date: new Date(meta.uploadedAt || Date.now()),
        });
      } catch {
        // Skip vanished files gracefully.
      }
    }
    if (entries.length === 0) {
      res.status(404).json({ error: 'No available files to archive.' });
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const zipName = `parcel-${stamp}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition(zipName, 'attachment'));
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      await streamZipToWritable(entries, res);
      if (!res.writableEnded) res.end();
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Could not create archive.' });
      } else {
        res.destroy(error);
      }
    }
  });

  app.post('/api/files/bulk-delete', requireAuth, express.json({ limit: '32kb' }), async (req, res) => {
    if (!hasPermission('allowDeletes')) {
      res.status(403).json({ error: 'Deleting files is disabled by the host.', code: 'PERMISSION_DENIED' });
      return;
    }
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const grace = Boolean(req.body?.grace);
    const removed = [];
    for (const id of ids) {
      const meta = files.get(String(id));
      if (!meta || !canDeviceSee(meta, req.deviceId)) continue;
      const result = removeFileRecord(meta, { grace });
      removed.push({ id: meta.id, name: meta.name, undoable: result.undoable });
    }
    if (removed.length > 0) await saveMeta();
    res.json({ ok: true, removed, undoable: grace && removed.length > 0, expiresInMs: grace ? deleteGraceMs : 0 });
  });

  app.post('/api/files/clear', requireAuth, express.json({ limit: '4kb' }), async (req, res) => {
    if (!hasPermission('allowDeletes')) {
      res.status(403).json({ error: 'Clearing files is disabled by the host.', code: 'PERMISSION_DENIED' });
      return;
    }
    const grace = Boolean(req.body?.grace);
    const visible = sortedFiles(req.deviceId);
    const removed = [];
    for (const meta of visible) {
      const result = removeFileRecord(meta, { grace });
      removed.push({ id: meta.id, name: meta.name, undoable: result.undoable });
    }
    if (removed.length > 0) await saveMeta();
    res.json({ ok: true, removed, undoable: grace && removed.length > 0, expiresInMs: grace ? deleteGraceMs : 0 });
  });

  app.post('/api/files/:id/restore', requireAuth, async (req, res) => {
    const entry = trashedFiles.get(req.params.id);
    if (!entry || !canDeviceSee(entry.meta, req.deviceId)) {
      res.status(404).json({ error: 'That file can no longer be restored.' });
      return;
    }
    const meta = restoreTrashedFile(req.params.id);
    await saveMeta();
    const view = fileView(meta);
    broadcastVisible(meta, 'file:added', { file: view, restored: true });
    res.json({ ok: true, file: view });
  });

  app.post('/api/files', requireAuth, async (req, res) => {
    if (!hasPermission('allowUploads')) {
      res.status(403).json({ error: 'Uploads are disabled by the host.', code: 'PERMISSION_DENIED' });
      return;
    }
    const declaredLength = Number(req.headers['content-length']) || 0;
    const precheck = await checkDiskSpace(declaredLength);
    if (!precheck.ok) {
      res.status(507).json({
        error: `Not enough free disk space (${formatBytes(precheck.freeBytes)} available).`,
        code: 'INSUFFICIENT_STORAGE',
      });
      return;
    }
    uploadOne(req, res, async (uploadError) => {
      if (uploadError) {
        if (req.file?.path) {
          await fsp.rm(req.file.path, { force: true }).catch(() => {});
        }
        if (uploadError instanceof multer.MulterError) {
          if (uploadError.code === 'LIMIT_FILE_SIZE') {
            res.status(413).json({
              error: `That file is larger than the ${formatBytes(maxFileSize)} limit.`,
              code: 'FILE_TOO_LARGE',
            });
            return;
          }
          if (
            uploadError.code === 'LIMIT_UNEXPECTED_FILE' ||
            uploadError.code === 'LIMIT_FILE_COUNT'
          ) {
            res.status(400).json({ error: 'Send one file per upload.', code: 'ONE_FILE' });
            return;
          }
          res.status(400).json({ error: 'That upload could not be read.', code: uploadError.code });
          return;
        }
        // Cancelled uploads ("Request aborted") are normal; don't cry about them.
        if (!quiet && !/abort|cancel/i.test(uploadError.message || '')) {
          console.warn(`[parcel] Upload failed: ${uploadError.message}`);
        }
        if (!res.headersSent) {
          res.status(400).json({ error: 'Upload failed. Please try again.', code: 'UPLOAD_FAILED' });
        }
        return;
      }

      const tempPath = req.file?.path;
      try {
        if (!req.file || !tempPath) {
          res.status(400).json({ error: 'No file was included.', code: 'NO_FILE' });
          return;
        }

        const rawDeviceId =
          typeof req.body?.deviceId === 'string' && DEVICE_ID_RE.test(req.body.deviceId)
            ? req.body.deviceId
            : null;
        const registered =
          req.deviceId && (!rawDeviceId || rawDeviceId === req.deviceId)
            ? deviceRegistry.get(req.deviceId)
            : null;
        const device = normalizeDevice({
          id: rawDeviceId || req.deviceId,
          name: registered?.name || req.body?.deviceName,
          kind: req.body?.deviceKind || registered?.kind,
        });
        const id = crypto.randomUUID();
        const finalPath = path.join(filesDir, id);
        const type = normalizeMime(req.file.mimetype, req.file.originalname);
        const name = uniqueName(cleanFilename(req.file.originalname));
        const recipient = resolveRecipient(req.body?.targetDeviceId);
        const meta = {
          id,
          name,
          size: req.file.size,
          type,
          preview: previewCategoryFor(type),
          uploadedAt: new Date().toISOString(),
          expiresAt: computeExpiresAt(),
          uploader: device,
          recipient,
        };

        await fsp.rename(tempPath, finalPath);
        files.set(id, meta);
        await saveMeta();

        const view = fileView(meta);
        broadcastVisible(meta, 'file:added', { file: view });
        res.status(201).json({ file: view });
      } catch (error) {
        if (tempPath) await fsp.rm(tempPath, { force: true }).catch(() => {});
        console.error(`[parcel] Could not store upload: ${error.message}`);
        if (!res.headersSent) {
          res.status(500).json({ error: 'The server could not save that file.', code: 'SAVE_FAILED' });
        }
      }
    });
  });

  app.get('/api/files/:id/download', requireAuth, (req, res, next) => {
    if (!hasPermission('allowDownloads')) {
      res.status(403).json({ error: 'Downloads are disabled by the host.', code: 'PERMISSION_DENIED' });
      return;
    }
    const meta = files.get(req.params.id);
    if (!meta || !canDeviceSee(meta, req.deviceId)) {
      res.status(404).json({ error: 'That file is no longer here.' });
      return;
    }
    const absolutePath = path.join(filesDir, meta.id);
    res.sendFile(
      absolutePath,
      {
        acceptRanges: true,
        cacheControl: false,
        headers: {
          'Content-Type': downloadContentTypeFor(meta.type || 'application/octet-stream'),
          'Content-Disposition': contentDisposition(meta.name, 'attachment'),
          'Cache-Control': 'private, no-store',
        },
      },
      (error) => {
        if (!error) return;
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (error.code === 'ENOENT' || error.status === 404) {
          files.delete(meta.id);
          saveMeta();
          broadcast('file:removed', { id: meta.id, name: meta.name, reason: 'missing' });
          res.status(404).json({ error: 'That file is no longer on disk.' });
          return;
        }
        next(error);
      }
    );
  });

  app.get('/api/files/:id/raw', requireAuth, (req, res, next) => {
    if (!hasPermission('allowDownloads')) {
      res.status(403).json({ error: 'Previews and downloads are disabled by the host.', code: 'PERMISSION_DENIED' });
      return;
    }
    const meta = files.get(req.params.id);
    if (!meta || !canDeviceSee(meta, req.deviceId)) {
      res.status(404).json({ error: 'That file is no longer here.' });
      return;
    }
    if (!meta.preview) {
      res.status(415).json({ error: 'This file type cannot be previewed.' });
      return;
    }
    res.setHeader('Vary', 'Cookie, Authorization');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'"
    );
    res.sendFile(
      path.join(filesDir, meta.id),
      {
        acceptRanges: true,
        cacheControl: false,
        headers: {
          'Content-Type': rawContentTypeFor(meta.type),
          'Content-Disposition': contentDisposition(meta.name, 'inline'),
          'Cache-Control': 'private, max-age=600',
        },
      },
      (error) => {
        if (!error) return;
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (error.code === 'ENOENT' || error.status === 404) {
          res.status(404).json({ error: 'That file is no longer on disk.' });
          return;
        }
        next(error);
      }
    );
  });

  app.delete('/api/files/:id', requireAuth, async (req, res, next) => {
    if (!hasPermission('allowDeletes')) {
      res.status(403).json({ error: 'Deleting files is disabled by the host.', code: 'PERMISSION_DENIED' });
      return;
    }
    const meta = files.get(req.params.id);
    if (!meta || !canDeviceSee(meta, req.deviceId)) {
      res.status(404).json({ error: 'That file is no longer here.' });
      return;
    }
    const grace = req.query.grace === '1' || req.query.grace === 'true';
    try {
      const result = removeFileRecord(meta, { grace });
      await saveMeta();
      if (grace) {
        res.json({
          ok: true,
          id: meta.id,
          undoable: result.undoable,
          expiresInMs: result.expiresInMs || 0,
        });
      } else {
        res.json({ ok: true, id: meta.id });
      }
    } catch (error) {
      next(error);
    }
  });

  /* --------------------- Host-Only Admin Console APIs --------------------- */

  app.get(['/admin', '/admin/', '/admin.html'], requireHostOnly, (_req, res) => {
    res.sendFile(path.join(publicDir, 'admin.html'));
  });

  app.use('/api/admin', requireHostOnly, express.json({ limit: '64kb' }));

  app.get('/api/admin/overview', async (_req, res, next) => {
    try {
      const port = currentPort();
      const devs = listDevices();
      const pend = listPendingDevices();
      const allFiles = sortedFiles(null).map(fileView);
      const allNotes = sortedNotes(null).map(noteView);
      res.json({
        online: serverOnline,
        uptimeMs: Date.now() - serverStartedAt,
        port,
        localUrl: `http://localhost:${port}`,
        adminUrl: `http://localhost:${port}/admin`,
        joinUrl: resolveJoinUrl(port),
        config: getConfig(),
        configPath: configFile,
        storage: await storageInfo(),
        stats: {
          devicesTotal: devs.length,
          devicesOnline: devs.filter((d) => d.online && !d.paused).length,
          devicesPaused: devs.filter((d) => d.paused).length,
          devicesPending: pend.length,
          filesTotal: allFiles.length,
          filesBytes: totalSharedBytes(null),
          notesTotal: allNotes.length,
          logsTotal: adminLogs.length,
        },
        activity: adminActivity.slice(-32),
        recentLogs: adminLogs.slice(-8).reverse(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/admin/server/status', (req, res) => {
    const nextOnline = Boolean(req.body?.online);
    const result = setServerOnline(nextOnline);
    recordEvent(nextOnline ? 'Server switched ONLINE from web admin' : 'Server switched OFFLINE from web admin');
    res.json(result);
  });

  app.post('/api/admin/join-link', async (_req, res, next) => {
    try {
      const created = createJoinUrl();
      if (!created) {
        res.status(503).json({ error: 'No Wi-Fi LAN address available for a join link.' });
        return;
      }
      const qrDataUrl = await QRCode.toDataURL(created.url, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 520,
        color: { dark: '#1e1c19', light: '#f7f3ea' },
      });
      recordEvent('Generated new one-time QR join link from web admin');
      res.json({ url: created.url, qrDataUrl, expiresAt: created.expiresAt });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/admin/sweep', async (_req, res) => {
    const beforeFiles = files.size;
    const beforeNotes = notes.size;
    await sweepExpired();
    const removedFiles = Math.max(0, beforeFiles - files.size);
    const removedNotes = Math.max(0, beforeNotes - notes.size);
    recordEvent(`Swept expired items (${removedFiles} files, ${removedNotes} notes)`);
    res.json({ ok: true, removedFiles, removedNotes });
  });

  app.get('/api/admin/devices', (_req, res) => {
    res.json({ devices: listDevices(), pending: listPendingDevices(), maxDevices: terminalConfig.maxDevices });
  });

  app.post('/api/admin/devices/approve-all', (_req, res) => {
    const pending = listPendingDevices();
    const approved = [];
    const failed = [];
    for (const p of pending) {
      const r = approvePendingDevice(p.id);
      if (r.ok) approved.push(r.device);
      else failed.push({ id: p.id, name: p.name, reason: r.reason });
    }
    res.json({ ok: true, approved, failed });
  });

  app.post('/api/admin/devices/reject-all', (_req, res) => {
    const pending = listPendingDevices();
    const rejected = [];
    for (const p of pending) {
      const r = rejectPendingDevice(p.id);
      if (r.ok) rejected.push({ id: r.id, name: r.name });
    }
    res.json({ ok: true, rejected });
  });

  app.post('/api/admin/devices/:id/approve', (req, res) => {
    const result = approvePendingDevice(req.params.id);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/admin/devices/:id/reject', (req, res) => {
    const result = rejectPendingDevice(req.params.id);
    res.status(result.ok ? 200 : 404).json(result);
  });

  app.post('/api/admin/devices/:id/pause', (req, res) => {
    const paused = req.body?.paused !== false;
    const result = setDeviceOffline(req.params.id, paused);
    res.status(result.ok ? 200 : 404).json(result);
  });

  app.patch('/api/admin/devices/:id', (req, res) => {
    const deviceId = req.params.id;
    const nextName = cleanText(req.body?.name, 40);
    if (!nextName) {
      res.status(400).json({ error: 'Device name cannot be empty.' });
      return;
    }
    if (!deviceRegistry.has(deviceId) && ![...connections.values()].some((c) => c.id === deviceId)) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }
    if (!checkDeviceNameUnique(nextName, deviceId)) {
      res.status(409).json({ error: 'That device name is already in use.' });
      return;
    }
    const existing = deviceRegistry.get(deviceId);
    const kind = existing?.kind || [...connections.values()].find((c) => c.id === deviceId)?.kind || 'desktop';
    updateDeviceName(deviceId, nextName);
    rememberDevice({ id: deviceId, name: nextName, kind }, existing?.joinedAt);
    saveDevices();
    for (const [ws, conn] of connections.entries()) {
      if (conn.id === deviceId && ws.readyState === WebSocket.OPEN) {
        send(ws, 'rename:success', { device: { id: deviceId, name: nextName, kind } });
      }
    }
    broadcastPresence();
    recordEvent(`Renamed device to ${nextName} from web admin`);
    res.json({ ok: true, id: deviceId, name: nextName });
  });

  app.delete('/api/admin/devices/:id', (req, res) => {
    const result = revokeDevice(req.params.id);
    if (result.ok) recordEvent(`Revoked access for ${result.name} from web admin`);
    res.status(result.ok ? 200 : 404).json(result);
  });

  app.get('/api/admin/files', (_req, res) => {
    res.json({ files: sortedFiles(null).map(fileView), totalBytes: totalSharedBytes(null) });
  });

  app.get('/api/admin/files/archive', async (req, res) => {
    const rawIds = typeof req.query.ids === 'string' ? req.query.ids.trim() : '';
    const requestedIds = rawIds ? new Set(rawIds.split(',').map((s) => s.trim()).filter(Boolean)) : null;
    const selected = sortedFiles(null).filter((m) => !requestedIds || requestedIds.has(m.id));
    if (selected.length === 0) {
      res.status(404).json({ error: 'No matching files to download.' });
      return;
    }
    const entries = [];
    for (const meta of selected) {
      const fp = path.join(filesDir, meta.id);
      try {
        await fsp.access(fp);
        entries.push({ name: meta.name, path: fp, date: new Date(meta.uploadedAt || Date.now()) });
      } catch {
        // Skip vanished files.
      }
    }
    if (entries.length === 0) {
      res.status(404).json({ error: 'No available files to archive.' });
      return;
    }
    const zipName = `parcel-admin-${new Date().toISOString().slice(0, 10)}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition(zipName, 'attachment'));
    try {
      await streamZipToWritable(entries, res);
      if (!res.writableEnded) res.end();
    } catch (error) {
      if (!res.headersSent) res.status(500).json({ error: 'Could not create archive.' });
      else res.destroy(error);
    }
  });

  app.get('/api/admin/files/:id/download', (req, res) => {
    const meta = files.get(req.params.id);
    if (!meta) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    res.sendFile(path.join(filesDir, meta.id), {
      acceptRanges: true,
      cacheControl: false,
      headers: {
        'Content-Type': downloadContentTypeFor(meta.type || 'application/octet-stream'),
        'Content-Disposition': contentDisposition(meta.name, 'attachment'),
      },
    });
  });

  app.delete('/api/admin/files/:id', async (req, res) => {
    const ok = await deleteFileById(req.params.id);
    if (ok) recordEvent(`Deleted file ${req.params.id.slice(0, 8)} from web admin`);
    res.status(ok ? 200 : 404).json({ ok });
  });

  app.post('/api/admin/files/bulk-delete', async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    let removed = 0;
    for (const id of ids) {
      if (await deleteFileById(String(id))) removed += 1;
    }
    res.json({ ok: true, removed });
  });

  app.post('/api/admin/files/clear', async (_req, res) => {
    const removed = await clearAllFiles();
    recordEvent(`Cleared ${removed} file(s) from web admin`);
    res.json({ ok: true, removed });
  });

  app.get('/api/admin/notes', (_req, res) => {
    res.json({ notes: sortedNotes(null).map(noteView) });
  });

  app.post('/api/admin/notes', async (req, res) => {
    const note = await addNoteFromHost(req.body?.text, req.body?.targetDeviceId || null);
    if (!note) {
      res.status(400).json({ error: 'Enter a message or link first.' });
      return;
    }
    res.status(201).json({ note });
  });

  app.delete('/api/admin/notes/:id', async (req, res) => {
    const ok = await deleteNoteById(req.params.id);
    res.status(ok ? 200 : 404).json({ ok });
  });

  app.delete('/api/admin/notes', async (_req, res) => {
    const all = [...notes.values()];
    for (const n of all) {
      notes.delete(n.id);
      broadcastVisible(n, 'note:removed', { id: n.id });
    }
    if (all.length > 0) await saveNotes();
    res.json({ ok: true, removed: all.length });
  });

  app.get('/api/admin/logs', (req, res) => {
    const level = typeof req.query.level === 'string' ? req.query.level.toLowerCase() : 'all';
    const items = adminLogs
      .map((entry) => ({ ...entry, level: entry.level || classifyAdminLog(entry.message) }))
      .filter((entry) => level === 'all' || entry.level === level);
    res.json({ logs: items });
  });

  app.delete('/api/admin/logs', (_req, res) => {
    adminLogs.length = 0;
    res.json({ ok: true });
  });

  app.get('/api/admin/config', (_req, res) => {
    res.json({ config: getConfig(), configPath: configFile });
  });

  app.put('/api/admin/config', async (req, res) => {
    const updated = await updateConfig(req.body || {});
    recordEvent('Updated terminal settings from web admin');
    res.json({ ok: true, config: updated, configPath: configFile });
  });

  app.post('/api/admin/config/reset', async (_req, res) => {
    const updated = await resetConfig();
    recordEvent('Reset terminal settings to defaults from web admin');
    res.json({ ok: true, config: updated, configPath: configFile });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  app.use(
    express.static(publicDir, {
      etag: true,
      lastModified: true,
      maxAge: 0,
      setHeaders(res, filePath) {
        if (filePath.endsWith('.html') || filePath.endsWith('.webmanifest')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );

  app.use((req, res) => {
    if (req.method === 'GET' && req.accepts('html')) {
      res.status(404).sendFile(path.join(publicDir, 'index.html'));
      return;
    }
    res.status(404).json({ error: 'Not found.' });
  });

  app.use((error, _req, res, _next) => {
    console.error(`[parcel] ${error?.stack || error}`);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.status(error?.status || 500).json({ error: 'Something went wrong on the server.' });
  });

  /* ------------------------------- WebSocket ------------------------------ */

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
  // `ws` re-emits HTTP server errors (such as EADDRINUSE while starting up) on
  // the WebSocketServer. listen() already handles those to try the next port,
  // so swallow the duplicate here instead of letting it crash the process.
  wss.on('error', () => {});
  /** @type {Map<string, { id: string, name: string, kind: string, joinedAt: string, lastSeenAt: string }>} */
  const deviceRegistry = new Map();
  /** @type {Map<WebSocket, { id: string, name: string, kind: string, joinedAt: string, pin: string, authenticated: boolean, authAttempts: number, token: string | null }>} */
  const connections = new Map();

  // Restore verified devices (hashed tokens only) so restarts keep trusted devices signed in.
  const persistedDevices = await loadPersistedDevices(devicesFile);
  for (const entry of persistedDevices) {
    deviceRegistry.set(entry.id, {
      id: entry.id,
      name: cleanText(entry.name, 40) || 'Device',
      kind: DEVICE_KINDS.has(entry.kind) ? entry.kind : 'desktop',
      joinedAt: entry.joinedAt || new Date().toISOString(),
      lastSeenAt: entry.lastSeenAt || entry.joinedAt || new Date().toISOString(),
    });
    tokenHashToDevice.set(entry.tokenHash, entry.id);
    deviceTokenHashMap.set(entry.id, entry.tokenHash);
  }

  function rememberDevice(device, joinedAt) {
    const now = new Date().toISOString();
    const existing = deviceRegistry.get(device.id);
    deviceRegistry.set(device.id, {
      id: device.id,
      name: device.name,
      kind: device.kind,
      joinedAt: existing?.joinedAt || joinedAt || now,
      lastSeenAt: now,
    });
  }

  function listDevices() {
    /** @type {Map<string, { id: string, name: string, kind: string, online: boolean, authenticated: boolean, socketCount: number, hasToken: boolean, joinedAt: string, lastSeenAt: string }>} */
    const byId = new Map();

    for (const [id, entry] of deviceRegistry.entries()) {
      const hasToken = deviceTokenHashMap.has(id);
      byId.set(id, {
        id,
        name: entry.name,
        kind: entry.kind,
        online: false,
        paused: pausedDevices.has(id),
        authenticated: false,
        pin: null,
        socketCount: 0,
        hasToken,
        joinedAt: entry.joinedAt,
        lastSeenAt: entry.lastSeenAt,
      });
    }

    for (const conn of connections.values()) {
      const current = byId.get(conn.id) || {
        id: conn.id,
        name: conn.name,
        kind: conn.kind,
        online: false,
        paused: pausedDevices.has(conn.id),
        authenticated: false,
        pin: null,
        socketCount: 0,
        hasToken: deviceTokenHashMap.has(conn.id),
        joinedAt: conn.joinedAt,
        lastSeenAt: conn.joinedAt,
      };
      current.name = conn.name;
      current.kind = conn.kind;
      current.online = true;
      current.paused = pausedDevices.has(conn.id);
      current.authenticated = current.authenticated || Boolean(conn.authenticated);
      current.hasToken = current.hasToken || deviceTokenHashMap.has(conn.id);
      current.pin = current.authenticated || current.hasToken ? null : (conn.pin || current.pin);
      current.socketCount += 1;
      byId.set(conn.id, current);
    }

    // Only keep devices that are currently online or still hold an active access token.
    return [...byId.values()]
      .filter((entry) => entry.online || entry.hasToken)
      .sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1;
        if (a.paused !== b.paused) return a.paused ? 1 : -1;
        if (a.authenticated !== b.authenticated) return a.authenticated ? -1 : 1;
        return String(a.joinedAt).localeCompare(String(b.joinedAt));
      });
  }

  function setServerOnline(nextOnline) {
    const target = Boolean(nextOnline);
    if (serverOnline === target) {
      return { ok: true, online: serverOnline, changed: false, disconnected: 0 };
    }
    serverOnline = target;
    let disconnected = 0;
    if (!serverOnline) {
      for (const [ws] of [...connections.entries()]) {
        connections.delete(ws);
        disconnected += 1;
        try {
          if (ws.readyState === WebSocket.OPEN) {
            send(ws, 'server:offline', {
              reason: 'Host switched Parcel offline temporarily.',
            });
            ws.close(4004, 'Server paused');
          } else {
            ws.terminate();
          }
        } catch {
          // Ignore sockets already closed.
        }
      }
      if (!quiet) log('  Server switched OFFLINE (paused — terminal stays open)');
    } else {
      if (!quiet) log('  Server switched ONLINE (accepting connections)');
    }
    return { ok: true, online: serverOnline, changed: true, disconnected };
  }

  function setDeviceOffline(deviceId, offline = true) {
    if (typeof deviceId !== 'string' || !deviceId) {
      return { ok: false, reason: 'Invalid device ID.' };
    }
    const known = deviceRegistry.get(deviceId);
    const hasLive = [...connections.values()].some((c) => c.id === deviceId);
    if (!known && !hasLive && !deviceTokenHashMap.has(deviceId)) {
      return { ok: false, reason: 'Device not found.' };
    }
    let name = known?.name || deviceId;
    if (offline) {
      pausedDevices.add(deviceId);
      let closedSockets = 0;
      for (const [ws, conn] of [...connections.entries()]) {
        if (conn.id !== deviceId) continue;
        name = conn.name || name;
        connections.delete(ws);
        closedSockets += 1;
        try {
          if (ws.readyState === WebSocket.OPEN) {
            send(ws, 'device:paused', {
              reason: 'Host temporarily set this device offline.',
            });
            ws.close(4005, 'Device paused');
          } else {
            ws.terminate();
          }
        } catch {
          // Ignore already closed.
        }
      }
      broadcastPresence();
      if (!quiet) log(`  Device set OFFLINE — ${name}`);
      return { ok: true, id: deviceId, name, paused: true, closedSockets };
    }
    pausedDevices.delete(deviceId);
    if (!quiet) log(`  Device set ONLINE — ${name}`);
    return { ok: true, id: deviceId, name, paused: false, closedSockets: 0 };
  }

  function listPendingDevices() {
    const authedIds = new Set();
    for (const conn of connections.values()) {
      if (conn.authenticated || deviceTokenHashMap.has(conn.id)) authedIds.add(conn.id);
    }
    const byId = new Map();
    for (const conn of connections.values()) {
      if (conn.authenticated || authedIds.has(conn.id) || pausedDevices.has(conn.id)) continue;
      const existing = byId.get(conn.id);
      if (!existing || String(conn.joinedAt).localeCompare(String(existing.joinedAt)) >= 0) {
        byId.set(conn.id, {
          id: conn.id,
          name: conn.name,
          kind: conn.kind,
          pin: conn.pin,
          joinedAt: conn.joinedAt,
        });
      }
    }
    return [...byId.values()].sort((a, b) => String(b.joinedAt).localeCompare(String(a.joinedAt)));
  }

  function approvePendingDevice(deviceId = null) {
    let targetWs = null;
    let targetConn = null;
    for (const [ws, conn] of connections.entries()) {
      if (conn.authenticated) continue;
      if (deviceId && conn.id !== deviceId) continue;
      if (!targetConn || String(conn.joinedAt).localeCompare(String(targetConn.joinedAt)) >= 0) {
        targetWs = ws;
        targetConn = conn;
      }
    }
    if (!targetWs || !targetConn) {
      return { ok: false, reason: 'No pending device to approve.' };
    }
    if (isDeviceLimitReached(targetConn.id)) {
      return { ok: false, reason: `Device limit reached (${terminalConfig.maxDevices} max).` };
    }
    const token = issueTokenForDevice(targetConn.id);
    const candidateName = checkDeviceNameUnique(targetConn.name, targetConn.id)
      ? targetConn.name
      : makeUniqueDeviceName(targetConn.name, targetConn.id);
    rememberDevice({ id: targetConn.id, name: candidateName, kind: targetConn.kind }, targetConn.joinedAt);
    // Authenticate ALL open sockets belonging to this device so no stale pending entry remains.
    for (const [sock, conn] of connections.entries()) {
      if (conn.id !== targetConn.id) continue;
      conn.name = candidateName;
      conn.authenticated = true;
      conn.authAttempts = 0;
      conn.token = token;
      send(sock, 'auth:success', {
        token,
        device: { id: targetConn.id, name: candidateName, kind: targetConn.kind },
        method: 'host-approve',
      });
    }
    saveDevices();
    if (onDeviceApproved) {
      onDeviceApproved({ id: targetConn.id, name: candidateName, kind: targetConn.kind });
    }
    broadcastPresence();
    return {
      ok: true,
      device: { id: targetConn.id, name: candidateName, kind: targetConn.kind },
      token,
    };
  }

  function rejectPendingDevice(deviceId = null) {
    let targetWs = null;
    let targetConn = null;
    for (const [ws, conn] of connections.entries()) {
      if (conn.authenticated) continue;
      if (deviceId && conn.id !== deviceId) continue;
      if (!targetConn || String(conn.joinedAt).localeCompare(String(targetConn.joinedAt)) >= 0) {
        targetWs = ws;
        targetConn = conn;
      }
    }
    if (!targetWs || !targetConn) {
      return { ok: false, reason: 'No pending device to reject.' };
    }
    const name = targetConn.name;
    const id = targetConn.id;
    send(targetWs, 'auth:failed', {
      code: 'HOST_REJECTED',
      reason: 'Connection was declined from the host terminal.',
      attemptsLeft: 0,
    });
    try {
      targetWs.close(4003, 'Connection rejected');
    } catch {
      targetWs.terminate();
    }
    return { ok: true, id, name };
  }

  function revokeDevice(deviceId) {
    if (typeof deviceId !== 'string' || !deviceId) {
      return { ok: false, id: deviceId, name: null, closedSockets: 0, revokedToken: false };
    }

    let name = deviceRegistry.get(deviceId)?.name || null;
    let revokedToken = false;
    const activeTokenHash = deviceTokenHashMap.get(deviceId);
    if (activeTokenHash) {
      deviceTokenHashMap.delete(deviceId);
      tokenHashToDevice.delete(activeTokenHash);
      revokedToken = true;
    }
    for (const [tokenHash, ownerId] of tokenHashToDevice.entries()) {
      if (ownerId === deviceId) {
        tokenHashToDevice.delete(tokenHash);
        revokedToken = true;
      }
    }

    const targets = [];
    for (const [ws, conn] of connections.entries()) {
      if (conn.id === deviceId) {
        name = conn.name || name;
        targets.push(ws);
      }
    }

    let closedSockets = 0;
    for (const ws of targets) {
      connections.delete(ws);
      closedSockets += 1;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          send(ws, 'auth:revoked', {
            reason: 'Access was revoked from the host terminal.',
          });
          ws.close(4001, 'Access revoked');
        } else {
          ws.terminate();
        }
      } catch {
        // Ignore sockets that closed mid-revoke.
      }
    }

    deviceRegistry.delete(deviceId);
    pausedDevices.delete(deviceId);

    if (closedSockets > 0 || revokedToken) {
      saveDevices();
      broadcastPresence();
      return {
        ok: true,
        id: deviceId,
        name: name || deviceId,
        closedSockets,
        revokedToken,
      };
    }

    return { ok: false, id: deviceId, name: name || deviceId, closedSockets: 0, revokedToken: false };
  }

  function generatePin() {
    return String(crypto.randomInt(100000, 1000000));
  }

  function generateToken() {
    return crypto.randomUUID();
  }

  function pinsMatch(supplied, expected) {
    if (typeof supplied !== 'string' || typeof expected !== 'string') return false;
    const a = Buffer.from(supplied.trim(), 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  function presenceList() {
    const byDevice = new Map();
    for (const device of connections.values()) {
      const existing = byDevice.get(device.id);
      if (!existing) {
        byDevice.set(device.id, {
          id: device.id,
          name: device.name,
          kind: device.kind,
          joinedAt: device.joinedAt,
        });
      } else if (device.name !== existing.name) {
        existing.name = device.name;
      }
    }
    return [...byDevice.values()].sort((a, b) =>
      String(a.joinedAt).localeCompare(String(b.joinedAt))
    );
  }

  function send(ws, type, payload) {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type, ...payload }));
  }

  function broadcast(type, payload) {
    const message = JSON.stringify({ type, ...payload });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(message);
    }
  }

  function broadcastVisible(item, type, payload) {
    if (!item?.recipient) {
      broadcast(type, payload);
      return;
    }
    const message = JSON.stringify({ type, ...payload });
    for (const [client, conn] of connections.entries()) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (canDeviceSee(item, conn.id)) client.send(message);
    }
  }

  function broadcastPresence() {
    broadcast('presence', { devices: presenceList() });
  }

  function checkDeviceNameUnique(name, excludeDeviceId = null) {
    return isDeviceNameUnique(name, listDevices(), excludeDeviceId);
  }

  function findDeviceByName(name) {
    const key = normalizeDeviceNameKey(name);
    if (!key) return null;
    return listDevices().find((entry) => normalizeDeviceNameKey(entry.name) === key) || null;
  }

  function makeUniqueDeviceName(desired, excludeDeviceId = null) {
    const baseName = cleanText(desired, 40) || 'Device';
    if (checkDeviceNameUnique(baseName, excludeDeviceId)) return baseName;
    for (let n = 2; n < 10000; n += 1) {
      const suffix = ` (${n})`;
      const base = baseName.slice(0, Math.max(1, 40 - suffix.length)).trimEnd();
      const candidate = `${base}${suffix}`;
      if (checkDeviceNameUnique(candidate, excludeDeviceId)) return candidate;
    }
    return `${baseName.slice(0, 26).trimEnd()} (${Date.now().toString().slice(-6)})`;
  }

  function updateDeviceName(deviceId, name) {
    for (const [socket, entry] of connections.entries()) {
      if (entry.id === deviceId) {
        connections.set(socket, { ...entry, name });
      }
    }
  }

  function authenticateDevice(ws, pin, suppliedDeviceName) {
    const conn = connections.get(ws);
    if (!conn) return { ok: false, close: false, reason: 'Device not registered.' };
    if (conn.authenticated && conn.token) {
      send(ws, 'auth:success', {
        token: conn.token,
        device: { id: conn.id, name: conn.name, kind: conn.kind },
      });
      return { ok: true };
    }
    const hasSuppliedName = suppliedDeviceName !== undefined && suppliedDeviceName !== null;
    const candidateName = hasSuppliedName ? cleanText(suppliedDeviceName, 40) : conn.name;
    if (!candidateName) {
      return {
        ok: false,
        close: false,
        field: 'deviceName',
        code: 'DEVICE_NAME_REQUIRED',
        reason: 'Enter a device name.',
      };
    }
    if (!checkDeviceNameUnique(candidateName, conn.id)) {
      return {
        ok: false,
        close: false,
        field: 'deviceName',
        code: 'DEVICE_NAME_TAKEN',
        reason: 'That device name is already in use. Choose a unique name.',
      };
    }
    if (!pinsMatch(pin, conn.pin)) {
      conn.authAttempts += 1;
      const attemptsLeft = Math.max(0, MAX_AUTH_ATTEMPTS - conn.authAttempts);
      if (attemptsLeft === 0) {
        return {
          ok: false,
          close: true,
          field: 'pin',
          attemptsLeft: 0,
          reason: 'Too many invalid attempts. Reconnecting for a new code.',
        };
      }
      return {
        ok: false,
        close: false,
        field: 'pin',
        attemptsLeft,
        reason: `Invalid PIN. ${attemptsLeft} ${attemptsLeft === 1 ? 'try' : 'tries'} left.`,
      };
    }
    if (isDeviceLimitReached(conn.id)) {
      return {
        ok: false,
        close: false,
        field: 'pin',
        code: 'DEVICE_LIMIT_REACHED',
        reason: `Device limit reached (${terminalConfig.maxDevices} max).`,
      };
    }
    const token = issueTokenForDevice(conn.id);
    rememberDevice({ id: conn.id, name: candidateName, kind: conn.kind }, conn.joinedAt);
    for (const [sock, entry] of connections.entries()) {
      if (entry.id !== conn.id) continue;
      entry.name = candidateName;
      entry.authenticated = true;
      entry.authAttempts = 0;
      entry.token = token;
      send(sock, 'auth:success', {
        token,
        device: { id: conn.id, name: candidateName, kind: conn.kind },
      });
    }
    saveDevices();
    if (onDeviceApproved) {
      onDeviceApproved({ id: conn.id, name: candidateName, kind: conn.kind });
    }
    if (!quiet) {
      log(`  Device verified — ${candidateName} (${conn.kind})`);
    }
    return { ok: true };
  }

  wss.on('connection', (ws) => {
    if (!serverOnline) {
      try {
        ws.send(JSON.stringify({ type: 'server:offline', reason: 'Host switched Parcel offline temporarily.' }));
        ws.close(4004, 'Server paused');
      } catch {
        ws.terminate();
      }
      return;
    }
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      let message;
      try {
        message = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;

      if (message.type === 'rename') {
        const previous = connections.get(ws);
        if (!previous) return;
        const requestedName = cleanText(message.device?.name, 40);
        if (!requestedName) {
          send(ws, 'rename:failed', {
            code: 'DEVICE_NAME_REQUIRED',
            reason: 'Give this device a name first.',
            currentName: previous.name,
          });
          return;
        }
        if (!checkDeviceNameUnique(requestedName, previous.id)) {
          send(ws, 'rename:failed', {
            code: 'DEVICE_NAME_TAKEN',
            reason: 'That device name is already in use. Choose a unique name.',
            currentName: previous.name,
          });
          return;
        }
        const device = {
          id: previous.id,
          name: requestedName,
          kind: previous.kind,
        };
        updateDeviceName(previous.id, requestedName);
        rememberDevice(device, previous.joinedAt);
        saveDevices();
        send(ws, 'rename:success', { device });
        broadcastPresence();
      } else if (message.type === 'hello') {
        const previous = connections.get(ws);
        const device = normalizeDevice({
          id: previous ? previous.id : message.device?.id,
          name: message.device?.name,
          kind: previous ? previous.kind : message.device?.kind,
        });
        const suppliedToken = typeof message.token === 'string' ? message.token : '';
        const tokenValid =
          Boolean(suppliedToken) && lookupDeviceByToken(suppliedToken) === device.id;
        const suppliedJoinToken =
          typeof message.joinToken === 'string' ? message.joinToken : '';

        if (pausedDevices.has(device.id)) {
          send(ws, 'device:paused', { reason: 'Host temporarily set this device offline.' });
          try {
            ws.close(4005, 'Device paused');
          } catch {
            ws.terminate();
          }
          return;
        }

        if (previous?.authenticated && previous.token) {
          const requestedName = cleanText(message.device?.name, 40);
          const nextName =
            requestedName && checkDeviceNameUnique(requestedName, previous.id)
              ? requestedName
              : previous.name;
          const updatedDevice = {
            id: previous.id,
            name: nextName,
            kind: previous.kind,
          };
          updateDeviceName(previous.id, nextName);
          rememberDevice(updatedDevice, previous.joinedAt);
          saveDevices();
          send(ws, 'auth:success', { token: previous.token, device: updatedDevice });
          broadcastPresence();
        } else if (tokenValid) {
          if (isDeviceLimitReached(device.id)) {
            send(ws, 'auth:failed', {
              code: 'DEVICE_LIMIT_REACHED',
              reason: `Device limit reached (${terminalConfig.maxDevices} max).`,
              attemptsLeft: 0,
            });
            try { ws.close(4006, 'Device limit reached'); } catch { ws.terminate(); }
            return;
          }
          const joinedAt = previous?.joinedAt || new Date().toISOString();
          const registeredName = deviceRegistry.get(device.id)?.name;
          const resolvedName = registeredName
            ? registeredName
            : makeUniqueDeviceName(device.name, device.id);
          const resolvedDevice = { ...device, name: resolvedName };
          connections.set(ws, {
            ...resolvedDevice,
            joinedAt,
            pin: previous?.pin || generatePin(),
            authenticated: true,
            authAttempts: 0,
            token: suppliedToken,
          });
          rememberDevice(resolvedDevice, joinedAt);
          if (onDeviceApproved) {
            onDeviceApproved({ id: resolvedDevice.id, name: resolvedDevice.name, kind: resolvedDevice.kind });
          }
          send(ws, 'auth:success', { token: suppliedToken, device: resolvedDevice });
          broadcastPresence();
        } else if (
          terminalConfig.autoApproveQr &&
          suppliedJoinToken &&
          consumeJoinToken(suppliedJoinToken)
        ) {
          if (isDeviceLimitReached(device.id)) {
            send(ws, 'auth:failed', {
              code: 'DEVICE_LIMIT_REACHED',
              reason: `Device limit reached (${terminalConfig.maxDevices} max).`,
              attemptsLeft: 0,
            });
            try { ws.close(4006, 'Device limit reached'); } catch { ws.terminate(); }
            return;
          }
          const joinedAt = previous?.joinedAt || new Date().toISOString();
          const resolvedName = makeUniqueDeviceName(device.name, device.id);
          const resolvedDevice = { ...device, name: resolvedName };
          const token = issueTokenForDevice(resolvedDevice.id);
          connections.set(ws, {
            ...resolvedDevice,
            joinedAt,
            pin: previous?.pin || generatePin(),
            authenticated: true,
            authAttempts: 0,
            token,
          });
          rememberDevice(resolvedDevice, joinedAt);
          saveDevices();
          if (onDeviceApproved) {
            onDeviceApproved({ id: resolvedDevice.id, name: resolvedDevice.name, kind: resolvedDevice.kind });
          }
          if (!quiet) {
            log(`  Device verified via QR link — ${resolvedDevice.name} (${resolvedDevice.kind})`);
          }
          send(ws, 'auth:success', { token, device: resolvedDevice, method: 'qr' });
          broadcastPresence();
        } else if (!terminalConfig.requirePin) {
          if (isDeviceLimitReached(device.id)) {
            send(ws, 'auth:failed', {
              code: 'DEVICE_LIMIT_REACHED',
              reason: `Device limit reached (${terminalConfig.maxDevices} max).`,
              attemptsLeft: 0,
            });
            try { ws.close(4006, 'Device limit reached'); } catch { ws.terminate(); }
            return;
          }
          const joinedAt = previous?.joinedAt || new Date().toISOString();
          const resolvedName = makeUniqueDeviceName(device.name, device.id);
          const resolvedDevice = { ...device, name: resolvedName };
          const token = issueTokenForDevice(resolvedDevice.id);
          connections.set(ws, {
            ...resolvedDevice,
            joinedAt,
            pin: previous?.pin || generatePin(),
            authenticated: true,
            authAttempts: 0,
            token,
          });
          rememberDevice(resolvedDevice, joinedAt);
          saveDevices();
          if (onDeviceApproved) {
            onDeviceApproved({ id: resolvedDevice.id, name: resolvedDevice.name, kind: resolvedDevice.kind });
          }
          send(ws, 'auth:success', { token, device: resolvedDevice, method: 'auto' });
          broadcastPresence();
        } else {
          const nameConflict = !checkDeviceNameUnique(device.name, device.id);
          const resolvedName = nameConflict
            ? makeUniqueDeviceName(device.name, device.id)
            : device.name;
          const resolvedDevice = { ...device, name: resolvedName };
          const pin = previous && !previous.authenticated ? previous.pin : generatePin();
          const isNewPending = !previous || previous.authenticated;
          const joinedAt = previous?.joinedAt || new Date().toISOString();
          connections.set(ws, {
            ...resolvedDevice,
            joinedAt,
            pin,
            authenticated: false,
            authAttempts: previous?.authAttempts || 0,
            token: null,
          });
          rememberDevice(resolvedDevice, joinedAt);
          if (isNewPending) {
            if (!quiet) {
              log(`  Device PIN — ${resolvedDevice.name || 'Unknown'} (${resolvedDevice.kind}): ${pin}  [Press Y to approve · N to reject]`);
            }
            if (onPendingAuth) {
              onPendingAuth({ id: resolvedDevice.id, name: resolvedDevice.name, kind: resolvedDevice.kind, pin });
            }
          }
          send(ws, 'auth:request', {
            ...(nameConflict ? { nameConflict: true, currentName: device.name } : {}),
            ...(suppliedJoinToken ? { joinExpired: true } : {}),
          });
          broadcastPresence();
        }
      } else if (message.type === 'ping') {
        send(ws, 'pong', {});
      } else if (message.type === 'auth:verify') {
        const result = authenticateDevice(ws, message.pin, message.deviceName);
        if (result.ok) {
          broadcastPresence();
        } else {
          const failurePayload = {
            reason: result.reason,
            attemptsLeft: result.attemptsLeft,
          };
          if (result.field) failurePayload.field = result.field;
          if (result.code) failurePayload.code = result.code;
          send(ws, 'auth:failed', failurePayload);
          if (result.close) ws.close();
        }
      }
    });

    ws.on('close', () => {
      if (connections.delete(ws)) broadcastPresence();
    });
    ws.on('error', () => {});
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        // The close handler will clean this socket up.
      }
    }
  }, 30_000);
  heartbeat.unref?.();

  async function sweepExpired() {
    const nowMs = Date.now();
    let filesChanged = false;
    for (const meta of [...files.values()]) {
      if (meta.expiresAt && Date.parse(meta.expiresAt) <= nowMs) {
        removeFileRecord(meta, { grace: false, reason: 'expired' });
        filesChanged = true;
      }
    }
    if (filesChanged) await saveMeta();

    let notesChanged = false;
    for (const note of [...notes.values()]) {
      if (note.expiresAt && Date.parse(note.expiresAt) <= nowMs) {
        notes.delete(note.id);
        broadcastVisible(note, 'note:removed', { id: note.id, reason: 'expired' });
        notesChanged = true;
      }
    }
    if (notesChanged) await saveNotes();

    for (const [key, entry] of joinTokens.entries()) {
      if (entry.expiresAt <= nowMs) joinTokens.delete(key);
    }
  }

  const expiryTimer = setInterval(() => {
    sweepExpired().catch(() => {});
  }, 60_000);
  expiryTimer.unref?.();

  /* -------------------------------- Lifecycle ----------------------------- */

  function listenOn(port) {
    return new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(server.address());
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  async function listen() {
    let port = Number.isFinite(initialPort) && initialPort >= 0 ? initialPort : 3000;
    const autoPort = port !== 0;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        return await listenOn(port);
      } catch (error) {
        if (error.code === 'EADDRINUSE' && autoPort) {
          port += 1;
          continue;
        }
        throw error;
      }
    }
    throw new Error('No free port was found.');
  }

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearInterval(expiryTimer);
    clearInterval(adminActivityTimer);
    for (const id of [...trashedFiles.keys()]) {
      finalizeTrashedFile(id);
    }
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // Ignore sockets that are already gone.
      }
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    if (server.listening) {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
    await saveChain.catch(() => {});
    await saveNotesChain.catch(() => {});
    await saveDevicesChain.catch(() => {});
  }

  async function addNoteFromHost(text, targetDeviceId = null) {
    const clean = String(text ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_NOTE_LENGTH);
    if (!clean) return null;
    const recipient = targetDeviceId ? resolveRecipient(targetDeviceId) : null;
    const note = {
      id: crypto.randomUUID(),
      text: clean,
      urls: extractNoteUrls(clean),
      createdAt: new Date().toISOString(),
      expiresAt: computeExpiresAt(),
      sender: { id: 'host-terminal', name: terminalConfig.hostName || 'Host Terminal', kind: 'laptop' },
      recipient,
    };
    notes.set(note.id, note);
    await saveNotes();
    const view = noteView(note);
    broadcastVisible(note, 'note:added', { note: view });
    if (!quiet) {
      log(`  Note shared from ${note.sender.name}${recipient ? ` to ${recipient.name}` : ''} (${clean.length} chars)`);
    }
    return view;
  }

  async function deleteNoteById(id) {
    const note = notes.get(id);
    if (!note) return false;
    notes.delete(id);
    await saveNotes();
    broadcastVisible(note, 'note:removed', { id: note.id });
    return true;
  }

  async function deleteFileById(id) {
    const meta = files.get(id);
    if (!meta) return false;
    removeFileRecord(meta, { grace: false });
    await saveMeta();
    return true;
  }

  async function clearAllFiles() {
    const all = [...files.values()];
    for (const meta of all) removeFileRecord(meta, { grace: false });
    if (all.length > 0) await saveMeta();
    return all.length;
  }

  return {
    app,
    server,
    wss,
    files,
    notes,
    fileTtlHours,
    configPath: configFile,
    getConfig,
    updateConfig,
    resetConfig,
    listen,
    close,
    listDevices,
    listPendingDevices,
    listFiles: () => sortedFiles(null).map(fileView),
    listNotes: () => sortedNotes(null).map(noteView),
    addNoteFromHost,
    deleteNoteById,
    deleteFileById,
    clearAllFiles,
    getStorageInfo: storageInfo,
    approvePendingDevice,
    rejectPendingDevice,
    revokeDevice,
    isServerOnline: () => serverOnline,
    setServerOnline,
    setDeviceOffline,
    createJoinToken,
    createJoinUrl,
    sweepExpired,
    isDeviceNameUnique: checkDeviceNameUnique,
    findDeviceByName,
    address: () => server.address(),
    getPort: currentPort,
    resolveJoinUrl: () => resolveJoinUrl(currentPort()),
    totalSharedBytes,
  };
}

/* -------------------------------------------------------------------------- */
/* CLI entry point                                                            */
/* -------------------------------------------------------------------------- */

async function main() {
  const useClassicCli =
    process.argv.includes('--classic') || process.env.PARCEL_CLASSIC_CLI === '1';
  const hasInteractiveTty =
    Boolean(process.stdin.isTTY && typeof process.stdin.setRawMode === 'function' && process.stdout.isTTY);
  const useDashboard = hasInteractiveTty && !useClassicCli;

  let menuOpen = false;
  const pendingLogs = [];
  const logHistory = [];
  const activityHistory = new Array(32).fill(0);
  let activityBucket = 0;

  const pushLog = (message) => {
    const clean = String(message ?? '').trim();
    if (!clean) return;
    const now = new Date();
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    logHistory.push({ time, message: clean });
    if (logHistory.length > 200) logHistory.shift();
    activityBucket += 1;
  };

  const activityTimer = setInterval(() => {
    activityHistory.push(activityBucket);
    if (activityHistory.length > 40) activityHistory.shift();
    activityBucket = 0;
  }, 3000);
  activityTimer.unref?.();

  const log = (message) => {
    pushLog(message);
    if (useDashboard || menuOpen) {
      if (menuOpen) pendingLogs.push(message);
      return;
    }
    console.log(message);
  };

  const onDeviceApproved = ({ name }) => {
    const needle = String(name || '').toLowerCase();
    for (let i = logHistory.length - 1; i >= 0; i -= 1) {
      const msg = String(logHistory[i].message || '');
      if (msg.startsWith('Device PIN —') && (!needle || msg.toLowerCase().includes(needle))) {
        logHistory.splice(i, 1);
      }
    }
  };

  const parcel = await createParcelServer({
    log,
    onDeviceApproved,
    logs: logHistory,
    activity: activityHistory,
  });
  let address;
  try {
    address = await parcel.listen();
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      console.error(`\n  Port ${process.env.PORT || 3000} is already in use. Try: PORT=3001 npm start\n`);
    } else if (error.code === 'EACCES') {
      console.error('\n  Permission denied while opening the port. Try a port above 1024.\n');
    } else {
      console.error(error);
    }
    process.exit(1);
  }

  let stopping = false;
  let onIdleKeypress = null;

  function cleanupTty() {
    clearInterval(activityTimer);
    if (!hasInteractiveTty) return;
    if (onIdleKeypress) {
      process.stdin.off('keypress', onIdleKeypress);
      onIdleKeypress = null;
    }
    try {
      process.stdin.setRawMode(false);
    } catch {
      // Ignore if terminal already detached.
    }
    process.stdin.pause();
  }

  async function shutdown() {
    if (stopping) return;
    stopping = true;
    cleanupTty();
    console.log('\n  Parcel stopped. Your files are still saved for next time.\n');
    await parcel.close();
    process.exit(0);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (useDashboard) {
    pushLog(`Parcel listening on http://localhost:${address.port}`);
    const lan = parcel.resolveJoinUrl();
    if (lan) pushLog(`Wi-Fi join URL ready: ${lan}`);
    await openDashboard({
      parcel,
      logs: logHistory,
      activity: activityHistory,
      onShutdown: () => shutdown(),
      input: process.stdin,
      output: process.stdout,
    });
    return;
  }

  const port = address.port;
  const joinUrl = parcel.resolveJoinUrl();
  const oneTimeJoin = parcel.createJoinUrl();
  const qrTargetUrl = oneTimeJoin?.url || joinUrl;
  const localUrl = `http://localhost:${port}`;
  const orange = (text) => `\x1b[38;2;217;87;43m${text}\x1b[0m`;
  const green = (text) => `\x1b[38;2;72;168;124m${text}\x1b[0m`;
  const red = (text) => `\x1b[38;2;226;102;86m${text}\x1b[0m`;
  const dim = (text) => `\x1b[2m${text}\x1b[0m`;
  const bold = (text) => `\x1b[1m${text}\x1b[0m`;

  console.log('');
  console.log(`  ${orange('▣')}  ${bold('PARCEL')}  ${dim('local file sharing over Wi-Fi')}`);
  console.log('');
  console.log(`  ${dim('On this laptop')}   ${bold(localUrl)}`);
  console.log(`  ${dim('Admin console')}    ${bold(`${localUrl}/admin`)}  ${dim('(host only)')}`);
  if (joinUrl) {
    console.log(`  ${dim('On your phone')}    ${bold(joinUrl)}`);
  } else {
    console.log(`  ${orange('No Wi-Fi address found.')} Connect this laptop to Wi-Fi and restart,`);
    console.log(`  or open ${bold(localUrl)} on this laptop only.`);
  }
  console.log('');
  if (qrTargetUrl && process.stdout.isTTY) {
    try {
      const qr = await QRCode.toString(qrTargetUrl, {
        type: 'terminal',
        small: true,
        errorCorrectionLevel: 'L',
        margin: 1,
      });
      console.log(qr.replace(/^/gm, '  '));
      console.log(`  ${dim('Scan with your phone camera to join instantly (one-time link, 15 min).')}`);
      console.log('');
    } catch {
      // The QR code is a convenience; the URL above is always shown.
    }
  }
  console.log(`  ${dim('Both devices must be on the same Wi-Fi.')}`);
  if (hasInteractiveTty) {
    console.log(
      `  ${dim('Press')} ${bold('D')} ${dim('devices ·')} ${bold('Y/N')} ${dim('approve/reject pending ·')} ${bold('Ctrl+C')} ${dim('stop.')}`
    );
  } else {
    console.log(`  ${dim('Keep this window open while sharing. Press Ctrl+C to stop.')}`);
  }
  console.log('');

  if (hasInteractiveTty) {
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();

    onIdleKeypress = async (_str, key) => {
      if (stopping || menuOpen) return;
      const k = key || {};
      if (k.ctrl && k.name === 'c') {
        await shutdown();
        return;
      }
      if (k.name === 'o') {
        const res = parcel.setServerOnline(!parcel.isServerOnline());
        if (res.online) {
          console.log(`  ${green('●')} Parcel is ONLINE — accepting connections`);
        } else {
          console.log(`  ${red('○')} Parcel is OFFLINE (${res.disconnected} disconnected) — press O to go back online`);
        }
        return;
      }
      if (k.name === 'y' || k.name === 'a') {
        const result = parcel.approvePendingDevice();
        if (result.ok) {
          console.log(`  ${green('✓')} Approved ${result.device.name} (${result.device.kind})`);
        } else {
          console.log(`  ${dim('No pending devices waiting for approval.')}`);
        }
        return;
      }
      if (k.name === 'n') {
        const result = parcel.rejectPendingDevice();
        if (result.ok) {
          console.log(`  ${red('✖')} Rejected ${result.name}`);
        } else {
          console.log(`  ${dim('No pending devices waiting for approval.')}`);
        }
        return;
      }
      if (k.name === 'd' || k.name === 'm') {
        menuOpen = true;
        process.stdin.off('keypress', onIdleKeypress);
        let result;
        try {
          result = await openDeviceManager({
            listDevices: () => parcel.listDevices(),
            revokeDevice: (id) => parcel.revokeDevice(id),
            approveDevice: (id) => parcel.approvePendingDevice(id),
            rejectDevice: (id) => parcel.rejectPendingDevice(id),
            onShutdown: () => shutdown(),
            input: process.stdin,
            output: process.stdout,
          });
        } finally {
          menuOpen = false;
          if (!stopping) {
            process.stdin.setRawMode(true);
            process.stdin.resume();
            process.stdin.on('keypress', onIdleKeypress);
          }
        }
        if (result?.aborted || stopping) return;
        for (const summary of result?.revoked || []) {
          console.log(`  ${green('✓')} ${summary}`);
        }
        if (pendingLogs.length > 0) {
          for (const line of pendingLogs.splice(0, pendingLogs.length)) {
            console.log(line);
          }
        }
      }
    };

    process.stdin.on('keypress', onIdleKeypress);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
