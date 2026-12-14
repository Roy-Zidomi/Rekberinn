import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

import { ignores, typescript } from '../../eslint.config.mjs';

export default defineConfig([
  ignores,
  globalIgnores(['.next/**', 'out/**', 'next-env.d.ts']),
  typescript,
  ...nextVitals,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
  },
  prettier,
]);
