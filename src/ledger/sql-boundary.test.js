import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCHEMA, TABLE_OWNERS } from './schema.js';

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return full.endsWith('.js') && !full.endsWith('.test.js') ? [full] : [];
  });
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function schemaTables() {
  const tables = [];
  for (const sql of SCHEMA) {
    const match = /CREATE TABLE IF NOT EXISTS (\w+)/.exec(sql);
    if (match) tables.push(match[1]);
  }
  return tables;
}

describe('SQL ownership boundary', () => {
  it('assigns every schema table to exactly one existing module', () => {
    const tables = schemaTables();
    expect(Object.keys(TABLE_OWNERS).sort()).toEqual([...tables].sort());
    for (const [table, owner] of Object.entries(TABLE_OWNERS)) {
      expect(existsSync(owner), `${table} owner ${owner} must exist`).toBe(true);
    }
  });

  it('forbids direct book.sql access across src/ and confines .sql.exec to book.js and schema.js', () => {
    const bookSql = sourceFiles('src').filter(file => /\bbook\.sql\b/.test(stripComments(readFileSync(file, 'utf8'))));
    expect(bookSql).toEqual([]);
    const rawSqlExec = sourceFiles('src')
      .filter(file => !['src/ledger/book.js', 'src/ledger/schema.js'].includes(file))
      .filter(file => /\.sql\.exec\b/.test(stripComments(readFileSync(file, 'utf8'))));
    expect(rawSqlExec).toEqual([]);
  });

  it('confines SQL writes on every table to its single owning module', () => {
    const tables = new Set(Object.keys(TABLE_OWNERS));
    const violations = [];
    for (const file of sourceFiles('src')) {
      if (file === 'src/ledger/schema.js') continue;
      const source = stripComments(readFileSync(file, 'utf8'));
      for (const match of source.matchAll(/\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM)\s+(\w+)/g)) {
        const table = match[1];
        if (!tables.has(table)) continue;
        if (TABLE_OWNERS[table] !== file) violations.push(`${file} writes ${table} (owned by ${TABLE_OWNERS[table]})`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('confines SQL reads of operational state tables to their owning module', () => {
    const stateTables = new Set(Object.entries(TABLE_OWNERS).filter(([, owner]) => owner !== 'src/ledger/book.js').map(([table]) => table));
    const violations = [];
    for (const file of sourceFiles('src')) {
      if (file === 'src/ledger/schema.js') continue;
      const source = stripComments(readFileSync(file, 'utf8'));
      for (const match of source.matchAll(/\b(?:FROM|JOIN)\s+(\w+)/g)) {
        const table = match[1];
        if (!stateTables.has(table)) continue;
        if (TABLE_OWNERS[table] !== file) violations.push(`${file} reads ${table} (owned by ${TABLE_OWNERS[table]})`);
      }
    }
    expect(violations).toEqual([]);
  });
});
