#!/usr/bin/env node
'use strict';
/**
 * Shared cases for lib/sync.js onlyNoted: two copies of a record that differ in nothing but its version and what
 * Khayt read out of a model's file or Meta reported on a message. Nobody's work, so neither kept as lost nor told.
 * The Mac's are ModelReadings.only and DeliveryReports.only. Each case holds either way round.
 *   node scripts/write-own-notes-vectors.js
 */
const fs = require('fs');
const path = require('path');
const S = require('../lib/sync.js');

const model = (m, parsed) => Object.assign({ id: 'PF-1', name: 'Lantern', rev: 3, updatedAt: '2026-12-01T08:00:00.000Z', contentHash: 'aa', geometryKey: 'g1',
  coloursReader: 2, colors: ['#FF0000'], parsed: Object.assign({ printTimeMins: 60, filamentGrams: 20 }, parsed) }, m);
const read = { photoLookedFor: 'x', coloursReader: 3, colors: [], swapsKnown: true };
const versions = (grams, name) => ({ versions: [{ id: 'v1', name, parsed: { filamentGrams: grams } }] });
const client = (status, line, m) => Object.assign({ id: 'C-1', name: 'Sara', rev: 3,
  commLog: [Object.assign({ text: 'Your order is ready', messageId: 'wamid.1', status, statusAt: '2026-12-24T08:00:00.000Z' }, line)] }, m);
const c = (why, collection, a, b, only) => ({ why, collection, a, b, only });

