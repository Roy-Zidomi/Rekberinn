# ADR-007: TypeScript untuk web, API, worker; Python untuk AI

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Rekberin punya lima komponen dan dikerjakan satu orang dalam 16 minggu. Web, API, dan worker berbagi banyak hal: tipe EIP-712, ABI, skema validasi, tipe database, dan library chain yang sama (viem). Layanan Wasit memakai alat yang hidup di ekosistem Python: LangGraph untuk graf agent, pydantic untuk skema output, Pillow untuk menghapus EXIF, dan, untuk skor risiko versi 2 yang opsional, model gradient boosting.

Dua alternatif satu bahasa sama-sama punya harga. Semuanya TypeScript berarti mengerjakan bagian AI di luar ekosistem tempat alat-alatnya berada. Semuanya Python berarti backend tidak lagi berbagi tipe dengan web.

## Keputusan

- TypeScript (`strict`, ESM) untuk `apps/web` (Next.js), `apps/api` (NestJS), `apps/worker` (Node.js), `packages/shared`, dan `packages/db`. Tooling: pnpm + Turborepo.
- Python 3.12+ untuk `services/wasit`: FastAPI, LangGraph, Anthropic SDK, pydantic v2, psycopg 3. Tooling: uv, ruff, mypy strict, pytest.
- Kontrak tetap Solidity dengan Foundry; ADR ini hanya mengatur kode off-chain.
- Batas antara dua bahasa dibuat sempit dan eksplisit:
  - Database: satu skema SQL. TypeScript lewat Kysely, Python lewat psycopg 3 dengan SQL eksplisit ([ADR-009](009-sql-murni-dbmate-kysely.md)).
  - Pekerjaan asinkron: tabel `jobs` dan outbox `chain_txs` ([ADR-005](005-postgres-antrean-dan-outbox.md)).
  - HTTP: API memanggil `/risk/score` di Wasit; Wasit mengambil data kasus dari endpoint `/internal` API dengan `INTERNAL_API_TOKEN`.
  - Hash dan tanda tangan: tipe EIP-712 diuji dengan fixture yang sama di Solidity, TypeScript, dan Python; JSON yang di-hash dikanonikkan dengan RFC 8785 (JCS) di kedua bahasa (`canonicalize` di npm, `rfc8785` di Python).

## Konsekuensi

**Lebih mudah**

- Mayoritas kode satu bahasa. Skema zod, konstanta, tipe EIP-712, dan ABI di `packages/shared` dipakai web, API, dan worker tanpa duplikasi.
- Wasit memakai alat yang disebut di desainnya apa adanya, termasuk eth-account untuk menandatangani `Ruling`.

**Lebih sulit**

- Dua toolchain dan dua set aturan kualitas: ESLint, Prettier, dan Vitest di satu sisi; ruff, mypy, dan pytest di sisi lain. CI punya job terpisah untuk kontrak, TypeScript, dan Python.
- Python tidak mendapat tipe database hasil codegen; SQL dan model pydantic-nya ditulis tangan dan harus mengikuti migrasi.
- Log datang dari dua library (pino dan structlog) dan harus membawa `trace_id` yang sama; `traceparent` diteruskan lewat `jobs.trace_parent`.

**Risiko dan mitigasi**

- Logika yang harus identik di dua bahasa bisa menyimpang: digest EIP-712 (viem dan eth-account), JCS + `keccak256`, job runner, dan representasi uang (`bigint` di TypeScript, `int` di Python, string di JSON). Selisih kecil menghasilkan hash atau tanda tangan yang ditolak kontrak. Mitigasi: fixture `contracts/test/fixtures/eip712.json` diuji di ketiga bahasa, JCS dan tanda tangan masuk test di kedua sisi (Fase 2 dan Fase 6), job runner Python disyaratkan berperilaku sama dengan versi TypeScript, dan uang tidak pernah float di bahasa mana pun.

## Rujukan

- [02-ARSITEKTUR.md, "Komponen"](../02-ARSITEKTUR.md#komponen), ["Konvensi data"](../02-ARSITEKTUR.md#konvensi-data), ["Desain Wasit"](../02-ARSITEKTUR.md#desain-wasit), dan ["Struktur monorepo"](../02-ARSITEKTUR.md#struktur-monorepo)
- [03-DESAIN-KONTRAK.md, "Rencana test"](../03-DESAIN-KONTRAK.md#rencana-test): uji tanda tangan lintas bahasa
- [04-SKEMA-DATABASE.md, "Konvensi"](../04-SKEMA-DATABASE.md#konvensi)
- [CLAUDE.md](../../CLAUDE.md), bagian "Konvensi"
