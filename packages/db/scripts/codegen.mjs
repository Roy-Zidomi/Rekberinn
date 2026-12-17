// Generates src/generated/types.ts from the live database schema with kysely-codegen.
//
// DATABASE_URL comes from the environment, or from the repository .env when that file exists.
// CI has no .env and exports DATABASE_URL instead; kysely-codegen's own --env-file flag would
// fail there because it requires the file to exist.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const result = spawnSync(
  'kysely-codegen',
  [
    '--dialect',
    'postgres',
    '--exclude-pattern',
    'schema_migrations',
    '--out-file',
    'src/generated/types.ts',
  ],
  { stdio: 'inherit' },
);
process.exit(result.status ?? 1);
