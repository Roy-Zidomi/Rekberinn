# Rekberin

Rekberin adalah rekber (escrow) berbasis smart contract dengan AI **Wasit** untuk sengketa. Jual-beli di luar marketplace (Instagram, grup Facebook, WhatsApp, forum) masih bergantung pada rekber manual: dana dipegang admin yang harus dipercaya penuh, identitas admin mudah dipalsukan, sengketa diputus lambat dan subjektif, dan tidak ada jejak audit yang bisa diperiksa kedua pihak. Di Rekberin, dana hanya bergerak sesuai aturan kontrak, dan sengketa diputus Wasit dengan alasan tertulis yang hash-nya tercatat on-chain dan bisa dibanding ke manusia.

**Hanya testnet.** Ini proyek portofolio solo yang berjalan di Anvil (lokal) dan Base Sepolia (demo) dengan token uji mIDR yang tidak punya nilai. Tidak ada uang sungguhan dan tidak ada deployment mainnet.

## Komponen

Lima komponen berbagi satu database PostgreSQL 16 + pgvector. Status dana selalu dibaca dari chain; database hanya menyimpan proyeksinya plus data off-chain.

| Komponen | Lokasi           | Isi                                                                                                   |
| -------- | ---------------- | ----------------------------------------------------------------------------------------------------- |
| Web      | `apps/web`       | Next.js, wagmi + viem: UI penjual, pembeli, panelis, dan admin; tanda tangan wallet                   |
| API      | `apps/api`       | NestJS, Kysely, zod: auth SIWE, draft transaksi dan terms, bukti, sengketa, panel, admin              |
| Worker   | `apps/worker`    | Node.js, viem: indexer, oracle resi, keeper, relayer, dan notifier dalam satu codebase                |
| Wasit    | `services/wasit` | Python, FastAPI, LangGraph: pemrosesan bukti, analisis sengketa, putusan bertanda tangan, skor risiko |
| Kontrak  | `contracts/`     | Solidity, Foundry: `RekberinEscrow` (aturan dana) dan `MockIDR` (token uji, 2 desimal)                |

Repo dikerjakan per fase; status tiap fase ada di [docs/PROGRESS.md](docs/PROGRESS.md). Sejak Fase 4, alur utama berjalan di lokal: penjual membuat tautan, pembeli membayar ke escrow, penjual mengisi resi, pembeli mengonfirmasi barang, dan penjual menarik saldo.

## Prasyarat

- Git
- Docker dengan Docker Compose
- Node.js 24 dan pnpm 12
- Python 3.13 dan uv
- Foundry (`forge`)

dbmate tidak perlu dipasang terpisah; ia ikut terpasang lewat `pnpm install`.

## Menjalankan secara lokal

```bash
cp .env.example .env
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
pnpm install
pnpm db:migrate
pnpm db:codegen
pnpm contracts:deploy
pnpm check
pnpm dev
```

- `.env` tidak pernah di-commit. Di lokal, kunci per peran memakai akun Anvil.
- Docker Compose menjalankan Postgres 16 + pgvector, MinIO, Anvil, Mailpit, dan `grafana/otel-lgtm`; `--wait` menunggu sampai semuanya healthy. Bila ada port yang bentrok, ubah port host di `.env`.
- `pnpm db:codegen` membaca database yang sudah dimigrasi, jadi jalankan setelah `pnpm db:migrate`.
- `pnpm contracts:deploy` men-deploy mIDR dan escrow ke Anvil. Salin alamat `escrow` dan `midr` dari `contracts/deployments/31337.json` ke `ESCROW_ADDRESS` dan `MIDR_ADDRESS`; worker butuh keduanya.
- Web berjalan di http://localhost:3000. Sambungkan wallet browser ke Anvil (chain ID 31337, RPC `http://localhost:8545`) dengan salah satu akun Anvil; di mode demo, tombol faucet memberi mIDR uji.
- `pnpm check` harus hijau sebelum mulai bekerja.

