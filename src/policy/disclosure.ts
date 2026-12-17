import { createHmac, randomBytes } from 'node:crypto';
import { RedactionManager, RedactionPatterns } from '../classes/RedactionManager.js';
import type { Connections, ConnectionRecord } from '../management/connections.js';
import type { Store } from '../storage/stores.js';
import type { FieldRedactionRule } from '../types/index.js';
import type { QueryRequest } from './evaluate.js';
import { glob, tokenize, type Adapter } from './objects.js';
import { liveReveals } from './reveal.js';
import { hasRevealChallenge, type Controller } from './session.js';

export type Rule = { pattern: string } & (
  | { action: 'remove' | 'mask' | 'partial' | 'pseudonym' }
  | { action: 'last'; count: number }
  | { action: 'replace'; text: string }
);
export interface RedactionProfile {
  id: string;
  name: string;
  revision: number;
  /** null means unrestricted. Strict starts with an empty list. */
  allow: string[] | null;
  rules: Rule[];
}

const secrets = [
  '*password*',
  '*passwd*',
  '*pwd*',
  '*secret*',
  '*token*',
  '*api*key*',
  '*private*key*',
  '*credential*',
  '*passphrase*',
  '*authorization*',
];
const personal = [
  ...secrets,
  '*email*',
  '*e_mail*',
  '*phone*',
  '*mobile*',
  '*ssn*',
  '*address*',
  '*birth*',
  '*name*',
  '*iban*',
  '*card*',
];
function template(id: string, name: string, patterns: string[]): RedactionProfile {
  return {
    id,
    name,
    revision: 0,
    allow: id === 'strict' ? [] : null,
    rules: patterns.map((pattern) => ({ pattern, action: 'mask' })),
  };
}
const templates = [
  template('none', 'None', []),
  template('secrets', 'Secrets', secrets),
  template('personal', 'Personal data', personal),
  template('strict', 'Strict', []),
];
export const templateIds = templates.map((p) => p.id);
function text(value: string) {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    !!value.trim() &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  );
}
/** Validate custom profiles before storing or enforcing any rule. */
export function validRedaction(p: RedactionProfile) {
  return (
    !!p &&
    text(p.name) &&
    typeof p.id === 'string' &&
    /^[-\w]{1,128}$/.test(p.id) &&
    Number.isSafeInteger(p.revision) &&
    p.revision >= 0 &&
    (p.allow === null ||
      (Array.isArray(p.allow) &&
        p.allow.length <= 100 &&
        p.allow.every((s) => text(s) && /^[a-zA-Z_]\w*$/.test(s)))) &&
    Array.isArray(p.rules) &&
    p.rules.length <= 100 &&
    p.rules.every(
      (r) =>
        r &&
        text(r.pattern) &&
        (r.action === 'last'
          ? Number.isSafeInteger(r.count) && r.count > 0 && r.count <= 16
          : r.action === 'replace'
            ? text(r.text)
            : ['remove', 'partial', 'mask', 'pseudonym'].includes(r.action))
    )
  );
}
/** Resolve a connection reference and refuse a missing profile. */
export function loadRedaction(store: Store, id = 'secrets') {
  const builtIn = templates.find((p) => p.id === id);
  if (builtIn) return structuredClone(builtIn);
  const p = store.get<RedactionProfile>('redaction:' + id);
  if (!p || p.id !== id || !p.revision || !validRedaction(p))
    throw Error('Invalid redaction profile');
  return p;
}

export interface PublicResult {
  rows: Record<string, unknown>[];
  transformed: { label: string; action: Rule['action'] | 'legacy' }[];
}
export interface DisclosureContext {
  revision?: number;
  sql?: string;
  columns?: readonly { label: string; sources: readonly string[] }[];
  /** Only the live service inspector supplies these. Never serialize them into a public result. */
  origin?: AbortSignal;
  live?: (key: string) => void;
}

