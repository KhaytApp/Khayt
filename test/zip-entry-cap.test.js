'use strict';
/**
 * The most members one zip may list (lib/zip-read.js MAX_ENTRIES): a linked NAS folder can hold a
 * file from anywhere, and a central directory of millions of empty members would be built as
 * millions of objects in the main process. Held to test/fixtures/zip-entry-cap-vectors.json, which
 * the Mac's Zip.swift is held to as well.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Z = require('../lib/zip-read.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'zip-entry-cap-vectors.json'), 'utf8'));

/** A stored zip of `entries` empty members whose end record declares `declared` (zip64 past 65,534). */
function build(entries, declared) {
  const locals = [], central = [];
  let off = 0;
  for (let i = 0; i < entries; i++) {
    const name = Buffer.from(`f${i}.txt`);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, name); central.push(ch, name);
    off += 30 + name.length;
  }
  const cd = Buffer.concat(central);
  const big = declared > 0xFFFE;
  const tail = [];
  if (big) {
    const rec = Buffer.alloc(56);
    rec.writeUInt32LE(0x06064b50, 0); rec.writeBigUInt64LE(44n, 4); rec.writeUInt16LE(45, 12); rec.writeUInt16LE(45, 14);
    rec.writeBigUInt64LE(BigInt(declared), 24); rec.writeBigUInt64LE(BigInt(declared), 32);
    rec.writeBigUInt64LE(BigInt(cd.length), 40); rec.writeBigUInt64LE(BigInt(off), 48);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(off + cd.length), 8); loc.writeUInt32LE(1, 16);
    tail.push(rec, loc);
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(big ? 0xFFFF : declared, 8); eocd.writeUInt16LE(big ? 0xFFFF : declared, 10);
  eocd.writeUInt32LE(big ? 0xFFFFFFFF : cd.length, 12); eocd.writeUInt32LE(big ? 0xFFFFFFFF : off, 16);
  return Buffer.concat([...locals, cd, ...tail, eocd]);
}

test('the cap is the vectors\' cap', () => {
  assert.equal(Z.MAX_ENTRIES, V.maxEntries);
  assert.ok(V.cases.some((c) => c.refused) && V.cases.some((c) => c.entries === V.maxEntries));
});

for (const c of V.cases) {
  test(c.name, () => {
    const zip = build(c.entries, c.declared);
    const listed = Z.listEntries(zip);
    assert.equal(listed.length, c.listed);
    if (c.listed) assert.equal(listed[c.listed - 1].name, `f${c.listed - 1}.txt`);
    // openZip lists the same, so every reader built on it refuses the same archive.
    assert.equal(Z.openZip(zip).entries.length, c.listed);
  });
}

test('refused before the walk: a declared count past the cap costs no member objects', () => {
  // One real member, a declared count of four billion: refusing must not depend on walking them.
  const t0 = process.hrtime.bigint();
  assert.deepEqual(Z.listEntries(build(1, 4000000000)), []);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 200, 'answered at once');
});