const cases = [
  c('only the version', 'printFiles', model(), model({ rev: 4, updatedAt: '2026-12-02T08:00:00.000Z' }), true),
  c('what the readers found', 'printFiles', model(read, { platesRead: 2, filamentGrams: 21, slicer: 'Orca' }), model(), true),
  c('every reading there is', 'printFiles', model({ swapCount: 2, geometryReader: 4, coloursUnreadBudget: 5, coloursUnreadFile: 'x' },
    { plateScan: 3, plates: [], filaments: [], triangleCount: 1, volumeMm3: 2, bbox: [1, 1, 1], filamentType: 'PLA', source: 'slicer', exact: true, filamentCost: 4 }), model(), true),
  c('plates read as true, by an older app', 'printFiles', model({}, { platesRead: true }), model({}, { platesRead: 2 }), true),
  c('no parsed at all on one side', 'printFiles', model({ parsed: null }), model(), true),
  c('null and missing are one', 'printFiles', model({ notes: null }), model(), true),
  c('null and missing are one, however deep', 'printFiles', model({ box: { lid: { colour: null } } }), model({ box: { lid: {} } }), true),
  c('and in a version', 'printFiles', model({ versions: [{ id: 'v1', name: 'A', note: null }] }), model({ versions: [{ id: 'v1', name: 'A' }] }), true),
  c('null and missing are one on a customer', 'clients', client('sent', {}, { taxId: null }), client('sent'), true),
  c('and in an address', 'clients', client('sent', {}, { address: { street: 'King Rd', city: null } }), client('sent', {}, { address: { street: 'King Rd' } }), true),
  c('and on a line of the log', 'clients', client('sent', { note: null }), client('sent'), true),
  c('emptied on purpose, against a value', 'clients', client('sent', {}, { phone: '' }), client('sent', {}, { phone: '+966500000000' }), false),
  c('emptied on purpose, against null', 'clients', client('sent', {}, { phone: '' }), client('sent', {}, { phone: null }), false),
  c('emptied on purpose, against missing', 'clients', client('sent', {}, { phone: '' }), client('sent'), false),
  c('emptied on purpose, in an address', 'clients', client('sent', {}, { address: { city: '' } }), client('sent', {}, { address: { city: null } }), false),
  c('emptied on purpose, on a model', 'printFiles', model({ notes: '' }), model(), false),
  c('a place in a list is no missing field', 'clients', client('sent', {}, { tags: ['a', null] }), client('sent', {}, { tags: ['a'] }), false),
  c('a figure in parsed nobody knows', 'printFiles', model({}, { cost: 5 }), model(), false),
  c('a field nobody knows', 'printFiles', model(Object.assign({ aFieldFromNextYear: 1 }, read)), model(), false),
  c('a reading and a new name', 'printFiles', model(Object.assign({}, read, { name: 'Lamp' })), model(), false),
  c('tags', 'printFiles', model({ tags: ['x'] }), model(), false),
  c('the figures repeated in a version', 'printFiles', model(versions(20, 'A')), model(versions(21, 'A')), true),
  c('a version with another name', 'printFiles', model(versions(20, 'A')), model(versions(20, 'B')), false),
  c('another file', 'printFiles', model(Object.assign({}, read, { contentHash: 'bb' })), model(), false),
  c('a file nobody can tell', 'printFiles', model({ contentHash: null, coloursReader: 3 }), model({ contentHash: null }), false),
  c('a file nobody can tell, and only the photo was looked for', 'printFiles', model({ contentHash: null, photoLookedFor: 'x' }), model({ contentHash: null }), true),
  c('another main file under the same content', 'printFiles', model({ sourceFile: 'a.3mf', coloursReader: 3 }), model({ sourceFile: 'a.stl' }), false),
  c('another version chosen', 'printFiles', model({ activeVersionId: 'v1', coloursReader: 3 }), model({ activeVersionId: 'v2' }), false),
  c('a message delivered, then read', 'clients', client('read'), client('sent'), true),
  c('a message that failed', 'clients', client('failed', { errorCode: 131026, errorTitle: 'Undeliverable' }), client('sent'), true),
  c('a line without Meta\'s message id', 'clients', client('read', { messageId: undefined }), client('sent', { messageId: undefined }), false),
  c('a report and a phone number', 'clients', client('read', {}, { phone: '+966500000000' }), client('sent'), false),
  c('a line more in the log', 'clients', client('read', {}, { commLog: [] }), client('sent'), false),
  c('a job, whatever differs', 'printLog', { id: 'J1', rev: 3, name: 'x' }, { id: 'J1', rev: 4, name: 'x' }, false),
  c('a job, and only one copy has the code of its customer link', 'printLog', { id: 'J1', rev: 3, updatedAt: 'x', trackingToken: 'aa' }, { id: 'J1', rev: 4, updatedAt: 'x' }, true),
  c('the code empty on one copy', 'printLog', { id: 'J1', rev: 3, trackingToken: 'aa' }, { id: 'J1', rev: 4, trackingToken: '' }, true),
  c('two different codes', 'printLog', { id: 'J1', rev: 3, trackingToken: 'aa' }, { id: 'J1', rev: 4, trackingToken: 'bb' }, false),
  c('a code and a price', 'printLog', { id: 'J1', rev: 3, trackingToken: 'aa', price: 5 }, { id: 'J1', rev: 4, price: 6 }, false),
  c('a code and a published page', 'printLog', { id: 'J1', rev: 3, trackingToken: 'aa', cloudPublished: true }, { id: 'J1', rev: 4 }, true),
  c('two different codes, one published', 'printLog', { id: 'J1', rev: 3, trackingToken: 'aa', cloudPublished: true }, { id: 'J1', rev: 4, trackingToken: 'bb' }, false),
  c('a spool', 'inventory', { id: 'S1', rev: 3 }, { id: 'S1', rev: 4 }, false),
].map((x) => JSON.parse(JSON.stringify(x)));

const run = (x) => [S.onlyNoted(x.collection, x.a, x.b), S.onlyNoted(x.collection, x.b, x.a)];
module.exports = { run };
if (require.main === module) {
  for (const x of cases) if (run(x).some((r) => r !== x.only)) throw new Error(x.why + ': ' + run(x));
  fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/own-notes-vectors.json'), JSON.stringify({ cases }, null, 1) + '\n');
}
