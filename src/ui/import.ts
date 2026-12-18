import type { createImporter, ImportPreview } from '../migration/import.js';
import { newConnection, checkText } from '../management/connections.js';

/** Trusted local prompt only. Never return the URI, password, query parameters or parser error. */
export function parseUri(input: string) {
  try {
    if (/[\p{Cc}\p{Cf}\\]/u.test(input) || !/^\w+:\/\//.test(input)) throw Error();
    const uri = new URL(input);
    const type = uri.protocol.slice(0, -1);
    if (type === 'sqlite') {
      if (uri.host || uri.search || uri.hash) throw Error();
      const row = newConnection('sqlite');
      row.config.file = decodeURIComponent(uri.pathname);
      checkText(row.config.file);
      return row;
    }
    const adapter = type === 'postgres' ? 'postgresql' : type === 'sqlserver' ? 'mssql' : type;
    if (
      (adapter !== 'mysql' && adapter !== 'mssql' && adapter !== 'postgresql') ||
      !uri.hostname ||
      uri.hash
    )
      throw Error();
    const row = newConnection(adapter);
    const config = row.config;
    config.host = decodeURIComponent(uri.hostname).replace(/^\[(.*)\]$/, '$1');
    if (/[\s/@?#]/.test(config.host)) throw Error();
    if (uri.port) config.port = Number(uri.port);
    if (uri.username) config.username = decodeURIComponent(uri.username);
    if (uri.pathname) config.database = decodeURIComponent(uri.pathname.slice(1));
    for (const field of [config.host, config.username, config.database])
      if (field) checkText(field);
    const options = [...uri.searchParams];
    if (options.length > 1) throw Error();
    for (const [key, value] of options) {
      if (key === 'sslmode' && ['verify-full', 'require', 'disable'].includes(value))
        config.ssl = value !== 'disable';
      else if (key === 'ssl' && ['true', 'false'].includes(value)) config.ssl = value === 'true';
      else throw Error();
    }
    return row;
  } catch {
    throw Error('Invalid connection URI or unsupported options. Enter fields manually.');
  }
}

/** Keep one review per trusted session and consume it on confirmation. */
export function importForm(importer: ReturnType<typeof createImporter>) {
  let review: ImportPreview | undefined;
  return {
    async preview(absolutePath: string) {
      review = undefined;
      review = await importer.previewImport(absolutePath);
      return structuredClone(review);
    },
    async confirm(confirmationIds: string[], signal?: AbortSignal) {
      const current = review;
      review = undefined;
      if (!current) throw Error('Review import first');
      await importer.commitImport(current, [...confirmationIds], signal);
    },
    cancel() {
      review = undefined;
    },
  };
}
