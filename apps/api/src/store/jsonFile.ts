import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/**
 * Where data lives. Locally it is `.data/` in the repo.
 * On Vercel only /tmp is writable, and it is emptied when an instance stops:
 * published apps do not last there. A database table replaces this.
 */
const DATA_DIR =
  process.env.DATA_DIR ?? (process.env.VERCEL ? "/tmp/agent-wallet" : resolve(import.meta.dirname, "../../../../.data"));

/**
 * A small JSON document on disk with serialized writes.
 * Good enough for one local process. Not for a serverless host.
 */
export class JsonFile<T> {
  private readonly path: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    name: string,
    private readonly empty: T,
  ) {
    this.path = resolve(DATA_DIR, name);
  }

  async read(): Promise<T> {
    try {
      return JSON.parse(await readFile(this.path, "utf8")) as T;
    } catch {
      return structuredClone(this.empty);
    }
  }

  /** Reads, changes, and writes back as one step. */
  update<R>(change: (value: T) => R | Promise<R>): Promise<R> {
    const run = this.queue.then(async () => {
      const value = await this.read();
      const result = await change(value);
      await mkdir(dirname(this.path), { recursive: true });
      const temp = `${this.path}.tmp`;
      await writeFile(temp, JSON.stringify(value, null, 2));
      await rename(temp, this.path);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
