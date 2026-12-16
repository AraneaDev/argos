import type { Adapter, ObjectMetadata, TableMetadata } from '../policy/objects.js';
import type { QueryRequest } from '../policy/evaluate.js';
import type { QueryResult } from '../types/index.js';

// One consistent result per catalog. Never derive authorization from displayed
// schemas, sampled rows, user-supplied names, DDL, or a truncated projection.
// Column-only grants can hide the rest of a MySQL table's columns.
// Accept only verified direct SELECT grants at table scope or wider.
const grantee =
  "CONCAT(QUOTE(SUBSTRING_INDEX(CURRENT_USER(),'@',1)),'@',QUOTE(SUBSTRING_INDEX(CURRENT_USER(),'@',-1)))";
const catalogs: Record<Adapter, string> = {
  sqlite: `SELECT t.schema AS ns,t.name AS rel,c.name AS col,
 CASE WHEN t.type='view' THEN 'view'
 WHEN t.type='table' AND c.hidden=0 THEN 'table' ELSE 'unknown' END AS kind,
 CASE WHEN NOT EXISTS (SELECT 1 FROM pragma_table_list() WHERE schema='temp' AND name NOT GLOB 'sqlite_*') THEN 'main' END AS def
 FROM pragma_table_list() AS t JOIN pragma_table_xinfo(t.name,t.schema) AS c
 WHERE t.schema='main' AND t.name NOT GLOB 'sqlite_*' ORDER BY t.name,c.cid`,
  postgresql: `SELECT n.nspname AS ns,t.relname AS rel,c.attname AS col,
 CASE WHEN t.relkind='v' THEN 'view'
 WHEN t.relkind='r' AND t.relpersistence!='t' AND NOT t.relrowsecurity
 AND NOT t.relhassubclass AND NOT t.relhasrules AND c.attgenerated='' THEN 'table' ELSE 'unknown' END AS kind,
 CASE WHEN pg_catalog.pg_table_is_visible(t.oid) AND n.nspname=pg_catalog.current_schema()
 THEN n.nspname END AS def
 FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 JOIN pg_catalog.pg_attribute c ON c.attrelid=t.oid AND c.attnum>0 AND NOT c.attisdropped
 WHERE t.relkind IN ('r','v','m','p','f') AND n.nspname NOT IN ('pg_catalog','information_schema')
 AND n.nspname NOT LIKE 'pg_%' AND pg_catalog.has_table_privilege(t.oid,'SELECT')
 ORDER BY n.nspname,t.relname,c.attnum LIMIT 20001`,
  mysql: `SELECT t.TABLE_SCHEMA AS ns,t.TABLE_NAME AS rel,c.COLUMN_NAME AS col,
 CASE WHEN t.TABLE_TYPE='VIEW' THEN 'view'
 WHEN t.TABLE_TYPE='BASE TABLE' AND t.ENGINE IN ('InnoDB','MyISAM')
 AND (EXISTS (SELECT 1 FROM information_schema.USER_PRIVILEGES p
      WHERE p.PRIVILEGE_TYPE='SELECT' AND BINARY p.GRANTEE=BINARY ${grantee})
   OR EXISTS (SELECT 1 FROM information_schema.SCHEMA_PRIVILEGES p WHERE BINARY p.TABLE_SCHEMA=BINARY t.TABLE_SCHEMA
      AND p.PRIVILEGE_TYPE='SELECT' AND BINARY p.GRANTEE=BINARY ${grantee})
   OR EXISTS (SELECT 1 FROM information_schema.TABLE_PRIVILEGES p WHERE BINARY p.TABLE_SCHEMA=BINARY t.TABLE_SCHEMA
      AND BINARY p.TABLE_NAME=BINARY t.TABLE_NAME AND p.PRIVILEGE_TYPE='SELECT'
      AND BINARY p.GRANTEE=BINARY ${grantee}))
 AND c.EXTRA NOT LIKE '%VIRTUAL%' AND c.EXTRA NOT LIKE '%STORED%' AND c.EXTRA NOT LIKE '%PERSISTENT%'
 THEN 'table' ELSE 'unknown' END AS kind, DATABASE() AS def
 FROM information_schema.TABLES t JOIN information_schema.COLUMNS c
 ON BINARY t.TABLE_SCHEMA=BINARY c.TABLE_SCHEMA AND BINARY t.TABLE_NAME=BINARY c.TABLE_NAME
 WHERE t.TABLE_SCHEMA=DATABASE() ORDER BY t.TABLE_NAME,c.ORDINAL_POSITION LIMIT 20001`,
  mssql: `SELECT TOP (20001) s.name AS ns,t.name AS rel,c.name AS col,
 CASE WHEN t.type='V' THEN 'view' WHEN t.type='U' AND c.is_computed=0 AND c.is_hidden=0
 AND tab.is_external=0 AND tab.temporal_type=0
 AND NOT EXISTS (SELECT 1 FROM sys.security_predicates p WHERE p.target_object_id=t.object_id) THEN 'table' ELSE 'unknown' END AS kind,
 SCHEMA_NAME() AS def FROM sys.objects t JOIN sys.schemas s ON s.schema_id=t.schema_id
 LEFT JOIN sys.tables tab ON tab.object_id=t.object_id JOIN sys.columns c ON c.object_id=t.object_id
 WHERE t.type IN ('U','V') AND t.is_ms_shipped=0 ORDER BY s.name,t.name,c.column_id`,
};

export type RunQuery = (
  sql: string,
  params?: readonly unknown[],
  limit?: number
) => Promise<QueryResult>;
/** Read directly on the same connection used for dispatch. Unverified defaults require qualification. */
export async function catalog(
  target: QueryRequest['target'],
  run: RunQuery
): Promise<ObjectMetadata> {
  const { id: targetId, revision, adapter } = target;
  const { rows, truncated } = await run(catalogs[adapter], [], 20000);
  if (truncated || rows.length > 20000) throw Error('Incomplete catalog');
  const entries = new Map<
    string,
    { name: string; schema: string; columns: string[]; kind: TableMetadata['kind'] }
  >();
  let defaultSchema = typeof rows[0]?.def === 'string' ? rows[0].def : undefined;
  for (const { ns, rel, col, kind, def } of rows) {
    if (
      typeof ns !== 'string' ||
      typeof rel !== 'string' ||
      typeof col !== 'string' ||
      !['table', 'unknown', 'view'].includes(String(kind))
    )
      throw Error('Invalid catalog');
    if (def !== defaultSchema) defaultSchema = undefined;
    const key = JSON.stringify([ns, rel]);
    let table = entries.get(key);
    if (!table) {
      table = {
        name: rel,
        schema: ns,
        columns: [],
        kind: kind === 'table' || kind === 'view' ? kind : 'unknown',
      };
      entries.set(key, table);
    }
    if (table.kind !== kind) table.kind = 'unknown';
    table.columns.push(col);
  }
  return {
    targetId,
    revision,
    adapter,
    defaultSchema,
    expiresAt: Date.now() + 150000,
    tables: [...entries.values()],
  };
}
