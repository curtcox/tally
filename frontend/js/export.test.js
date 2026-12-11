import { expect, it } from 'vitest';
import { collectExport } from './export.js';

it('joins the pages into one document, oldest first, without the cursor', async () => {
  const pages = { null: { account: 'a', as_of_seq: 9, state: { x: 1 }, history: [1, 2], next_cursor: '9.2' }, '9.2': { history: [3], next_cursor: '9.3' }, '9.3': { history: [4], next_cursor: null } };
  expect(await collectExport(async cursor => pages[cursor])).toEqual({ account: 'a', as_of_seq: 9, state: { x: 1 }, history: [1, 2, 3, 4] });
});

it('fails whole rather than giving part of an export', async () => {
  await expect(collectExport(async cursor => { if (cursor) throw new Error('offline'); return { history: [1], next_cursor: '9.1' }; })).rejects.toThrow('offline');
});