/** A conservative SQL projection. Never fall back to raw SQL when dialect parsing fails. */
export function sanitizeSql(sql: string, adapter: Adapter): string | null {
  try {
    const tokens = tokenize(sql, adapter);
    if (!/^(SELECT|WITH|INSERT|DELETE|UPDATE|CREATE|ALTER|DROP|TRUNCATE)$/i.test(tokens[0]))
      return null;
    if (tokens.some((t) => /^["`[]/.test(t))) return null;
    // Reject dialect-specific numeric forms and ambiguous adjacent tokens.
    if (/\d[a-z_]/i.test(sql.replace(/'(?:''|[^'\\])*'/g, '?'))) return null;
    const shown = tokens.map((t) => (/^('|\d|\?|\$|@|TRUE$|FALSE$|NULL$)/i.test(t) ? '?' : t));
    // Keep the statement's own spacing and lines. Anything else between two tokens, such as a
    // comment, becomes one space: it can hold a value.
    let out = '';
    let at = 0;
    for (let i = 0; i < tokens.length; i++) {
      const found = sql.indexOf(tokens[i], at);
      if (found < 0) return shown.join(' ');
      const gap = sql.slice(at, found);
      if (i > 0) out += /^\s*$/.test(gap) ? gap : ' ';
      out += shown[i];
      at = found + tokens[i].length;
    }
    return out;
  } catch {
    return null;
  }
}
/** Omit all bind values regardless of the result profile. */
export function publicStatement(statement: QueryRequest['statements'][number], adapter: Adapter) {
  return { sql: sanitizeSql(statement.sql, adapter), parameterCount: statement.parameters.length };
}

type Match = Rule | { action: 'legacy'; rule: FieldRedactionRule };
const mask: Rule = { pattern: '*', action: 'mask' };
const remove: Rule = { pattern: '*', action: 'remove' };
const fold = (s: string) => s.normalize('NFKC').toLowerCase();
function matcher(profile: RedactionProfile, legacy?: RedactionManager) {
  return (name: string): Match | undefined => {
    if (profile.allow !== null && !profile.allow.includes(name)) return remove;
    const match = profile.rules.find((rule) => glob(fold(rule.pattern), fold(name)));
    const prior = legacy?.shouldRedactField(name);
    if (!prior || match?.action === 'remove') return match;
    // Never let a weaker second transform disclose part of a legacy-protected value.
    return match ? mask : { action: 'legacy', rule: prior };
  };
}

function transform(
  value: unknown,
  rule: Match,
  key: Buffer,
  id: string,
  legacy?: RedactionManager
) {
  if (value === null || value === undefined) return null;
  const hidden = '[REDACTED]';
  if (rule.action === 'replace') return rule.text;
  if (rule.action === 'mask' || typeof value === 'object') return hidden;
  const raw = String(value);
  switch (rule.action) {
    case 'partial':
      return RedactionPatterns.partialMaskGeneric(raw);
    case 'last': {
      const chars = Array.from(raw);
      return chars.length <= rule.count ? hidden : '***' + chars.slice(-rule.count).join('');
    }
    case 'pseudonym':
      return createHmac('sha256', key)
        .update(JSON.stringify([id, typeof value, raw]))
        .digest('hex')
        .slice(0, 32);
    case 'legacy':
      return legacy!.applyRedaction(value, rule.rule);
    default:
      return hidden;
  }
}
function identifier(token: string) {
  return /^["`[]/.test(token) ? token.slice(1, -1) : token;
}

/**
 * Only infer direct lineage for simple SELECT lists. Unknown expressions must never
 * turn an explicitly protected source into a clear alias. Driver metadata is additive.
 */
function lineage(
  context: DisclosureContext,
  adapter: Adapter,
  match: ReturnType<typeof matcher>,
  strict: boolean
) {
  const sources = new Map<string, string[]>();
  const add = (label: string, values: readonly string[]) => {
    const key = fold(label);
    sources.set(key, [...(sources.get(key) ?? []), ...values]);
  };
  for (const column of context.columns ?? []) add(column.label, column.sources);
  let uncertain = false;
  if (context.sql) {
    try {
      const tokens = tokenize(context.sql, adapter);
      const select = tokens[0].toUpperCase() === 'SELECT';
      const opaque = !select || tokens.slice(1).some((t) => t.toUpperCase() === 'SELECT');
      const from = tokens.findIndex((t) => t.toUpperCase() === 'FROM');
      if (opaque) uncertain = strict || tokens.some((t) => match(identifier(t)));
      else {
        const list = tokens.slice(1, from < 0 ? undefined : from);
        if (/^(DISTINCT|ALL)$/i.test(list[0])) list.shift();
        let depth = 0,
          start = 0;
        for (let i = 0; i <= list.length; i++) {
          if (list[i] === '(') depth++;
          if (list[i] === ')') depth--;
          if (i !== list.length && (depth || list[i] !== ',')) continue;
          const part = list.slice(start, i);
          start = i + 1;
          const alias =
            part.length >= 2 &&
            /^([a-z_]\w*|["`[].*)$/i.test(part.at(-1)!) &&
            /^(AS$|\)|[a-z_]|["`[])/i.test(part.at(-2)!)
              ? identifier(part.pop()!)
              : undefined;
          if (part.at(-1)?.toUpperCase() === 'AS') part.pop();
          const source = identifier(part.at(-1) ?? '');
          const direct =
            (part.length === 1 || (part.length === 3 && part[1] === '.')) &&
            /^[a-z_]\w*$/i.test(source);
          if (direct) add(alias ?? source, [source]);
          else if (source !== '*' || alias) {
            if (alias) add(alias, strict ? [''] : part.map(identifier));
            else if (strict || part.some((t) => match(identifier(t)))) uncertain = true;
          }
        }
      }
    } catch {
      uncertain = true;
    }
  }
  return (label: string) => {
    const direct = match(label);
    if (direct?.action === 'remove') return direct;
    if (uncertain) return strict ? remove : mask;
    const refs = sources.get(fold(label));
    const inherited = refs?.filter((name) => name !== label).map(match);
    if (inherited?.some((rule) => rule?.action === 'remove')) return remove;
    if (inherited?.some(Boolean)) return strict ? remove : mask;
    return direct;
  };
}

// A JSON or composite cell can contain protected fields even if its own label is public.
// Do not expose a partial object or traverse unbounded nesting.
function protectedChild(value: unknown, match: ReturnType<typeof matcher>, depth = 0): boolean {
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return false;
  if (depth >= 12) return true;
  if (Array.isArray(value)) return value.some((item) => protectedChild(item, match, depth + 1));
  return Object.entries(value).some(
    ([label, item]) => match(label) || protectedChild(item, match, depth + 1)
  );
}

type Capture = ReturnType<ReturnType<typeof liveReveals>['capture']>;
function project(
  rows: unknown[],
  profile: RedactionProfile,
  key: Buffer,
  id: string,
  context: DisclosureContext,
  adapter: Adapter,
  options: { legacy?: RedactionManager; capture?: Capture; previewNames?: Map<string, string> }
): PublicResult {
  const { legacy, capture, previewNames } = options;
  const labels = new Map<string, { name: string; rule?: Match }>();
  const active = !!legacy || !!profile.rules.length || profile.allow !== null;
  const match = matcher(profile, legacy);
  const ruleFor = lineage(active ? context : {}, adapter, match, profile.allow !== null);
  const marks = new Map<string, Match['action']>();
  const visible = rows.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Invalid result row');
    const output: Record<string, unknown> = Object.create(null);
    for (const [label, value] of Object.entries(row)) {
      let column = labels.get(label);
      if (!column) {
        const safe = /^[\p{L}_][\p{L}\p{N}_ ]{0,127}$/u.test(label);
        column = { name: safe ? label : '#' + (labels.size + 1), rule: ruleFor(label) };
        labels.set(label, column);
        previewNames?.set(label, column.name);
      }
      const { name } = column;
      const rule = column.rule ?? (active && protectedChild(value, match) ? mask : undefined);
      if (rule) {
        marks.set(name, rule.action);
        capture?.add(index, name, value);
        if (rule.action !== 'remove') output[name] = transform(value, rule, key, id, legacy);
      } else output[name] = structuredClone(value);
    }
    return output;
  });
  capture?.finish();
  return {
    rows: visible,
    transformed: Array.from(marks, ([label, action]) => ({ label, action })),
  };
}
function legacyManager(row: ConnectionRecord) {
  const config = row.config.redaction;
  return config?.enabled ? new RedactionManager(config, true) : undefined;
}

/** One instance per service. The pseudonym key never leaves the owner or survives restart. */
export function createDisclosure(store: Store, connections: Connections) {
  const key = randomBytes(32);
  const reveals = liveReveals(store, connections);
  let closed = false;
  function current(id: string, revision?: number) {
    if (closed) throw Error('Service closed');
    const row = connections.execution(id);
    if (revision !== undefined && row.revision !== revision) throw Error('Stale connection');
    return row;
  }
  function protectResult(
    id: string,
    rows: unknown[],
    context: DisclosureContext = {}
  ): PublicResult {
    const row = current(id, context.revision);
    const type = row.config.type;
    const adapter = type === 'postgres' ? 'postgresql' : type === 'sqlserver' ? 'mssql' : type;
    const capture =
      context.origin && context.live && context.revision !== undefined
        ? reveals.capture(row, context.origin, context.live)
        : undefined;
    return project(rows, loadRedaction(store, row.redactionId), key, id, context, adapter, {
      legacy: legacyManager(row),
      capture,
    });
  }
  function approval(request: QueryRequest): 'ordinary' | 'reveal' | 'deny' {
    const row = current(request.target.id, request.target.revision);
    const profile = loadRedaction(store, row.redactionId);
    const legacy = legacyManager(row);
    if (!legacy && !profile.rules.length && profile.allow === null) return 'ordinary';
    const match = matcher(profile, legacy);
    const masked =
      profile.allow !== null ||
      Object.keys(request.options).some((name) => match(name)) ||
      request.statements.some(({ sql }) => {
        try {
          return tokenize(sql, request.target.adapter).some((token) => match(identifier(token)));
        } catch {
          return true;
        }
      });
    if (!masked) return 'ordinary';
    return row.allowReveal && hasRevealChallenge(store) ? 'reveal' : 'deny';
  }
  // The pending queue passes a lookup so abandoned challenges keep no SQL after cancellation.
  function prepareInput(
    source: QueryRequest | (() => QueryRequest),
    reviewInput: (signal: AbortSignal) => unknown
  ): ReturnType<Controller['prepare']> {
    const currentInput = () => (typeof source === 'function' ? source() : source);
    const request = currentInput();
    if (approval(request) !== 'reveal') throw Error('Input reveal unavailable');
    return {
      action: 'reveal',
      review: [
        'Inspect masked input once',
        request.target.name,
        'Approval is a separate decision.',
      ],
      run(signal) {
        signal.throwIfAborted();
        if (approval(currentInput()) !== 'reveal') throw Error('Input reveal unavailable');
        return reviewInput(signal);
      },
    };
  }
  return {
    protectResult,
    columnAction(id: string, revision: number) {
      const row = current(id, revision);
      const match = matcher(loadRedaction(store, row.redactionId), legacyManager(row));
      return (column: string) => match(column)?.action;
    },
    approval,
    prepareInput,
    preview(profile: RedactionProfile, rows: unknown[]) {
      if (!validRedaction(profile)) throw Error('Invalid rules');
      // Original labels can include SQL literals. Only synthetic previews receive this mapping.
      const names = new Map<string, string>();
      const result = project(rows, profile, key, 'preview', {}, 'sqlite', { previewNames: names });
      return { ...result, names };
    },
    attach: reveals.attach,
    clear: reveals.clear,
    forget: reveals.forget,
    available: reveals.available,
    prepareReveal: reveals.prepare,
    close() {
      closed = true;
      reveals.close();
      key.fill(0);
    },
  };
}
