import type { Parameter, QueryRequest } from '../policy/evaluate.js';

export interface PendingApproval {
  id: string;
  deadline: number;
}
export interface ReviewPage {
  token: string;
  lines: string[];
  index: number;
  count: number;
  expires: number;
}

// JSON distinguishes literal escapes from controls. Escape non-ASCII UTF-16 units too,
// so bidi, combining marks, zero-width and double-width glyphs cannot obscure a decision.
function exact(value: Parameter) {
  if (Object.is(value, -0)) return '-0';
  return JSON.stringify(value).replace(
    /[^ -~]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  );
}

/** Only for the local protected viewer. Every rendered unit is a single ASCII cell. */
export function approvalLines(id: string, request: QueryRequest, width: number) {
  const { target, profile, client, session, path, statements, options } = request;
  const lines = [
    'Request ' + id,
    'Target ' + exact(target.name) + ' (' + target.adapter + ')',
    'Connection ' + exact(target.id) + ' revision ' + target.revision,
    'Client ' + exact(client) + ' session ' + exact(session),
    'Policy ' +
      exact(profile.name) +
      ' revision ' +
      profile.revision +
      ' requires approval for this ' +
      path,
    'Options (JSON values)',
    ...Object.entries(options).map(([key, value]) => exact(key) + ' = ' + exact(value)),
    ...statements.flatMap(({ sql, parameters }, i) => [
      'SQL ' + (i + 1) + ' of ' + statements.length + ' = ' + exact(sql),
      ...parameters.map((value, j) => 'Parameter ' + (j + 1) + ' = ' + exact(value)),
    ]),
  ];
  const result: string[] = [];
  for (const line of lines) {
    for (let i = 0; i < line.length; i += width) result.push(line.slice(i, i + width));
  }
  return result;
}
