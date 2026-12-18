import type { Port } from './port'
import { approvalItem } from '../shared/model'
import { mod } from './state'
import type { Detail, Overview } from './overview'

/** What a run gave: the value printed, parsed, or why there is none, as the pane says it. */
export type CliAnswer<T> = { ok: true; value: T } | { ok: false; reason: string }

export type CliEnv = { node: string; cli: string; home: string }

/** The service is running but its encrypted storage waits for the passphrase. */
export const LOCKED = 'Storage locked'
/** The helper's exit code for that state (src/cli/helper.ts). It prints nothing. */
const LOCKED_EXIT = 75

/** Why nothing runs when the install's paths are missing or unreadable. */
export const NOT_INSTALLED = 'Argos needs a managed installation. Run argos install-plugin --execute and reload plugins.'

/** argos.env.json's text as the install writes it, or null for anything else. */
function envOf(text: string): CliEnv | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
    const { node, cli, config, home } = raw
    return typeof home === 'string' && home && typeof node === 'string' && typeof cli === 'string' && config === undefined ? { node, cli, home } : null
  } catch {
    return null
  }
}

/** The paths the install wrote, read once a load; a missing or unreadable file says the plugin was not installed by the CLI. */
export function cliEnv(io: Port): Promise<CliAnswer<CliEnv>> {
  if (mod.cli.env !== null) return mod.cli.env
  const read: Promise<CliAnswer<CliEnv>> = Promise.resolve()
    .then(() => io.fs.read(`${io.plugin.root}/hooks/argos.env.json`))
    .then((text: unknown): CliAnswer<CliEnv> => {
      const env = typeof text === 'string' ? envOf(text) : null
      return env === null ? { ok: false, reason: NOT_INSTALLED } : { ok: true, value: env }
    })
    .catch((): CliAnswer<CliEnv> => ({ ok: false, reason: NOT_INSTALLED }))
  mod.cli.env = read
  return read
}

/** Managed installs accept only the safe projection, never arbitrary command arguments. */
export async function readChanges(io: Port, owner: string | null, since: number) {
  const env = await cliEnv(io)
  if (!env.ok || !env.value.home) throw Error(NOT_INSTALLED)
  const { node, cli, home } = env.value
  const args = owner ? [owner, String(since)] : []
  const result = await io.process.run([node, cli, 'pane-helper', 'changes', home, ...args], { timeoutMs: 10000 })
  if (result.exitCode === LOCKED_EXIT) throw Error(LOCKED)
  if (result.exitCode !== 0 || result.isStdoutTruncated) throw Error('Unavailable')
  const { serviceId, sequence, kind, pendingCount, connections, approvals = [] } = JSON.parse(result.stdout)
  const valid = (value: number) => Number.isSafeInteger(value) && value >= 0
  if (typeof serviceId !== 'string' || !serviceId || !valid(sequence) || !valid(pendingCount)) throw Error('Invalid cursor')
  if (!Array.isArray(approvals)) throw Error('Invalid approvals')
  const pending = approvals.map(approvalItem)
  if (kind === 'unchanged' && owner === serviceId && since === sequence) return { serviceId, sequence, pendingCount, pending, items: null }
  if (kind !== 'snapshot' || !Array.isArray(connections)) throw Error('Snapshot required')
  const items = connections.map(({ id, name, revision }) => {
    if (typeof id !== 'string' || typeof name !== 'string' || !valid(revision)) throw Error('Invalid record')
    return { id, name, revision: Number(revision) }
  })
  return { serviceId, sequence, pendingCount, pending, items }
}

const isString = (v: unknown): v is string => typeof v === 'string'
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isFlag = (v: unknown): v is boolean => typeof v === 'boolean'
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Copy one record, or leave it out when it fails its check. */
function keep<T>(copy: (value: unknown) => T) {
  return (value: unknown): T[] => {
    try {
      return [copy(value)]
    } catch {
      return []
    }
  }
}

/** The private tabs' metadata. Every field is checked and copied by name; a record that fails is left out. */
export async function readOverview(io: Port): Promise<Overview> {
  const env = await cliEnv(io)
  if (!env.ok || !env.value.home) throw Error(NOT_INSTALLED)
  const { node, cli, home } = env.value
  const result = await io.process.run([node, cli, 'pane-helper', 'overview', home], { timeoutMs: 10000 })
  if (result.exitCode === LOCKED_EXIT) throw Error(LOCKED)
  if (result.exitCode !== 0 || result.isStdoutTruncated) throw Error('Unavailable')
  const raw: unknown = JSON.parse(result.stdout)
  if (!isRecord(raw)) throw Error('Invalid overview')
  if (raw.strict === true) return { strict: true }
  const { queries, connections, audit } = raw
  if (raw.strict !== false || !Array.isArray(queries) || !Array.isArray(connections) || !Array.isArray(audit)) throw Error('Invalid overview')
  return {
    strict: false,
    queries: queries.flatMap(keep(q => {
      if (!isRecord(q) || !isString(q.key) || !isCount(q.at) || !isString(q.connection) || !isString(q.client) || !isString(q.operation) || !Array.isArray(q.tables) || !q.tables.every(isString) || (q.status !== 'ok' && q.status !== 'failed') || !isCount(q.rowCount) || !isCount(q.elapsedMs) || !isFlag(q.cached) || !isFlag(q.truncated)) throw Error('Invalid query')
      if (q.connectionId !== undefined && !isString(q.connectionId)) throw Error('Invalid query')
      return { key: q.key, at: q.at, connection: q.connection, ...(isString(q.connectionId) ? { connectionId: q.connectionId } : {}), client: q.client, operation: q.operation, tables: [...q.tables], status: q.status, rowCount: q.rowCount, elapsedMs: q.elapsedMs, cached: q.cached, truncated: q.truncated }
    })),
    connections: connections.flatMap(keep(c => {
      if (!isRecord(c) || !isString(c.id) || !isString(c.name) || !(c.lastAt === null || isCount(c.lastAt)) || !isCount(c.total) || !isCount(c.errors)) throw Error('Invalid connection')
      const s = c.schema
      if (s !== null && (!isRecord(s) || !isCount(s.tables) || !isCount(s.views) || !isCount(s.refreshedAt) || !isFlag(s.stale))) throw Error('Invalid schema')
      return { id: c.id, name: c.name, lastAt: c.lastAt, total: c.total, errors: c.errors, schema: s && { tables: s.tables as number, views: s.views as number, refreshedAt: s.refreshedAt as number, stale: s.stale as boolean } }
    })),
    audit: audit.flatMap(keep(e => {
      if (!isRecord(e) || !isString(e.key) || !isString(e.at) || !Number.isFinite(Date.parse(e.at)) || !isString(e.action) || !isString(e.decision) || !(e.connection === undefined || isString(e.connection))) throw Error('Invalid event')
      return { key: e.key, at: e.at, action: e.action, decision: e.decision, ...(e.connection ? { connection: e.connection } : {}) }
    })),
  }
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString)

