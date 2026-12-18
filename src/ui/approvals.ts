import type { Parameter, QueryRequest } from '../policy/evaluate.js';
import { tokenize, type Adapter } from '../policy/objects.js';

export interface PendingApproval {
  id: string;
  deadline: number;
  /** What waits, such as `DELETE on shop`. Never SQL or parameters. */
  title: string;
  client: string;
}
export interface ReviewPage {
  token: string;
  lines: string[];
  index: number;
  count: number;
  expires: number;
}

// Escape controls and non-ASCII UTF-16 units, so bidi, combining marks, zero-width and
// double-width glyphs cannot obscure a decision. A literal backslash is doubled, which keeps
// an escape apart from the same characters typed in the input.
function escaped(text: string) {
  return JSON.stringify(text)
    .slice(1, -1)
    .replaceAll('\\"', '"')
    .replace(/[^ -~]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
/** Text keeps its quotes, so the value 2 and the text "2" look different. */
function exact(value: Parameter) {
  if (Object.is(value, -0)) return '-0';
  return typeof value === 'string' ? '"' + escaped(value) + '"' : String(value);
}

/** The verb as the policy read it. A pattern over the raw SQL would see other comments than the policy. */
function verb(sql: string, adapter: Adapter) {
  try {
    const [first = ''] = tokenize(sql, adapter);
    return /^[a-z]{1,12}$/i.test(first) ? first.toUpperCase() : 'SQL';
  } catch {
    return 'SQL';
  }
}
/** The verb of each statement and the connection. The only part of a request a popup shows. */
export function approvalTitle({ target, statements }: Pick<QueryRequest, 'target' | 'statements'>) {
  const verbs = statements.map(({ sql }) => verb(sql, target.adapter as Adapter));
  return (
    Array.from(new Set(verbs)).join(', ') +
    (statements.length > 1 ? ' (' + statements.length + ' statements)' : '') +
    ' on ' +
    target.name
  );
}

/**
 * Only for the local protected viewer. Every rendered unit is a single ASCII cell.
 * SQL keeps its line breaks behind a `|`, and a line that had to wrap continues behind a `:`.
 * Reviewed input therefore never starts a line, and cannot pass for one of the labels.
 */
export function approvalLines(id: string, request: QueryRequest, width: number) {
  const { target, profile, client, session, statements, options, path } = request;
  const result: string[] = [];
  function add(prefix: string, text: string, rest = '  : ') {
    const first = width - prefix.length;
    result.push(prefix + text.slice(0, first));
    const room = width - rest.length;
    for (let i = first; i < text.length; i += room) result.push(rest + text.slice(i, i + room));
  }
  const field = (label: string, value: string) => add(label.padEnd(12), value);
  add('', escaped(approvalTitle(request)) + ' (' + target.adapter + ')');
  statements.forEach(({ sql, parameters }, i) => {
    result.push('');
    if (statements.length > 1) result.push('Statement ' + (i + 1) + ' of ' + statements.length);
    for (const line of sql.split('\n')) add('  | ', escaped(line));
    if (parameters.length) result.push('');
    parameters.forEach((value, j) => add('  Parameter ' + (j + 1) + '  ', exact(value)));
  });
  result.push('');
  field('Client', escaped(client));
  field('Session', escaped(session));
  field(
    'Policy',
    escaped(profile.name) + ' requires approval for this ' + path + ', revision ' + profile.revision
  );
  for (const [key, value] of Object.entries(options))
    field('Option', escaped(key) + ' = ' + exact(value));
  field('Connection', escaped(target.id) + ', revision ' + target.revision);
  field('Request', id);
  return result;
}
