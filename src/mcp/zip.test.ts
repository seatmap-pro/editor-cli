import { describe, expect, it } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { crc32, zipArchive } from './zip.js';

interface UnpackedEntry {
  name: string;
  method: number;
  mode: number;
  data: Buffer;
}

function unpack(archive: Buffer): UnpackedEntry[] {
  const end = archive.length - 22;
  expect(archive.readUInt32LE(end)).toBe(0x06054b50);

  const count = archive.readUInt16LE(end + 10);
  let cursor = archive.readUInt32LE(end + 16);
  const entries: UnpackedEntry[] = [];

  for (let index = 0; index < count; index += 1) {
    expect(archive.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = archive.readUInt16LE(cursor + 10);
    const checksum = archive.readUInt32LE(cursor + 16);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const size = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const mode = archive.readUInt32LE(cursor + 38) >>> 16;
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');

    expect(archive.readUInt32LE(localOffset)).toBe(0x04034b50);
    const bodyStart =
      localOffset +
      30 +
      archive.readUInt16LE(localOffset + 26) +
      archive.readUInt16LE(localOffset + 28);
    const body = archive.subarray(bodyStart, bodyStart + compressedSize);
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body);

    expect(data.length).toBe(size);
    expect(crc32(data)).toBe(checksum);

    entries.push({ name, method, mode, data });
    cursor += 46 + nameLength;
  }

  return entries;
}

describe('crc32', () => {
  it('matches the reference check value', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });

  it('is zero for no data', () => {
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });
});

describe('zipArchive', () => {
  const repetitive = Buffer.from('seat '.repeat(400));
  const tiny = Buffer.from('{}');

  it('writes entries that read back byte for byte', () => {
    const archive = zipArchive([
      { name: 'manifest.json', data: tiny },
      { name: 'dist/mcp/bundleEntry.js', data: repetitive },
    ]);

    const entries = unpack(archive);

    expect(entries.map((entry) => entry.name)).toEqual([
      'manifest.json',
      'dist/mcp/bundleEntry.js',
    ]);
    expect(entries[0]?.data.equals(tiny)).toBe(true);
    expect(entries[1]?.data.equals(repetitive)).toBe(true);
  });

  it('deflates what shrinks and stores what does not', () => {
    const [stored, deflated] = unpack(
      zipArchive([
        { name: 'tiny', data: tiny },
        { name: 'repetitive', data: repetitive },
      ]),
    );

    expect(stored?.method).toBe(0);
    expect(deflated?.method).toBe(8);
  });

  it('marks entries as regular files and keeps non-ASCII names', () => {
    const [entry] = unpack(zipArchive([{ name: 'планы/зал.json', data: tiny }]));

    expect(entry?.name).toBe('планы/зал.json');
    expect(entry?.mode).toBe(0o100644);
  });

  it('stamps entries with the given time', () => {
    const archive = zipArchive(
      [{ name: 'a', data: tiny }],
      new Date(Date.UTC(2030, 4, 6, 7, 8, 10)),
    );

    const time = archive.readUInt16LE(10);
    const date = archive.readUInt16LE(12);
    expect([time >> 11, (time >> 5) & 0x3f, (time & 0x1f) * 2]).toEqual([7, 8, 10]);
    expect([(date >> 9) + 1980, (date >> 5) & 0x0f, date & 0x1f]).toEqual([2030, 5, 6]);
  });

  it('writes a valid archive with no entries', () => {
    const archive = zipArchive([]);
    expect(archive.length).toBe(22);
    expect(unpack(archive)).toEqual([]);
  });
});
