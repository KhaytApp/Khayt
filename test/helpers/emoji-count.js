'use strict';
/**
 * Counts emoji standing in for icons in the Khayt renderer (C2, Figma 298:151): the ones
 * written into markup or strings, not the fallback argument of an icon-helper call such as
 * _kIcoL('alert', '⚠'), which only shows if renderer/icons.js has no glyph by that name
 * (and test/c2-icons.test.js makes sure it always has one).
 *
 * Bed Ready (renderer/bedready/, bedready*.js, bedready.html) has its own icon set and
 * its own lane, and translations are counted where they are shown, not here.
 */
const fs = require('fs');
const path = require('path');

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{23F0}-\u{23FA}\u{231A}\u{231B}]\u{FE0F}?/gu;
const HELPER_FALLBACK = /(?:_\w*Ico\w*|_bi|_emoI)\(\s*'[\w-]+'\s*,\s*'[^']*'/g;
const COMMENT = /^\s*(\/\/|\*|\/\*|<!--)/;

function khaytRendererFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (['locales', 'vendor', 'bedready'].includes(e.name)) continue;
        walk(p);
      } else if (/\.(js|html)$/.test(e.name) && !e.name.startsWith('bedready')) {
        out.push(p);
      }
    }
  };
  walk(path.join(root, 'renderer'));
  return out.sort();
}

/** @returns {Record<string, number>} repo-relative path → raw emoji count (files with none left out) */
function rawEmojiCounts(root) {
  const counts = {};
  for (const file of khaytRendererFiles(root)) {
    let n = 0;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (COMMENT.test(line)) continue;
      n += (line.replace(HELPER_FALLBACK, '').match(EMOJI) || []).length;
    }
    if (n) counts[path.relative(root, file).split(path.sep).join('/')] = n;
  }
  return counts;
}

module.exports = { rawEmojiCounts, khaytRendererFiles };
