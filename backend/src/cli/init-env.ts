import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

// Crée backend/.env à partir de .env.example, avec des secrets neufs. Ne remplace jamais un fichier existant.
const secret = () => randomBytes(32).toString('base64url');
const password = secret();
const text = readFileSync('.env.example', 'utf8')
  .replaceAll('changer_ce_mot_de_passe', password)
  .replace(/^APP_SECRETS=.*$/m, `APP_SECRETS=${secret()}`)
  .replace(/^SIMULATOR_SEED=.*$/m, `SIMULATOR_SEED=${secret()}`);
try {
  writeFileSync('.env', text, { flag: 'wx', mode: 0o600 });
  console.log('Fichier .env créé avec des secrets neufs. Il ne doit jamais aller sur GitHub.');
} catch (e) {
  console.error((e as NodeJS.ErrnoException).code === 'EEXIST' ? 'Le fichier .env existe déjà : rien n’a été changé.' : e);
  process.exitCode = 1;
}
