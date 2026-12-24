import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import mime from 'mime-types';
import multer from 'multer';
import QRCode from 'qrcode';
import { WebSocketServer, WebSocket } from 'ws';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024; // 5 GB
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
  const metaFile = path.join(dataDir, 'files.json');
  const publicDir = path.resolve(options.publicDir || path.join(ROOT_DIR, 'public'));
  const initialPort =
    options.port !== undefined ? Number(options.port) : Number(process.env.PORT) || 3000;
  const host = options.host || process.env.HOST || '0.0.0.0';
  const maxFileSize =
    options.maxFileSize !== undefined
      ? Number(options.maxFileSize)
      : parseMaxFileSize(process.env.MAX_FILE_SIZE_MB);
  const publicUrl = String(
    options.publicUrl !== undefined ? options.publicUrl : process.env.PUBLIC_URL || ''
  ).replace(/\/+$/, '');
  const hostIpOverride =
    options.hostIp !== undefined ? options.hostIp : process.env.HOST_IP || '';
  const quiet = options.quiet === true;

  await fsp.mkdir(filesDir, { recursive: true });
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.mkdir(tmpDir, { recursive: true });

  /** @type {Map<string, any>} */
  const files = new Map();

  // Restore metadata from the previous run and drop entries whose bytes vanished.
  try {
    const raw = JSON.parse(await fsp.readFile(metaFile, 'utf8'));
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || !UUID_RE.test(String(item.id))) continue;
        await fsp.access(path.join(filesDir, item.id));
        const type = normalizeMime(item.type, item.name);
        files.set(item.id, {
          id: item.id,
          name: cleanFilename(item.name),
          size: Number(item.size) || 0,
          type,
          preview: previewCategoryFor(type),
          uploadedAt: item.uploadedAt || new Date().toISOString(),
          uploader: normalizeDevice(item.uploader),
        });
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn(`[parcel] Could not read saved file list: ${error.message}`);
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

  function sortedFiles() {
    return [...files.values()].sort((a, b) =>
      String(b.uploadedAt).localeCompare(String(a.uploadedAt))
    );
  }

  function totalSharedBytes() {
    let total = 0;
    for (const file of files.values()) total += Number(file.size) || 0;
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
      uploader: meta.uploader,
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

  function currentPort() {
    const address = server.address();
    return address && typeof address === 'object' ? address.port : initialPort;
  }

  /* --------------------------------- API ---------------------------------- */

  app.get('/api/info', async (_req, res, next) => {
    try {
      const port = currentPort();
      const joinUrl = resolveJoinUrl(port);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        name: 'Parcel',
        port,
        joinUrl,
        localUrl: `http://localhost:${port}`,
        qrDataUrl: await qrFor(joinUrl),
        maxFileSize,
        storage: await storageInfo(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/files', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      files: sortedFiles().map(fileView),
      totalBytes: totalSharedBytes(),
    });
  });

  app.post('/api/files', (req, res) => {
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

        const device = normalizeDevice({
          id: req.body?.deviceId,
          name: req.body?.deviceName,
          kind: req.body?.deviceKind,
        });
        const id = crypto.randomUUID();
        const finalPath = path.join(filesDir, id);
        const type = normalizeMime(req.file.mimetype, req.file.originalname);
        const name = uniqueName(cleanFilename(req.file.originalname));
        const meta = {
          id,
          name,
          size: req.file.size,
          type,
          preview: previewCategoryFor(type),
          uploadedAt: new Date().toISOString(),
          uploader: device,
        };

        await fsp.rename(tempPath, finalPath);
        files.set(id, meta);
        await saveMeta();

        const view = fileView(meta);
        broadcast('file:added', { file: view });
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

  app.get('/api/files/:id/download', (req, res, next) => {
    const meta = files.get(req.params.id);
    if (!meta) {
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

  app.get('/api/files/:id/raw', (req, res, next) => {
    const meta = files.get(req.params.id);
    if (!meta) {
      res.status(404).json({ error: 'That file is no longer here.' });
      return;
    }
    if (!meta.preview) {
      res.status(415).json({ error: 'This file type cannot be previewed.' });
      return;
    }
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

  app.delete('/api/files/:id', async (req, res, next) => {
    const meta = files.get(req.params.id);
    if (!meta) {
      res.status(404).json({ error: 'That file is no longer here.' });
      return;
    }
    try {
      files.delete(meta.id);
      await fsp.rm(path.join(filesDir, meta.id), { force: true });
      await saveMeta();
      broadcast('file:removed', { id: meta.id, name: meta.name });
      res.json({ ok: true, id: meta.id });
    } catch (error) {
      next(error);
    }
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
  /** @type {Map<WebSocket, { id: string, name: string, kind: string, joinedAt: string }>} */
  const connections = new Map();

  function presenceList() {
    const byDevice = new Map();
    for (const device of connections.values()) {
      const existing = byDevice.get(device.id);
      if (!existing) {
        byDevice.set(device.id, { ...device });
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

  function broadcastPresence() {
    broadcast('presence', { devices: presenceList() });
  }

  wss.on('connection', (ws) => {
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

      if (message.type === 'hello' || message.type === 'rename') {
        const previous = connections.get(ws);
        if (message.type === 'rename' && !previous) return;
        const device = normalizeDevice({
          id: previous ? previous.id : message.device?.id,
          name: message.device?.name,
          kind: previous ? previous.kind : message.device?.kind,
        });
        connections.set(ws, {
          ...device,
          joinedAt: previous?.joinedAt || new Date().toISOString(),
        });
        broadcastPresence();
      } else if (message.type === 'ping') {
        send(ws, 'pong', {});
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
  }

  return {
    app,
    server,
    wss,
    files,
    listen,
    close,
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
  const parcel = await createParcelServer();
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

  const port = address.port;
  const joinUrl = parcel.resolveJoinUrl();
  const localUrl = `http://localhost:${port}`;
  const orange = (text) => `\x1b[38;2;217;87;43m${text}\x1b[0m`;
  const dim = (text) => `\x1b[2m${text}\x1b[0m`;
  const bold = (text) => `\x1b[1m${text}\x1b[0m`;

  console.log('');
  console.log(`  ${orange('▣')}  ${bold('PARCEL')}  ${dim('local file sharing over Wi-Fi')}`);
  console.log('');
  console.log(`  ${dim('On this laptop')}   ${bold(localUrl)}`);
  if (joinUrl) {
    console.log(`  ${dim('On your phone')}    ${bold(joinUrl)}`);
  } else {
    console.log(`  ${orange('No Wi-Fi address found.')} Connect this laptop to Wi-Fi and restart,`);
    console.log(`  or open ${bold(localUrl)} on this laptop only.`);
  }
  console.log('');
  if (joinUrl && process.stdout.isTTY) {
    try {
      const qr = await QRCode.toString(joinUrl, {
        type: 'terminal',
        small: true,
        errorCorrectionLevel: 'L',
        margin: 1,
      });
      console.log(qr.replace(/^/gm, '  '));
      console.log(`  ${dim('Scan with your phone camera to open Parcel.')}`);
      console.log('');
    } catch {
      // The QR code is a convenience; the URL above is always shown.
    }
  }
  console.log(`  ${dim('Both devices must be on the same Wi-Fi.')}`);
  console.log(`  ${dim('Keep this window open while sharing. Press Ctrl+C to stop.')}`);
  console.log('');

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log('\n  Parcel stopped. Your files are still saved for next time.\n');
    await parcel.close();
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
