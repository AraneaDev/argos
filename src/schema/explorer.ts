import { createHash } from 'node:crypto';
import type { Connections } from '../management/connections.js';
import type { createDisclosure } from '../policy/disclosure.js';
import type { QueryRequest } from '../policy/evaluate.js';
import { filterObjects } from '../policy/objects.js';
import type { ColumnGroup, Structure } from '../service/catalog.js';
import type { Stores } from '../storage/stores.js';

interface Snapshot {
  identity: string;
  policyRevision: number;
  refreshedAt: number;
  current: Structure;
  failed?: boolean;
  previous?: Structure;
}
type Match = ReturnType<ReturnType<typeof createDisclosure>['columnAction']>;
export interface SchemaView extends Structure {
  refreshedAt: number;
  expiresAt: number;
  stale: boolean;
  redactions: {
    schema: string;
    table: string;
    column: string;
    action: NonNullable<ReturnType<Match>>;
  }[];
  changes: string[];
}

const key = (schema: string, table: string) => JSON.stringify([schema, table]);

// Both halves of the comparison must pass today's projection. Discard a
// whole multi-column object when even one dependency is no longer visible.
function project(q: QueryRequest, source: Structure): Structure {
  const tables = filterObjects(q.profile.objects, q.target.adapter, source.tables);
  const columns = new Map(tables.map((t) => [key(t.schema, t.name), new Set(t.columns)]));
  function visible(group: ColumnGroup) {
    const allowed = columns.get(key(group.schema, group.table));
    return (
      allowed &&
      group.columns.length &&
      group.columns.every((c) => allowed.has(c)) &&
      (!group.included || group.included.every((c) => allowed.has(c)))
    );
  }
  return {
    tables,
    columnInfo: (source.columnInfo ?? []).filter((c) =>
      columns.get(key(c.schema, c.table))?.has(c.column)
    ),
    indexes: source.indexes.filter(visible),
    keys: source.keys.filter(visible),
    relationships: source.relationships.filter((edge) => visible(edge) && visible(edge.references)),
  };
}

function focus(source: Structure, table: unknown): Structure {
  if (!table) return source;
  const matches = (schema: string, name: string) => table === name || table === schema + '.' + name;
  const owned = (g: ColumnGroup) => matches(g.schema, g.table);
  return {
    tables: source.tables.filter((t) => matches(t.schema, t.name)),
    columnInfo: source.columnInfo.filter((c) => matches(c.schema, c.table)),
    indexes: source.indexes.filter(owned),
    keys: source.keys.filter(owned),
    relationships: source.relationships.filter(owned),
  };
}
function group(g: ColumnGroup) {
  return (
    g.schema +
    '.' +
    g.table +
    ' (' +
    g.columns.join(', ') +
    ')' +
    (g.included ? ' INCLUDE (' + g.included.join(', ') + ')' : '')
  );
}
/** Human-readable entries for the private menu and the filtered change summary. */
export function schemaLines(view: Structure, marks: SchemaView['redactions'] = []) {
  const redactions = new Map(
    marks.map((r) => [JSON.stringify([r.schema, r.table, r.column]), r.action])
  );
  const info = new Map(
    view.columnInfo.map((c) => [JSON.stringify([c.schema, c.table, c.column]), c])
  );
  const lines: string[] = [];
  for (const t of view.tables) {
    const name = t.schema + '.' + t.name;
    lines.push(t.kind + ' ' + name);
    for (const c of t.columns) {
      const key = JSON.stringify([t.schema, t.name, c]);
      const action = redactions.get(key);
      const data = info.get(key);
      const details = data
        ? ' · ' + (data.type ?? '') + (data.nullable ? ' nullable' : ' not null')
        : '';
      lines.push('column ' + name + '.' + c + (action ? ' · ' + action : '') + details);
    }
  }
  for (const i of view.indexes)
    lines.push((i.unique ? 'unique ' : '') + 'index ' + i.name + ' · ' + group(i));
  for (const k of view.keys)
    lines.push(k.kind + ' key' + (k.name ? ' ' + k.name : '') + ' · ' + group(k));
  for (const r of view.relationships)
    lines.push(
      'foreign key' + (r.name ? ' ' + r.name : '') + ' · ' + group(r) + ' → ' + group(r.references)
    );
  return lines;
}
function compare(previous: Structure, current: Structure) {
  const before = new Set(schemaLines(previous)),
    after = new Set(schemaLines(current));
  const changes: string[] = [];
  for (const line of after) if (!before.has(line)) changes.push('Added ' + line);
  for (const line of before) if (!after.has(line)) changes.push('Removed ' + line);
  return changes;
}
const storageKey = (id: string) => 'connection:' + id + ':schema';
const setting = (id: string) => 'schema-interval:' + id;
function seconds(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 86400)
    throw Error('Expected 1 to 86400 seconds');
  return value;
}