## Perintah

| Perintah                | Fungsi                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`              | Web, API, dan worker dalam mode pengembangan                                                                          |
| `pnpm check`            | Semua cek: format, lint, typecheck, dan test TypeScript; `forge fmt --check` dan `forge test`; ruff, mypy, dan pytest |
| `pnpm lint`             | ESLint untuk semua paket TypeScript                                                                                   |
| `pnpm typecheck`        | Pemeriksaan tipe TypeScript                                                                                           |
| `pnpm test`             | Test TypeScript dengan Vitest                                                                                         |
| `pnpm test:int`         | Integration test terhadap Postgres, MinIO, Anvil, dan Mailpit dari Docker Compose                                     |
| `pnpm test:e2e`         | Playwright e2e alur utama dengan Anvil, API, worker, dan web milik test sendiri                                       |
| `pnpm db:migrate`       | Menerapkan migrasi SQL di `db/migrations/` dengan dbmate                                                              |
| `pnpm db:codegen`       | Membuat tipe database `packages/db` dengan kysely-codegen                                                             |
| `pnpm contracts:build`  | `forge build` untuk `contracts/`                                                                                      |
| `pnpm contracts:test`   | `forge test` untuk `contracts/`                                                                                       |
| `pnpm contracts:deploy` | Deploy mIDR dan escrow ke chain di `.env`, lalu tulis `contracts/deployments/{chainId}.json`                          |
| `pnpm wasit:check`      | ruff, mypy, dan pytest untuk `services/wasit`                                                                         |

Windows dengan Smart App Control: jalankan pnpm, forge dan uv dari WSL; Docker Compose bisa dijalankan dari Windows.

## Struktur repo

```text
rekberin/
├── CLAUDE.md
├── docs/                 01–05 (spesifikasi), adr/, evals/, PROGRESS.md, kebijakan-sengketa.md
├── contracts/            Foundry: src/, test/, script/, deployments/
├── apps/
│   ├── web/              Next.js
│   ├── api/              NestJS
│   └── worker/           indexer, oracle, keeper, relayer, notifier
├── services/
│   └── wasit/            FastAPI + LangGraph, prompts/, evals/
├── packages/
│   ├── shared/           skema zod, konstanta, tipe EIP-712, ABI
│   └── db/               klien Kysely + tipe hasil codegen
├── db/migrations/        migrasi SQL (dbmate)
├── infra/                docker-compose.yml, konfigurasi OTel, dashboard Grafana
└── .github/workflows/
```

Ini struktur sasaran dari [docs/02-ARSITEKTUR.md](docs/02-ARSITEKTUR.md#struktur-monorepo). Sebagian isinya baru dibuat di fase berikutnya, misalnya `docs/evals/` dan `docs/kebijakan-sengketa.md` di Fase 6.

## Dokumentasi

- [docs/01-PRD.md](docs/01-PRD.md): scope, user stories, parameter waktu, roadmap fase
- [docs/02-ARSITEKTUR.md](docs/02-ARSITEKTUR.md): komponen, alur, konvensi data, variabel lingkungan, struktur repo
- [docs/03-DESAIN-KONTRAK.md](docs/03-DESAIN-KONTRAK.md): state machine, transisi, EIP-712, invariant, interface Solidity
- [docs/04-SKEMA-DATABASE.md](docs/04-SKEMA-DATABASE.md): tabel, siapa yang menulis apa, proyeksi event, query, migrasi
- [docs/05-PROMPT-CLAUDE-CODE.md](docs/05-PROMPT-CLAUDE-CODE.md): prompt per fase
- [docs/adr/](docs/adr/README.md): catatan keputusan arsitektur, ADR-001 sampai ADR-012 (ADR-011 dipesan untuk Fase 8)
- [docs/PROGRESS.md](docs/PROGRESS.md): status dan checklist Fase 0 sampai Fase 8

Aturan proyek dan konvensi kode ada di [CLAUDE.md](CLAUDE.md).
