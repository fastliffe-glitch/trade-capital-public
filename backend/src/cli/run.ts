import { loadConfig } from '../config.js';
import { connect, type Db } from '../db/client.js';

/** Ouvre la base, lance la commande, puis ferme toujours la connexion. */
export async function run(command: (db: Db) => Promise<string>) {
  let close: (() => Promise<void>) | undefined;
  try {
    const c = connect(loadConfig().DATABASE_URL, 1);
    close = c.close;
    console.log(await command(c.db));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  } finally {
    await close?.();
  }
}
