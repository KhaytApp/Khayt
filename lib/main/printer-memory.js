'use strict';
/**
 * What the polls remember about each printer, kept to the printer they asked.
 *
 * The status cache goes by the record's id. A record given another address or turned into another
 * printer kept the old one's memory: idle A, then idle B, read as "nothing has changed", so a
 * "Bed is clear" said of A let a phone start a print on B. `before` drops that memory (the finished
 * prints stay: they are the shop's figures) whenever the machine asked is not the one asked last.
 */
const { machineIdentity, sameMachine } = require('../machine-edit.js');

/** `cache()` is the live status cache ({ id: entry }). */
function createPrinterMemory(cache) {
  const asked = new Map();   // id → the identity its entry was read from

  /** The entry to merge this machine's next answer into. */
  function before(machine) {
    const id = String(machine.id);
    const now = machineIdentity(machine);
    const was = asked.get(id);
    if (was && !sameMachine(was, now)) {
      const { completions, lastCompleted } = cache()[machine.id] || {};
      if (lastCompleted) cache()[machine.id] = { completions, lastCompleted };
      else delete cache()[machine.id];
      asked.set(id, now);
    } else {
      // A serial once known stays known: a later record without it is still held to it.
      asked.set(id, { ...now, serial: now.serial || (was && was.serial) || '', mac: now.mac || (was && was.mac) || '' });
    }
    return cache()[machine.id];
  }

  /** The same for a question that must change nothing (Test connection): the entry, or undefined. */
  function peek(machine) {
    const was = asked.get(String(machine.id));
    return was && !sameMachine(was, machineIdentity(machine)) ? undefined : cache()[machine.id];
  }
  return { before, peek };
}

module.exports = { createPrinterMemory };
