import fsp from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_PERMISSIONS = {
  allowUploads: true,
  allowDownloads: true,
  allowDeletes: true,
  allowNotes: true,
  allowPrivateDrops: true,
  allowZipDownload: true,
};

export const DEFAULT_TERMINAL_CONFIG = {
  hostName: 'Host Terminal',
  maxDevices: 0, // 0 = no limit
  requirePin: true,
  autoApproveQr: true,
  fileTtlHours: 0,
  maxFileSizeMb: 5120,
  permissions: { ...DEFAULT_PERMISSIONS },
  updatedAt: null,
};

export function normalizePermissions(input) {
  const raw = input && typeof input === 'object' ? input : {};
  return {
    allowUploads: raw.allowUploads !== false,
    allowDownloads: raw.allowDownloads !== false,
    allowDeletes: raw.allowDeletes !== false,
    allowNotes: raw.allowNotes !== false,
    allowPrivateDrops: raw.allowPrivateDrops !== false,
    allowZipDownload: raw.allowZipDownload !== false,
  };
}

export function normalizeTerminalConfig(input, fallback = DEFAULT_TERMINAL_CONFIG) {
  const raw = input && typeof input === 'object' ? input : {};
  const hostName = String(raw.hostName ?? fallback.hostName ?? 'Host Terminal')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40) || 'Host Terminal';

  const maxDevicesRaw = Number(raw.maxDevices);
  const maxDevices =
    Number.isFinite(maxDevicesRaw) && maxDevicesRaw >= 0
      ? Math.floor(maxDevicesRaw)
      : fallback.maxDevices || 0;

  const ttlRaw = Number(raw.fileTtlHours);
  const fileTtlHours =
    Number.isFinite(ttlRaw) && ttlRaw >= 0 ? ttlRaw : fallback.fileTtlHours || 0;

  const maxMbRaw = Number(raw.maxFileSizeMb);
  const maxFileSizeMb =
    Number.isFinite(maxMbRaw) && maxMbRaw > 0
      ? Math.floor(maxMbRaw)
      : fallback.maxFileSizeMb || 5120;

  return {
    hostName,
    maxDevices,
    requirePin: raw.requirePin !== false,
    autoApproveQr: raw.autoApproveQr !== false,
    fileTtlHours,
    maxFileSizeMb,
    permissions: normalizePermissions(raw.permissions || fallback.permissions),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

export async function loadTerminalConfig(filePath, overrides = {}) {
  const base = normalizeTerminalConfig(overrides, DEFAULT_TERMINAL_CONFIG);
  try {
    const parsed = JSON.parse(await fsp.readFile(filePath, 'utf8'));
    return normalizeTerminalConfig(parsed, base);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      await saveTerminalConfig(filePath, base);
      return base;
    }
    console.warn(`[parcel] Could not read terminal config: ${error.message}`);
    return base;
  }
}

export async function saveTerminalConfig(filePath, config) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const normalized = normalizeTerminalConfig({ ...config, updatedAt: new Date().toISOString() });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(normalized, null, 2), 'utf8');
  await fsp.rename(temp, filePath);
  return normalized;
}
