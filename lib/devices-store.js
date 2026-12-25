import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

export async function loadPersistedDevices(filePath) {
  try {
    const raw = JSON.parse(await fsp.readFile(filePath, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        item.id.length >= 8 &&
        typeof item.name === 'string' &&
        typeof item.tokenHash === 'string' &&
        /^[0-9a-f]{64}$/i.test(item.tokenHash)
    );
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn(`[parcel] Could not read saved devices list: ${error.message}`);
    }
    return [];
  }
}

export async function savePersistedDevices(filePath, entries) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(entries, null, 2), 'utf8');
  await fsp.rename(temp, filePath);
}
