'use strict';
/* The prints' pictures (D7 step 2, C2c): lib/print-photos.js against the Mac's PrintPhotos.
 * `pass` and `settled` are held to vectors made by a standalone build of the Mac's own code
 * (test/fixtures/print-photos-vectors.json); `jobs` runs on plans from lib/linked-regroup.js,
 * which C1 holds to the Mac. */
const test = require('node:test');
const assert = require('node:assert');
const PP = require('../lib/print-photos.js');
const RG = require('../lib/linked-regroup.js');
const V = require('./fixtures/print-photos-vectors.json');

const MB = 1024 * 1024;

for (const c of V.pass) {
  test(`pass: ${c.name}`, () => {
    const size = (p) => c.sizes[p] || 0;
    const steps = PP.pass(c.jobs, new Set(c.covered), new Set(c.live), new Set(c.photoless), new Set(c.indexed),
      c.limit == null ? undefined : c.limit, (cands) => PP.pick(cands, size));
    assert.deepEqual(steps, c.expect.steps);
    assert.deepEqual(PP.settled(steps, new Set(c.notWorn)), c.expect.settled);
  });
}

test('the Mac\'s limits: 8 MB a picture, 40 a pass', () => {
  assert.equal(PP.MAX_BYTES, 8 * MB);
  assert.equal(PP.PER_PASS, 40);
  assert.equal(PP.pick(['a', 'b'], (p) => ({ a: 8 * MB, b: 1 }[p])), 'a', 'exactly 8 MB is taken');
  assert.equal(PP.pick(['a'], () => 8 * MB + 1), null);
  assert.equal(PP.pick(['a'], () => 0), null, 'a size not known is not fetched');
  assert.equal(PP.pick([], () => 1), null);
});

test('looked at: read from settings.printLibrary.printPhotos, added to in order, once each, never in place', () => {
  const settings = { theme: 'dark', printLibrary: { mirror: '/m', printPhotos: ['/a', 7, '/b'] } };
  const before = JSON.stringify(settings);
  assert.deepEqual([...PP.looked(settings)], ['/a', '/b']);
  const next = PP.markLooked(settings, ['/b', '/c', '/c', '/d']);
  assert.deepEqual(next.printLibrary.printPhotos, ['/a', 7, '/b', '/c', '/d']);
  assert.equal(next.printLibrary.mirror, '/m');
  assert.equal(next.theme, 'dark');
  assert.equal(JSON.stringify(settings), before);
  assert.equal(PP.markLooked(settings, []), settings, 'nothing to add: the same settings');
  assert.deepEqual(PP.markLooked(undefined, ['/x']), { printLibrary: { printPhotos: ['/x'] } });
  assert.deepEqual([...PP.looked(null)], []);
});

test('paths as this computer writes them', () => {
  assert.equal(PP.at('/Users/shop/Prints/', 'Dragon/a.jpg', 'mac'), '/Users/shop/Prints/Dragon/a.jpg');
  assert.equal(PP.at('/Users/shop/./Prints', 'Dragon', 'linux'), '/Users/shop/Prints/Dragon');
  assert.equal(PP.at('C:\\Prints\\', 'Dragon/a.jpg', 'win'), 'C:\\Prints\\Dragon\\a.jpg');
  assert.equal(PP.at('C:/Prints', 'Dragon', 'win'), 'C:\\Prints\\Dragon');
  assert.equal(PP.at('C:\\', 'a.jpg', 'win'), 'C:\\a.jpg');
});

const WALK = {
  models: ['Dragon/body.stl', 'Dragon/head.stl', 'Vase/vase.stl', 'Robot/STL/arm.stl', 'Robot/STL/leg.stl', 'cup.stl', 'bowl.stl', 'Bare/bare.stl'],
  images: ['Dragon/Images/render.jpg', 'Dragon/head.jpg', 'Vase/vase.png', 'Robot/robot.jpg', 'Robot/STL/arm.jpg', 'cup.jpg'],
  births: {},
};
const plan = () => RG.sortedPlan(WALK, {}, { root: '/Users/shop/Prints', platform: 'mac' });
const R = '/Users/shop/Prints/';

test('jobs: each print with a picture, its group (null for one model), its pictures best first, its models\' own', () => {
  const jobs = PP.jobs([{ root: '/Users/shop/Prints', platform: 'mac', plan: plan() }], new Set());
  assert.deepEqual(jobs, [
    { print: R + 'Dragon', group: 'Dragon', candidates: [R + 'Dragon/Images/render.jpg', R + 'Dragon/head.jpg'],
      modelPictures: { [R + 'Dragon/head.stl']: R + 'Dragon/head.jpg' }, only: null },
    { print: R + 'Robot', group: 'Robot', candidates: [R + 'Robot/robot.jpg', R + 'Robot/STL/arm.jpg'],
      modelPictures: { [R + 'Robot/STL/arm.stl']: R + 'Robot/STL/arm.jpg' }, only: null },
    { print: R + 'Vase', group: null, candidates: [R + 'Vase/vase.png'],
      modelPictures: { [R + 'Vase/vase.stl']: R + 'Vase/vase.png' }, only: R + 'Vase/vase.stl' },
    { print: R + 'cup.stl#photo', group: null, candidates: [R + 'cup.jpg'], modelPictures: {}, only: R + 'cup.stl' },
  ]);
  assert.ok(!jobs.some((j) => j.print === R + 'Bare'), 'a print with no picture is not a job (and so not remembered)');
});

test('jobs: a print looked at is skipped, and the limit stops the list', () => {
  const list = [{ root: '/Users/shop/Prints', platform: 'mac', plan: plan() }];
  assert.deepEqual(PP.jobs(list, new Set([R + 'Dragon', R + 'cup.stl#photo'])).map((j) => j.print), [R + 'Robot', R + 'Vase']);
  assert.deepEqual(PP.jobs(list, new Set(), 2).map((j) => j.print), [R + 'Dragon', R + 'Robot']);
  assert.deepEqual(PP.jobs([], new Set()), []);
});

test('jobs: a loose print\'s own pictures are the ones the loose sort matched to its models', () => {
  const p = plan();
  p.placed['tea.stl'] = { group: null, title: 'tea', collection: null, print: '#loose/Tea' };
  p.loose['#loose/Tea'] = { name: 'Tea', members: ['tea.stl'], pictures: ['tea.png'] };
  p.looseOwn = { 'tea.stl': 'tea.png', 'other.stl': 'other.png' };
  const j = PP.jobs([{ root: '/Users/shop/Prints', platform: 'mac', plan: p }], new Set()).find((x) => x.print === R + '#loose/Tea');
  assert.deepEqual(j, { print: R + '#loose/Tea', group: null, candidates: [R + 'tea.png'],
    modelPictures: { [R + 'tea.stl']: R + 'tea.png' }, only: R + 'tea.stl' });
});
