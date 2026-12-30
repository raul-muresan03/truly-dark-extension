"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const INCLUDE_ENTRIES = ["manifest.json", "icons", "src"];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function collectFiles(rootDir) {
  const files = [];

  function walk(relPath) {
    const absPath = path.join(rootDir, relPath);
    const stat = fs.statSync(absPath);
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(absPath).sort();
      for (const entry of entries) {
        walk(path.posix.join(relPath, entry));
      }
    } else if (stat.isFile()) {
      files.push(relPath);
    }
  }

  for (const entry of INCLUDE_ENTRIES) {
    const abs = path.join(rootDir, entry);
    if (fs.existsSync(abs)) {
      walk(entry);
    }
  }
  return files;
}

function buildZipBuffer(rootDir, relFiles) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const relPath of relFiles) {
    const data = fs.readFileSync(path.join(rootDir, relPath));
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const nameBuf = Buffer.from(relPath, "utf8");
    const crc = crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x0021, 12); // mod date (1980-01-01)
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12); // mod time
    centralHeader.writeUInt16LE(0x0021, 14); // mod date (1980-01-01)
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(relFiles.length, 8);
  endRecord.writeUInt16LE(relFiles.length, 10);
  endRecord.writeUInt32LE(centralSize, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, endRecord]);
}

function packExtension(options = {}) {
  const rootDir = options.rootDir || path.join(__dirname, "..");
  const manifest = JSON.parse(
    fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"),
  );
  const outPath =
    options.outPath ||
    path.join(
      rootDir,
      "dist",
      `truly-dark-extension-${manifest.version}.xpi`,
    );

  const files = collectFiles(rootDir);
  const zipBuffer = buildZipBuffer(rootDir, files);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, zipBuffer);
  return { outPath, files, bytes: zipBuffer.length };
}

if (require.main === module) {
  const result = packExtension();
  console.log(
    `Packed ${result.files.length} files (${result.bytes} bytes) -> ${result.outPath}`,
  );
}

module.exports = { packExtension };