/** One query's statement and result, or one schema, as `pane-helper detail` prints it. Null when there is nothing to show. */
export async function readDetail(io: Port, request: { kind: 'query'; connection: string; key: string } | { kind: 'schema'; connection: string; table?: string; schema?: string }): Promise<Detail | null> {
  const env = await cliEnv(io)
  if (!env.ok || !env.value.home) throw Error(NOT_INSTALLED)
  const { node, cli, home } = env.value
  const result = await io.process.run([node, cli, 'pane-helper', 'detail', home, JSON.stringify(request)], { timeoutMs: 10000 })
  if (result.exitCode === LOCKED_EXIT) throw Error(LOCKED)
  if (result.exitCode !== 0 || result.isStdoutTruncated) throw Error('Unavailable')
  const raw: unknown = JSON.parse(result.stdout)
  if (!isRecord(raw)) throw Error('Invalid detail')
  if (raw.none === true) return null
  if (raw.strict === true) return { strict: true }
  if (raw.kind === 'query') {
    const { sql, columns, rows, rowCount, latest, transformed } = raw
    if (!(sql === null || isString(sql)) || !strings(columns) || !Array.isArray(rows) || !rows.every(strings) || !isCount(rowCount) || !isFlag(latest) || !strings(transformed)) throw Error('Invalid detail')
    return { kind: 'query', sql, columns: [...columns], rows: rows.map(r => [...(r as string[])]), rowCount, latest, transformed: [...transformed] }
  }
  if (raw.kind === 'schema') {
    const { refreshedAt, stale, tables, table } = raw
    if (!isCount(refreshedAt) || !isFlag(stale) || !Array.isArray(tables)) throw Error('Invalid detail')
    const list = tables.flatMap(keep(t => {
      if (!isRecord(t) || !isString(t.schema) || !isString(t.name) || (t.kind !== 'table' && t.kind !== 'view') || !isCount(t.columns)) throw Error('Invalid table')
      return { schema: t.schema, name: t.name, kind: t.kind === 'view' ? ('view' as const) : ('table' as const), columns: t.columns }
    }))
    let picked: Extract<Detail, { kind: 'schema' }>['table']
    if (table !== undefined) {
      if (!isRecord(table) || !isString(table.schema) || !isString(table.name) || !Array.isArray(table.columns) || !Array.isArray(table.out) || !Array.isArray(table.in)) throw Error('Invalid detail')
      const link = keep(x => {
        if (!isRecord(x) || !isString(x.from) || !isString(x.to)) throw Error('Invalid relation')
        return { from: x.from, to: x.to }
      })
      picked = {
        schema: table.schema,
        name: table.name,
        columns: table.columns.flatMap(keep(c => {
          if (!isRecord(c) || !isString(c.name) || !isString(c.type) || !isFlag(c.nullable) || (c.key !== 'PK' && c.key !== 'FK' && c.key !== '')) throw Error('Invalid column')
          return { name: c.name, type: c.type, nullable: c.nullable, key: c.key }
        })),
        out: table.out.flatMap(link),
        in: table.in.flatMap(link),
      }
    }
    return { kind: 'schema', refreshedAt, stale, tables: list, ...(picked ? { table: picked } : {}) }
  }
  throw Error('Invalid detail')
}

/** The newer version there is, or null. The helper asks for it once a day at most. */
export async function readUpdate(io: Port): Promise<{ version: string; installable: boolean } | null> {
  const env = await cliEnv(io)
  if (!env.ok) return null
  const { node, cli, home } = env.value
  const result = await io.process.run([node, cli, 'pane-helper', 'update', home], { timeoutMs: 10000 })
  if (result.exitCode !== 0 || result.isStdoutTruncated) return null
  const raw: unknown = JSON.parse(result.stdout)
  if (!isRecord(raw) || !isString(raw.version) || !/^\d+\.\d+\.\d+$/.test(raw.version)) return null
  return { version: raw.version, installable: raw.installable === true }
}
