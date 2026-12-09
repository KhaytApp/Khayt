/**
 * What a converted model keeps of its original (lib/conversion-carry.js).
 * The Mac runs the same module through KhaytEngine
 * (mac/KhaytCore/Tests/KhaytAppTests/ConversionCarryTests.swift).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { carryOver, CARRIED } = require('../lib/conversion-carry.js');

const PHOTO = 'data:image/jpeg;base64,' + 'QUJD'.repeat(16);

function original() {
  return {
    id: 'PF-orig', name: 'Falcon hood', contentHash: 'h-orig', geometryKey: 'g-orig', size: 123456,
    sourceFile: { filename: 'falcon.stl', size: 123456, ext: 'stl' },
    parsed: { grams: 42, printTime: 3600 }, colors: [{ hex: '#ff0000' }], swapCount: 3,
    thumbFile: 'thumb.png', thumbSource: 'embedded', vaultFileId: 'v-orig',
    timesPrinted: 7, lastPrinted: '2026-11-30', printRisk: { analysis: { warp: 1 } },
    stackId: 'S1', stackTop: true, archivedAt: '', supersededBy: null, externalPath: '/Volumes/x/falcon.stl',
    createdAt: 1700000000000, updatedAt: 1700000000000, rev: 9,
    userPhoto: PHOTO, tags: ['helmet', ' cosplay ', 'helmet', ''], group: 'Helmets', folder: 'Helmets',
    category: 'Props', material: 'PLA', favorite: true, testedNotes: '0.2 mm, no supports',
    source: 'Printables', sourceUrl: 'https://example.com/falcon', licence: 'cc-by',
    makerrun: { slug: 'falcon-hood', license: 'CC-BY', creator: 'someone' },
  };
}

function converted() {
  return {
    id: 'PF-new', name: 'Falcon hood → U1', contentHash: 'h-new', size: 999,
    sourceFile: { filename: 'falcon-u1.3mf', size: 999, ext: '3mf' },
    parsed: { grams: 40 }, colors: [], thumbFile: 'new-thumb.png', thumbSource: 'embedded',
    tags: [], userPhoto: null, favorite: false, createdAt: 1800000000000,
  };
}

test('a converted model shows the original\'s photo and tags', () => {
  const { record, carried } = carryOver(original(), converted());
  assert.equal(record.userPhoto, PHOTO);
  assert.deepEqual(record.tags, ['helmet', 'cosplay']);
  assert.ok(carried.includes('userPhoto') && carried.includes('tags'));
});

test('the model details come along: group, category, material, favourite, notes, source, licence', () => {
  const { record } = carryOver(original(), converted());
  assert.equal(record.group, 'Helmets');
  assert.equal(record.folder, 'Helmets');
  assert.equal(record.category, 'Props');
  assert.equal(record.material, 'PLA');
  assert.equal(record.favorite, true);
  assert.equal(record.testedNotes, '0.2 mm, no supports');
  assert.equal(record.source, 'Printables');
  assert.equal(record.sourceUrl, 'https://example.com/falcon');
  assert.equal(record.licence, 'cc-by');
  assert.deepEqual(record.makerrun, { slug: 'falcon-hood', license: 'CC-BY', creator: 'someone' });
});

test('never ids, hashes, sizes, the file, figures, colours, previews, stats, stacks or archive state', () => {
  const c = converted();
  const { record, carried } = carryOver(original(), c);
  for (const key of ['id', 'name', 'contentHash', 'size', 'sourceFile', 'parsed', 'colors', 'thumbFile',
    'thumbSource', 'createdAt']) {
    assert.deepEqual(record[key], c[key], key);
  }
  for (const key of ['geometryKey', 'swapCount', 'vaultFileId', 'timesPrinted', 'lastPrinted', 'printRisk',
    'stackId', 'stackTop', 'archivedAt', 'supersededBy', 'externalPath', 'updatedAt', 'rev']) {
    assert.equal(key in record, false, key);
  }
  for (const key of carried) assert.ok(CARRIED.includes(key), key);
});

test('the converted record\'s own values win; tags are merged, the copy\'s first', () => {
  const c = Object.assign(converted(), {
    userPhoto: 'data:image/png;base64,TkVX', tags: ['u1', 'helmet'], group: 'U1 ready', material: 'PETG',
  });
  const { record, carried } = carryOver(original(), c);
  assert.equal(record.userPhoto, 'data:image/png;base64,TkVX');
  assert.deepEqual(record.tags, ['u1', 'helmet', 'cosplay']);
  assert.equal(record.group, 'U1 ready');
  assert.equal(record.material, 'PETG');
  assert.equal(carried.includes('userPhoto'), false);
  assert.equal(carried.includes('group'), false);
});

test('tags compare without case: each once, the first spelling kept', () => {
  const o = Object.assign(original(), { tags: ['Helmet', 'COSPLAY', 'helmet', 'Star Wars'] });
  const c = Object.assign(converted(), { tags: ['cosplay', 'U1'] });
  const { record } = carryOver(o, c);
  assert.deepEqual(record.tags, ['cosplay', 'U1', 'Helmet', 'Star Wars']);
  // Only differing in case from what the copy has: nothing to carry.
  const same = carryOver(Object.assign(original(), { tags: ['U1', 'COSPLAY'] }), c);
  assert.deepEqual(same.record.tags, ['cosplay', 'U1']);
  assert.equal(same.carried.includes('tags'), false);
});

test('retargeted to another printer: the tested notes stay behind, the rest comes', () => {
  const { record, carried } = carryOver(original(), converted(), { retargeted: true });
  assert.equal('testedNotes' in record, false);
  assert.equal(carried.includes('testedNotes'), false);
  assert.equal(record.userPhoto, PHOTO);
  assert.equal(record.group, 'Helmets');
  // Not retargeted (a Generic 3MF of the same model): they come.
  assert.equal(carryOver(original(), converted(), { retargeted: false }).record.testedNotes, '0.2 mm, no supports');
});

test('a photo that is not an inline picture is not carried', () => {
  for (const bad of ['/Users/x/photo.jpg', 'https://example.com/p.jpg', 'data:text/html;base64,PGI+', 42, null]) {
    const { record } = carryOver(Object.assign(original(), { userPhoto: bad }), converted());
    assert.equal(record.userPhoto, null, String(bad));
  }
});

test('nothing to carry, or not records: the converted record unchanged, inputs untouched', () => {
  const o = original(); const c = converted();
  const before = JSON.stringify([o, c]);
  carryOver(o, c);
  assert.equal(JSON.stringify([o, c]), before);
  assert.deepEqual(carryOver({ id: 'x' }, c), { record: c, carried: [] });
  assert.deepEqual(carryOver(null, c).carried, []);
  assert.equal(carryOver(o, null).record, null);
});
