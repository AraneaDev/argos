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
 c.type AS dtype,
 CASE WHEN c.pk=1 AND upper(c.type)='INTEGER' AND NOT EXISTS
 (SELECT 1 FROM pragma_index_list(t.name,t.schema) i WHERE i.origin='pk') THEN 1 ELSE c."notnull" END AS required,
 CASE WHEN t.type='view' THEN 'view'
 WHEN t.type='table' AND c.hidden=0 THEN 'table' ELSE 'unknown' END AS kind,
 CASE WHEN NOT EXISTS (SELECT 1 FROM pragma_table_list() WHERE schema='temp' AND name NOT GLOB 'sqlite_*') THEN 'main' END AS def
 FROM pragma_table_list() AS t JOIN pragma_table_xinfo(t.name,t.schema) AS c
 WHERE t.schema='main' AND t.name NOT GLOB 'sqlite_*' ORDER BY t.name,c.cid`,
  postgresql: `SELECT n.nspname AS ns,t.relname AS rel,c.attname AS col,
 CASE WHEN c.atttypid<16384 THEN pg_catalog.format_type(c.atttypid,c.atttypmod) END AS dtype,
 CASE WHEN c.attnotnull THEN 1 ELSE 0 END AS required,
 CASE WHEN t.relkind='v' THEN 'view'
 WHEN t.relkind='r' AND t.relpersistence!='t' AND NOT t.relrowsecurity
 AND NOT t.relhassubclass AND NOT t.relhasrules AND c.attgenerated='' THEN 'table' ELSE 'unknown' END AS kind,
 CASE WHEN pg_catalog.pg_table_is_visible(t.oid) AND n.nspname=pg_catalog.current_schema()
 THEN n.nspname END AS def
 FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 JOIN pg_catalog.pg_attribute c ON c.attrelid=t.oid AND c.attnum>0 AND NOT c.attisdropped
 WHERE t.relkind IN ('r','v','m','p','f') AND n.nspname NOT IN ('pg_catalog','information_schema')
 AND pg_catalog.substr(n.nspname,1,3) <> 'pg_' AND pg_catalog.has_table_privilege(t.oid,'SELECT')
 ORDER BY n.nspname,t.relname,c.attnum LIMIT 20001`,
  mysql: `SELECT t.TABLE_SCHEMA AS ns,t.TABLE_NAME AS rel,c.COLUMN_NAME AS col,
 c.DATA_TYPE AS dtype, CASE WHEN c.IS_NULLABLE='NO' THEN 1 ELSE 0 END AS required,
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
 TYPE_NAME(c.system_type_id) AS dtype, CASE WHEN c.is_nullable=0 THEN 1 ELSE 0 END AS required,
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
  return (await readCatalog(target, run)).metadata;
}

