import { expect, it } from 'vitest';
import { deviceFields, isMain, mainFirst, startWith, withStar } from '../src/lib/fields';

const schema = [{ key: 'a', type: 'number' }, { key: 'Inside_Temp', label: 'Inside', type: 'number', main: true }, { key: 'c', type: 'number' }];
const device = { meta: { dataSchema: { fields: schema } } };

it('puts main measurements first and keeps the rest in order', () => {
  const fields = deviceFields(device, { z: 1, a: 1, insideTemp: 2, c: 3 });
  expect(fields.map(f => f.key)).toEqual(['insideTemp', 'z', 'a', 'c']);
  expect(fields.map(f => !!f.main)).toEqual([true, false, false, false]);
  expect(startWith(fields)).toEqual(['insideTemp']);
  expect(startWith(deviceFields({}, { x: 1, y: 2 }))).toEqual(['x']); // nothing starred: as before
  expect(startWith([])).toEqual([]);
  expect(mainFirst(['a', 'c'], undefined)).toEqual(['a', 'c']);
});
it('keeps the strength and peak of a starred fast signal beside it', () => {
  const d = { waves: { ax: 3200, ay: 3200 }, meta: { dataSchema: { fields: [{ key: 'ay', main: true }] } } };
  const fields = deviceFields(d, { ax_rms: 1, ay_peak: 1, ay_rms: 1, ax_peak: 1 });
  expect(fields.map(f => f.key)).toEqual(['ay', 'ay_rms', 'ay_peak', 'ax', 'ax_rms', 'ax_peak']);
  expect(startWith(fields)).toEqual(['ay']);
});
it('stars and unstars without touching anything else', () => {
  const on = withStar(schema, 'c', true); expect(isMain(on, 'c')).toBe(true); expect(on).toHaveLength(3);
  expect(withStar(on, 'c', false)).toEqual(schema);
  expect(isMain(withStar(schema, 'insideTemp', false), 'Inside_Temp')).toBe(false); // however the device spells it
  expect(withStar([], 'new', true)).toEqual([{ key: 'new', label: '', type: 'number', unit: '', main: true }]);
  expect(withStar([], 'new', false)).toEqual([]);
});
