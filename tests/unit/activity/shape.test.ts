import { queryShape } from '../../../src/activity/shape.js';

test.each([
  [
    'select * from orders o join customers c on c.id = o.customer_id',
    'postgresql',
    'SELECT',
    ['orders', 'customers'],
  ],
  ['SELECT 1', 'postgresql', 'SELECT', []],
  [
    "select * from sales.orders where note = 'from secret'",
    'postgresql',
    'SELECT',
    ['sales.orders'],
  ],
  ['insert into audit_log (a) values (1)', 'mysql', 'INSERT', ['audit_log']],
  ['update `users` set name = ? where id = ?', 'mysql', 'UPDATE', ['users']],
  ['delete from [dbo].[jobs] where id = @param1', 'mssql', 'DELETE', ['dbo.jobs']],
  [
    'with recent as (select * from orders) select * from recent join items on 1=1',
    'postgresql',
    'WITH',
    ['orders', 'items'],
  ],
  ['select * from (select * from t1) x', 'postgresql', 'SELECT', ['t1']],
  ['pragma table_info(users)', 'sqlite', 'PRAGMA', []],
  ['frobnicate the thing', 'postgresql', 'OTHER', []],
  ["select * from a where b = 'unterminated", 'postgresql', 'SELECT', []],
] as const)('%s', (sql, adapter, operation, tables) => {
  expect(queryShape(sql, adapter)).toEqual({ operation, tables });
});

test('never returns more than eight tables, each once', () => {
  const sql = 'select * from ' + Array.from({ length: 12 }, (_, i) => 't' + (i % 10)).join(', ');
  const { tables } = queryShape(sql, 'postgresql');
  expect(tables).toHaveLength(8);
  expect(new Set(tables).size).toBe(8);
});

test('string literals and comments never become table names', () => {
  const { tables } = queryShape(
    "select * from t /* from hidden */ where x = 'join leaked' -- from other",
    'postgresql'
  );
  expect(tables).toEqual(['t']);
});
