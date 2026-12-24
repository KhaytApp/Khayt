'use strict';
/** What Tabby or Tamara says was captured is what is booked: never what was only authorised. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/bnpl-requests.js');
const V = require('./fixtures/payment-captured-vectors.json');

for (const c of V.cases) {
  test(c.name, () => {
    for (let n = 0; n < c.replies.length; n++) assert.ok(R.plan('check', c.args, c.replies.slice(0, n)).request, 'asks on after ' + n);
    assert.deepEqual(R.plan('check', c.args, c.replies).result, c.result);
  });
}
