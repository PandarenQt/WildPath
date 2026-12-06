import assert from "node:assert/strict";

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
