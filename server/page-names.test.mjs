// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageNameProblem } from '../homepage/src/components/studio/geometry.mjs';
import { BoardError, validatePages } from './board.mjs';

const existing = [{ id: 'home', name: 'Home' }, { id: 'media', name: 'Été' }];
const cases = [
  ['Network', true],
  ['  Network  ', true],
  ['Homes', true],
  ['x'.repeat(40), true],
  [` ${'x'.repeat(40)} `, true],
  ['x'.repeat(41), false],
  ['', false],
  ['   ', false],
  ['Net\u0000work', false],
  ['Net\u001fwork', false],
  ['Net\u007fwork', false],
  ['Net\twork', false],
  ['Home', false],
  ['hOME', false],
  [' home ', false],
  ['éTÉ', false],
];

for (const [name, accepted] of cases)
  test(`the editor and the controller both ${accepted ? 'accept' : 'refuse'} the page name ${JSON.stringify(name)}`, () => {
    assert.equal(pageNameProblem({ pages: existing }, name, 'new') === null, accepted);
    const save = () => validatePages([...existing, { id: 'new', name }]);
    if (accepted) assert.equal(save().at(-1).name, name.trim());
    else assert.throws(save, BoardError);
  });
