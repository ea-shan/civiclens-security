import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * One JSON document on disk. Writes are atomic, so a crash leaves the last good copy.
 * One server process only. Move to a database before running several.
 */
export function openDocument(dir, name, fallback) {
  const file = path.join(dir, `${name}.json`);
  let durable = true;
  let value = fallback;
  let timer = null;
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    durable = false;
  }
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) {
      renameSync(file, `${file}.damaged-${Date.now()}`);
      console.error(`[Store] ${file} was damaged. It was set aside and a new one started.`);
    }
  }
  function flush() {
    clearTimeout(timer);
    timer = null;
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(value));
      renameSync(`${file}.tmp`, file);
      durable = true;
    } catch (error) {
      if (durable) console.error(`[Store] Cannot write ${file}: ${error.message}. Changes are kept in memory only.`);
      durable = false;
    }
  }
  return {
    get value() { return value; },
    get durable() { return durable; },
    save(next = value) {
      value = next;
      timer ||= setTimeout(flush, 200);
    },
    flush
  };
}
