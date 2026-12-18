// src/classes/QueryCache.ts
import { createHash } from 'node:crypto';

/** In-process only. Never share legacy rows or normalize the text of string literals. */
export class ProjectedCache<T> {
  private readonly entries = new Map<string, { expires: number; value: T }>();
  /** Bind the exact SQL and typed parameters without retaining their plaintext. */
  key(statement: unknown) {
    return createHash('sha256').update(JSON.stringify(statement)).digest('hex');
  }
  /** Only invoked after checking the current request, including any approval. */
  get(key: string) {
    const entry = this.entries.get(key);
    if (entry && entry.expires > Date.now()) return structuredClone(entry.value);
    this.entries.delete(key);
    return undefined;
  }
  /** Each value is independently bounded by the service response limit. */
  put(key: string, value: T) {
    if (this.entries.size >= 16) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(key, { value: structuredClone(value), expires: Date.now() + 60000 });
  }
  /** Drop every projection on mutation, retirement, or stricter retention. */
  clear() {
    this.entries.clear();
  }
}
