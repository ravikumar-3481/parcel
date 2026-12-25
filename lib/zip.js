import fs from 'node:fs';
import zlib from 'node:zlib';

// Precomputed IEEE 802.3 CRC-32 lookup table (fallback for Node < 22.2 where zlib.crc32 may be absent).
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32Update(buf, previous = 0) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf, previous) >>> 0;
  }
  let c = (previous ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear()) - 1980;
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  return {
    dosTime: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    dosDate: ((year & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f),
  };
}

function sanitizeEntryName(rawName) {
  const cleaned = String(rawName ?? 'file')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'untitled';
  return cleaned;
}

function uniqueEntryNames(entries) {
  const used = new Set();
  return entries.map((entry) => {
    const baseName = sanitizeEntryName(entry.name);
    if (!used.has(baseName.toLowerCase())) {
      used.add(baseName.toLowerCase());
      return { ...entry, entryName: baseName };
    }
    const dot = baseName.lastIndexOf('.');
    const hasExt = dot > 0;
    const stem = hasExt ? baseName.slice(0, dot) : baseName;
    const ext = hasExt ? baseName.slice(dot) : '';
    for (let i = 2; i < 10000; i += 1) {
      const candidate = `${stem} (${i})${ext}`;
      if (!used.has(candidate.toLowerCase())) {
        used.add(candidate.toLowerCase());
        return { ...entry, entryName: candidate };
      }
    }
    const fallback = `${stem} (${Date.now()})${ext}`;
    used.add(fallback.toLowerCase());
    return { ...entry, entryName: fallback };
  });
}

function writeAsync(writable, chunk) {
  return new Promise((resolve, reject) => {
    if (writable.destroyed) {
      reject(new Error('Stream destroyed'));
      return;
    }
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      writable.off('error', onError);
      writable.off('drain', onDrain);
    };
    writable.once('error', onError);
    const ok = writable.write(chunk);
    if (ok) {
      cleanup();
      resolve();
    } else {
      writable.once('drain', onDrain);
    }
  });
}

/**
 * Streams a standard STORE (uncompressed, data-descriptor) ZIP archive to `writable`.
 * Zero full-file buffering in memory; suitable for multi-GB LAN downloads.
 *
 * Each entry must provide `{ name: string, path: string, date?: Date }`.
 */
export async function streamZipToWritable(entries, writable) {
  const prepared = uniqueEntryNames(entries);
  const centralRecords = [];
  let offset = 0n;

  for (const entry of prepared) {
    if (writable.destroyed) break;

    const nameBuf = Buffer.from(entry.entryName, 'utf8');
    const { dosTime, dosDate } = dosDateTime(entry.date instanceof Date ? entry.date : new Date());
    const localOffset = Number(offset);
    // Use standard 32-bit offsets when possible; flag bit 3 (data descriptor) + bit 11 (UTF-8).
    const flags = 0x0808;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed (2.0)
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(0, 8); // Compression method: 0 = STORE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(0, 14); // CRC-32 (in data descriptor)
    localHeader.writeUInt32LE(0, 18); // Compressed size (in data descriptor)
    localHeader.writeUInt32LE(0, 22); // Uncompressed size (in data descriptor)
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    await writeAsync(writable, localHeader);
    await writeAsync(writable, nameBuf);
    offset += BigInt(localHeader.length + nameBuf.length);

    let crc = 0;
    let size = 0n;
    const stream = fs.createReadStream(entry.path);
    for await (const chunk of stream) {
      if (writable.destroyed) {
        stream.destroy();
        break;
      }
      crc = crc32Update(chunk, crc);
      size += BigInt(chunk.length);
      await writeAsync(writable, chunk);
    }
    offset += size;

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0); // Data descriptor signature
    descriptor.writeUInt32LE(crc >>> 0, 4);
    descriptor.writeUInt32LE(Number(size & 0xffffffffn), 8);
    descriptor.writeUInt32LE(Number(size & 0xffffffffn), 12);
    await writeAsync(writable, descriptor);
    offset += BigInt(descriptor.length);

    centralRecords.push({
      nameBuf,
      flags,
      dosTime,
      dosDate,
      crc: crc >>> 0,
      size: Number(size & 0xffffffffn),
      localOffset: localOffset >>> 0,
    });
  }

  const centralStart = Number(offset);
  let centralSize = 0;

  for (const rec of centralRecords) {
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); // Central file header signature
    cd.writeUInt16LE(20, 4); // Version made by
    cd.writeUInt16LE(20, 6); // Version needed
    cd.writeUInt16LE(rec.flags, 8);
    cd.writeUInt16LE(0, 10); // STORE
    cd.writeUInt16LE(rec.dosTime, 12);
    cd.writeUInt16LE(rec.dosDate, 14);
    cd.writeUInt32LE(rec.crc, 16);
    cd.writeUInt32LE(rec.size, 20);
    cd.writeUInt32LE(rec.size, 24);
    cd.writeUInt16LE(rec.nameBuf.length, 28);
    cd.writeUInt16LE(0, 30); // Extra length
    cd.writeUInt16LE(0, 32); // Comment length
    cd.writeUInt16LE(0, 34); // Disk start
    cd.writeUInt16LE(0, 36); // Internal attrs
    cd.writeUInt32LE(0, 38); // External attrs
    cd.writeUInt32LE(rec.localOffset, 42);
    await writeAsync(writable, cd);
    await writeAsync(writable, rec.nameBuf);
    centralSize += cd.length + rec.nameBuf.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // Disk number
  eocd.writeUInt16LE(0, 6); // Disk with central dir
  eocd.writeUInt16LE(centralRecords.length, 8);
  eocd.writeUInt16LE(centralRecords.length, 10);
  eocd.writeUInt32LE(centralSize >>> 0, 12);
  eocd.writeUInt32LE(centralStart >>> 0, 16);
  eocd.writeUInt16LE(0, 20); // Comment length
  await writeAsync(writable, eocd);
}
