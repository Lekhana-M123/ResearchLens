// Tiny JSON file cache so the same PDF is never extracted (or summarized) twice.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

const memory = new Map();

const fileFor = (bucket, key) => path.join(config.cacheDir, bucket, `${key.replace(/[^a-zA-Z0-9_.-]/g, '_')}.json`);

export async function cacheGet(bucket, key) {
  const id = `${bucket}/${key}`;
  if (memory.has(id)) return memory.get(id);
  try {
    const value = JSON.parse(await fs.readFile(fileFor(bucket, key), 'utf8'));
    memory.set(id, value);
    return value;
  } catch {
    return null;
  }
}

export async function cacheSet(bucket, key, value) {
  memory.set(`${bucket}/${key}`, value);
  try {
    const file = fileFor(bucket, key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(value));
  } catch (err) {
    console.warn('[cache] could not persist', bucket, key, err.message);
  }
}