async function readCatalog(target: QueryRequest['target'], run: RunQuery) {
  const { id: targetId, revision, adapter } = target;
  const columnInfo: Structure['columnInfo'] = [];
  const { rows, truncated } = await run(catalogs[adapter], [], 20000);
  if (truncated || rows.length > 20000) throw Error('Incomplete catalog');
  const entries = new Map<
    string,
    { name: string; schema: string; columns: string[]; kind: TableMetadata['kind'] }
  >();
  let defaultSchema = typeof rows[0]?.def === 'string' ? rows[0].def : undefined;
  for (const { ns, rel, col, kind, def, dtype, required } of rows) {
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
    // SQLite permits free-form type declarations. Show conventional names
    // and omit arbitrary suffixes, quoted text and literal-bearing types.
    const type =
      typeof dtype === 'string' &&
      /^[a-zA-Z0-9_ ]{1,64}(?:[(]\d+(?:, ?\d+)?[)])?(?:\[\])?$/.test(dtype) &&
      (adapter !== 'sqlite' ||
        /^(?:INT(?:EGER)?|SMALLINT|BIGINT|REAL|FLOAT|DOUBLE|TEXT|CHAR|VARCHAR|BLOB|NUMERIC|DECIMAL|BOOLEAN|DATE|DATETIME|TIMESTAMP)(?:[(]|$)/i.test(
          dtype
        ))
        ? dtype
        : undefined;
    columnInfo.push({
      schema: ns,
      table: rel,
      column: col,
      type,
      nullable: Number(required) === 0,
    });
  }
  return {
    columnInfo,
    metadata: {
      targetId,
      revision,
      adapter,
      defaultSchema,
      expiresAt: Date.now() + 150000,
      tables: [...entries.values()],
    },
  };
}

export interface ColumnGroup {
  schema: string;
  table: string;
  columns: string[];
  included?: string[];
}
export interface Structure {
  tables: TableMetadata[];
  columnInfo: { schema: string; table: string; column: string; type?: string; nullable: boolean }[];
  indexes: (ColumnGroup & { name: string; unique: boolean })[];
  keys: (ColumnGroup & { kind: 'primary' | 'unique'; name?: string })[];
  relationships: (ColumnGroup & { name?: string; references: ColumnGroup })[];
}

// Display only. Never fetch DDL, expressions, defaults, comments or data.
// Skip partial indexes and groups with an unresolved member. Include the
// columns after INCLUDE as dependencies, so hiding one hides the index.
const structures: Record<Adapter, string> = {
  sqlite: `WITH base AS (SELECT name FROM pragma_table_list()
 WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*')
 SELECT 'main' AS ns,t.name AS rel,'primary' AS kind,NULL AS label,
 c.pk AS pos,c.name AS col,NULL AS dest,NULL AS parent,NULL AS target_col
 FROM base t JOIN pragma_table_xinfo(t.name,'main') c WHERE c.pk>0
 UNION ALL
 SELECT 'main',t.name,CASE WHEN i."unique" THEN 'unique' ELSE 'index' END,i.name,
 c.seqno,c.name,NULL,NULL,NULL
 FROM base t JOIN pragma_index_list(t.name,'main') i JOIN pragma_index_xinfo(i.name,'main') c
 WHERE i.origin!='pk' AND i.partial=0 AND c."key"=1
 UNION ALL
 SELECT 'main',t.name,'foreign',CAST(f.id AS TEXT),f.seq,c.name,'main',p.name,d.name
 FROM base t JOIN pragma_foreign_key_list(t.name,'main') f
 LEFT JOIN pragma_table_xinfo(t.name,'main') c ON c.name=f."from" COLLATE NOCASE
 LEFT JOIN base p ON p.name=f."table" COLLATE NOCASE
 LEFT JOIN pragma_table_xinfo(p.name,'main') d
   ON d.name=f."to" COLLATE NOCASE OR (f."to" IS NULL AND d.pk=f.seq+1)
 ORDER BY pos LIMIT 20001`,
  postgresql: `SELECT n.nspname AS ns,t.relname AS rel,
 CASE WHEN i.indisprimary THEN 'primary' WHEN i.indisunique THEN 'unique' ELSE 'index' END AS kind,
 idx.relname AS label,k.pos AS pos,c.attname AS col,NULL AS dest,NULL AS parent,NULL AS target_col,
 CASE WHEN k.pos>i.indnkeyatts THEN 1 ELSE 0 END AS included
 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class t ON t.oid=i.indrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 JOIN pg_catalog.pg_class idx ON idx.oid=i.indexrelid
 CROSS JOIN LATERAL pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(num,pos)
 LEFT JOIN pg_catalog.pg_attribute c ON c.attrelid=t.oid AND c.attnum=k.num
 WHERE i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL
 AND pg_catalog.substr(n.nspname,1,3)<>'pg_' AND n.nspname<>'information_schema'
 AND pg_catalog.has_table_privilege(t.oid,'SELECT')
 UNION ALL
 SELECT n.nspname,t.relname,'foreign',f.conname,k.pos,c.attname,r.nspname,p.relname,d.attname,0
 FROM pg_catalog.pg_constraint f JOIN pg_catalog.pg_class t ON t.oid=f.conrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 JOIN pg_catalog.pg_class p ON p.oid=f.confrelid JOIN pg_catalog.pg_namespace r ON r.oid=p.relnamespace
 CROSS JOIN LATERAL pg_catalog.unnest(f.conkey) WITH ORDINALITY AS k(num,pos)
 LEFT JOIN pg_catalog.pg_attribute c ON c.attrelid=t.oid AND c.attnum=k.num
 LEFT JOIN pg_catalog.pg_attribute d ON d.attrelid=p.oid AND d.attnum=f.confkey[k.pos::int]
 WHERE f.contype='f' AND pg_catalog.has_table_privilege(t.oid,'SELECT')
 ORDER BY pos LIMIT 20001`,
  mysql: `SELECT TABLE_SCHEMA AS ns,TABLE_NAME AS rel,
 CASE WHEN INDEX_NAME='PRIMARY' THEN 'primary' WHEN NON_UNIQUE=0 THEN 'unique' ELSE 'index' END AS kind,
 INDEX_NAME AS label,SEQ_IN_INDEX AS pos,COLUMN_NAME AS col,NULL AS dest,NULL AS parent,NULL AS target_col
 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE()
 UNION ALL
 SELECT TABLE_SCHEMA,TABLE_NAME,'foreign',CONSTRAINT_NAME,ORDINAL_POSITION,COLUMN_NAME,
 REFERENCED_TABLE_SCHEMA,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME
 FROM information_schema.KEY_COLUMN_USAGE
 WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
 ORDER BY pos LIMIT 20001`,
  mssql: `SELECT TOP (20001) * FROM (
 SELECT s.name AS ns,t.name AS rel,
 CASE WHEN i.is_primary_key=1 THEN 'primary' WHEN i.is_unique=1 THEN 'unique' ELSE 'index' END AS kind,
 i.name AS label,CASE WHEN k.key_ordinal>0 THEN k.key_ordinal ELSE 10000+k.index_column_id END AS pos,
 c.name AS col,NULL AS dest,NULL AS parent,NULL AS target_col,k.is_included_column AS included
 FROM sys.indexes i JOIN sys.objects t ON i.object_id=t.object_id
 JOIN sys.schemas s ON t.schema_id=s.schema_id
 JOIN sys.index_columns k ON k.object_id=i.object_id AND k.index_id=i.index_id
 LEFT JOIN sys.columns c ON c.object_id=t.object_id AND k.column_id=c.column_id
 WHERE t.is_ms_shipped=0 AND i.index_id>0 AND i.is_disabled=0 AND i.has_filter=0 AND i.is_hypothetical=0
 UNION ALL
 SELECT s.name,t.name,'foreign',f.name,k.constraint_column_id,c.name,r.name,p.name,d.name,0
 FROM sys.foreign_keys f JOIN sys.foreign_key_columns k ON k.constraint_object_id=f.object_id
 JOIN sys.objects t ON t.object_id=f.parent_object_id JOIN sys.schemas s ON t.schema_id=s.schema_id
 LEFT JOIN sys.columns c ON c.object_id=t.object_id AND c.column_id=k.parent_column_id
 LEFT JOIN sys.objects p ON p.object_id=k.referenced_object_id
 LEFT JOIN sys.schemas r ON p.schema_id=r.schema_id
 LEFT JOIN sys.columns d ON d.object_id=p.object_id AND d.column_id=k.referenced_column_id
 ) AS details ORDER BY pos`,
};

/** Complete groups from a second display-only catalog. Unresolved expressions never form partial keys. */
export async function inspectStructure(
  target: QueryRequest['target'],
  run: RunQuery
): Promise<Structure> {
  const {
    metadata: { tables },
    columnInfo,
  } = await readCatalog(target, run);
  const { rows, truncated } = await run(structures[target.adapter], [], 20000);
  if (truncated || rows.length > 20000) throw Error('Incomplete structure');
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = JSON.stringify([row.ns, row.rel, row.kind, row.label]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const result: Structure = {
    columnInfo,
    tables: [...tables],
    indexes: [],
    keys: [],
    relationships: [],
  };
  for (const group of groups.values()) {
    const { ns: schema, rel: table, kind, label, dest, parent } = group[0];
    if (
      typeof schema !== 'string' ||
      typeof table !== 'string' ||
      group.some((r) => typeof r.col !== 'string')
    )
      continue;
    const columns = group.filter((r) => !Number(r.included)).map((r) => String(r.col));
    const included = group.filter((r) => Number(r.included)).map((r) => String(r.col));
    if (!columns.length) continue;
    const source = { schema, table, columns, ...(included.length ? { included } : {}) };
    const name = typeof label === 'string' ? label : undefined;
    if (kind === 'foreign') {
      if (
        typeof dest !== 'string' ||
        typeof parent !== 'string' ||
        group.some(
          (r) => r.dest !== dest || r.parent !== parent || typeof r.target_col !== 'string'
        )
      )
        continue;
      result.relationships.push({
        schema,
        table,
        columns,
        name: target.adapter === 'sqlite' ? undefined : name,
        references: {
          schema: dest,
          table: parent,
          columns: group.map((r) => String(r.target_col)),
        },
      });
    } else {
      if (kind === 'primary' || kind === 'unique') result.keys.push({ ...source, name, kind });
      if (name) result.indexes.push({ ...source, name, unique: kind !== 'index' });
    }
  }
  return result;
}
