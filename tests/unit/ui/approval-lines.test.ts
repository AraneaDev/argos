import { approvalLines, approvalTitle } from '../../../src/ui/approvals.js';
import type { Parameter, QueryRequest } from '../../../src/policy/evaluate.js';

const id = 'c80d4f16-0000-4000-8000-000000000000';
function request(
  statements: { sql: string; parameters?: Parameter[] }[],
  options: Record<string, Parameter> = {}
) {
  return {
    target: { id: 'one', name: 'shop', adapter: 'sqlite', revision: 4 },
    profile: { name: 'Developer', revision: 0 },
    client: 'Claude Code',
    session: 'docs',
    statements: statements.map(({ sql, parameters = [] }) => ({ sql, parameters })),
    options,
    path: statements.length > 1 ? 'batch' : 'query',
  } as unknown as QueryRequest;
}

test('the statement comes first, with its line breaks, then who asks and why', () => {
  const q = request([{ sql: 'DELETE FROM orders\nWHERE id = ?', parameters: [2] }]);
  expect(approvalLines(id, q, 80)).toEqual([
    'DELETE on shop (sqlite)',
    '',
    '  | DELETE FROM orders',
    '  | WHERE id = ?',
    '',
    '  Parameter 1  2',
    '',
    'Client      Claude Code',
    'Session     docs',
    'Policy      Developer requires approval for this query, revision 0',
    'Connection  one, revision 4',
    'Request     ' + id,
  ]);
});

test('input cannot pass for a label, hide behind a glyph or lose a character', () => {
  const sql = 'DELETE FROM a\r\n  Parameter 1  2\nClient      Nobody \u202e\\u202e "x"';
  const lines = approvalLines(id, request([{ sql, parameters: ['2\n', -0, null, true] }]), 34);
  expect(lines.slice(2)).toEqual([
    '  | DELETE FROM a\\r',
    '  |   Parameter 1  2',
    '  | Client      Nobody \\u202e\\\\u20',
    '  : 2e "x"',
    '',
    '  Parameter 1  "2\\n"',
    '  Parameter 2  -0',
    '  Parameter 3  null',
    '  Parameter 4  true',
    ...lines.slice(lines.indexOf('Client      Claude Code') - 1),
  ]);
  expect(lines.every((line) => line.length <= 34 && /^[ -~]*$/.test(line))).toBe(true);
});

test('a batch names each verb once and numbers its statements', () => {
  const q = request([{ sql: ' select 1' }, { sql: 'DELETE FROM a' }, { sql: '/* x */ 1' }], {
    transaction: true,
  });
  expect(approvalTitle(q)).toBe('SELECT, DELETE, SQL (3 statements) on shop');
  const many = ['INSERT', 'UPDATE', 'DELETE', 'SELECT', '-- why\n/* x */ DROP'];
  expect(approvalTitle(request(many.map((sql) => ({ sql }))))).toBe(
    'INSERT, UPDATE, DELETE, SELECT, DROP (5 statements) on shop'
  );
  const lines = approvalLines(id, q, 80);
  expect(lines).toContain('Statement 2 of 3');
  expect(lines).toContain('Option      transaction = true');
});

test('the title uses the verb the policy judged, also behind many comments', () => {
  const title = (sql: string) => approvalTitle(request([{ sql }]));
  expect(title('--\rDELETE FROM\nreadings WHERE id = 1')).toBe('DELETE on shop');
  const start = performance.now();
  expect(title('/**/'.repeat(2400) + '--\rDELETE FROM a')).toBe('DELETE on shop');
  expect(performance.now() - start).toBeLessThan(1000);
  expect(title('/* never closed')).toBe('SQL on shop');
  expect(title('"DELETE" x')).toBe('SQL on shop');
});
