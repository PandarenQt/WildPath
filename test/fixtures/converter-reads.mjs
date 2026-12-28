import assert from "node:assert/strict";
import {validateActionDefinition} from "../../module/helpers/action-definitions.mjs";

/** A synthetic dnd5e document's source, the 16-character id of its name, and its default activity. */
export const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
export const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
export const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, activation: {type: "action", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
export const paddedActivity = (type, data) => activity(type, {_id: `act${type}`.padEnd(16, "0").slice(0, 16), ...data});
/** One that spends a spell slot. */
export const spellActivity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "action", override: false, condition: ""},
  range: {override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
  consumption: {targets: [], spellSlot: true}, duration: {units: "inst", override: false}, ...data});
export const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, [], definition.label);

// Runs a converter read's wording fixtures: each `reads` case must give its `expected`, and each `misses` case must give
// nothing (null or undefined, or `none` when the read's empty answer is another value, such as []). A read ships at
// least one of each, so a regex that grows too wide fails on its negative case. A failure is prefixed with the case's
// `name`, else the start of its text. A read taking more than the text is wrapped: text => read(duration, text).
export function assertReads(read, {reads=[], misses=[], none}={}) {
  assert.ok(reads.length && misses.length, "a read ships at least one positive and one negative fixture");
  const check = (fixture, expected, compare) => {
    try {
      compare(read(fixture.text), expected);
    } catch (error) {
      if (error instanceof Error) error.message = `${fixture.name ?? String(fixture.text).slice(0, 60)}: ${error.message}`;
      throw error;
    }
  };
  for (const fixture of reads) check(fixture, fixture.expected, assert.deepEqual);
  for (const fixture of misses) {
    check(fixture, none, none === undefined ? actual => assert.ok(actual == null, `read ${JSON.stringify(actual)}`) : assert.deepEqual);
  }
}
