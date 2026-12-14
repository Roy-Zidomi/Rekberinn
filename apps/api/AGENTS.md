# AGENTS.md — apps/api

## NestJS 12

This app's version of NestJS is likely newer than what you know. https://docs.nestjs.com/llms.txt indexes its documentation, with a markdown page per chapter. Read the relevant chapter before using an API you are not sure about.

- Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` does not exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`.
- Validation uses zod through `StandardSchemaValidationPipe` with `@Body({ schema })` or `@Param('id', { schema })` (https://docs.nestjs.com/application/validation.md). No `class-validator`, no DTO classes that depend on decorator metadata.
- OpenAPI: `@nestjs/swagger` (https://docs.nestjs.com/openapi/introduction.md).
- Database access goes through Kysely from `@rekberin/db`. Do not add an ORM (ADR-009).
- Async work goes through the `jobs` table and outgoing transactions through `chain_txs` (ADR-005). Do not add `@nestjs/schedule`, `@nestjs/bullmq` or ad-hoc timers.
- Unit tests sit beside the code as `*.test.ts`; integration tests are `*.int.test.ts` and need the Docker Compose services.

The repo-wide rules are in `/CLAUDE.md`; the specification is in `/docs`.