/** Service-private, display-only storage. No timer, SQL, driver credentials or access metadata. */
export function createSchemaCache(
  stores: Stores,
  connections: Connections,
  disclosure: ReturnType<typeof createDisclosure>
) {
  const { config, cache } = stores;
  const views = new Map<string, AbortController>();
  const guards = new WeakMap<SchemaView, () => AbortSignal>();
  function generationFor(id: string): AbortSignal {
    const current = views.get(id) ?? new AbortController();
    views.set(id, current);
    return current.signal;
  }
  function invalidate(id: string) {
    views.get(id)?.abort();
    views.delete(id);
  }
  function interval(id: string) {
    return seconds(config.get<number>(setting(id)) ?? 60);
  }
  function configure(id: string, value: number) {
    connections.execution(id);
    stores.transaction(() => {
      config.set(setting(id), seconds(value));
      config.set('revision', connections.revision() + 1);
    });
    invalidate(id);
  }

  // Called only inside the authorized and serialized discovery branch. A
  // revision check or a cancelled read must never fall back to stale data.
  async function inspect(
    q: QueryRequest,
    read: () => Promise<Structure>,
    check: () => void
  ): Promise<SchemaView> {
    const { id, revision } = q.target;
    const generation = generationFor(id);
    const identity = createHash('sha256')
      .update(JSON.stringify(connections.execution(id)))
      .digest('hex');
    const saved = cache.get<Snapshot>(storageKey(id));
    const prior = saved?.identity === identity ? saved : undefined;
    const ttl = interval(id) * 1000;
    const now = Date.now();
    const expired =
      !prior ||
      prior.policyRevision !== q.profile.revision ||
      now < prior.refreshedAt ||
      now >= prior.refreshedAt + ttl;
    const refresh =
      q.options.offline !== true && (q.options.operation === 'sql_refresh_schema' || expired);
    let raw: Structure | undefined;
    if (refresh) {
      try {
        raw = await read();
      } catch (error) {
        if (!prior) throw error;
      }
    }
    check();
    generation.throwIfAborted();
    let snapshot: Snapshot;
    if (raw) {
      snapshot = {
        identity,
        policyRevision: q.profile.revision,
        refreshedAt: Date.now(),
        current: project(q, raw),
        previous: prior && project(q, prior.current),
      };
    } else {
      if (!prior) throw Error('No snapshot');
      snapshot = {
        ...prior,
        current: project(q, prior.current),
        previous: prior.previous && project(q, prior.previous),
        failed: refresh || prior.failed,
      };
    }
    if (refresh || snapshot.policyRevision !== q.profile.revision) {
      cache.set(storageKey(id), snapshot);
      invalidate(id);
    }
    const current = focus(snapshot.current, q.options.table);
    const previous = snapshot.previous && focus(snapshot.previous, q.options.table);
    const match = disclosure.columnAction(id, revision);
    const redactions: SchemaView['redactions'] = [];
    for (const t of current.tables) {
      for (const column of t.columns) {
        const action = match(column);
        if (action) redactions.push({ schema: t.schema, table: t.name, column, action });
      }
    }
    const view = {
      ...current,
      redactions,
      changes: previous ? compare(previous, current) : [],
      refreshedAt: snapshot.refreshedAt,
      expiresAt: snapshot.refreshedAt + ttl,
      stale: q.options.offline === true || snapshot.failed === true,
    };
    const lease = generationFor(id);
    guards.set(view, () => {
      lease.throwIfAborted();
      try {
        check();
      } catch (error) {
        invalidate(id);
        throw error;
      }
      return lease;
    });
    return view;
  }
  function guard(view: SchemaView): AbortSignal {
    const current = guards.get(view);
    if (!current) throw Error('Unknown view');
    return current();
  }
  /**
   * Counts and freshness of the saved snapshot, for the pane. No object names.
   * Null when there is none, or when it was taken under another configuration
   * or permission profile: its counts could then include objects now hidden.
   */
  /** The saved snapshot, only while it belongs to this connection and this policy revision. */
  function saved(id: string, policyRevision: number) {
    const saved = cache.get<Snapshot>(storageKey(id));
    if (!saved || saved.policyRevision !== policyRevision) return null;
    const identity = createHash('sha256')
      .update(JSON.stringify(connections.execution(id)))
      .digest('hex');
    if (saved.identity !== identity) return null;
    const now = Date.now();
    const stale =
      saved.failed === true ||
      now < saved.refreshedAt ||
      now >= saved.refreshedAt + interval(id) * 1000;
    return { saved, stale };
  }
  /** The stored structure the policy shows, without reading the database. */
  function detail(id: string, policyRevision: number) {
    const found = saved(id, policyRevision);
    if (!found) return null;
    return {
      structure: found.saved.current,
      refreshedAt: found.saved.refreshedAt,
      stale: found.stale,
    };
  }
  function summary(id: string, policyRevision: number) {
    const found = saved(id, policyRevision);
    if (!found) return null;
    const saved_ = found.saved;
    const views = saved_.current.tables.filter((t) => t.kind === 'view').length;
    return {
      tables: saved_.current.tables.length - views,
      views,
      refreshedAt: saved_.refreshedAt,
      stale: found.stale,
    };
  }
  return { inspect, guard, invalidate, configure, interval, summary, detail };
}
