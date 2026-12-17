# ADR-009: SQL murni + dbmate untuk migrasi, Kysely untuk tipe TypeScript

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Satu database PostgreSQL 16 + pgvector dipakai dua bahasa: TypeScript (API dan worker) dan Python (Wasit). Skemanya memakai banyak fitur khusus Postgres: domain (`eth_address`, `bytes32`, `uint256`, `bps`), 20 enum, constraint `CHECK` lintas kolom, indeks parsial, indeks HNSW untuk `vector(1024)`, trigger (`set_updated_at`, `forbid_mutation`), dan query `FOR UPDATE SKIP LOCKED`.

Alternatifnya adalah ORM yang memiliki skema: tabel didefinisikan dalam bahasa ORM dan migrasi dihasilkan darinya. Dengan itu sumber kebenaran skema berada di sisi TypeScript dan Python harus mengikuti dari belakang, sementara fitur Postgres di atas tetap perlu ditulis sebagai SQL di luar model ORM.

## Keputusan

- Skema hanya didefinisikan oleh file SQL di `db/migrations/`, dijalankan dengan dbmate lewat `pnpm db:migrate`. Migrasi pertama adalah `20261214000001_init.sql`, dengan bagian `-- migrate:up` dan `-- migrate:down`.
- Migrasi yang sudah diterapkan tidak pernah diubah; perubahan selalu berupa file migrasi baru.
- TypeScript mengakses database lewat Kysely di `packages/db`. Tipenya dihasilkan dari database dengan `kysely-codegen` lewat `pnpm db:codegen`, bukan ditulis tangan.
- Python mengakses database lewat psycopg 3 dengan SQL eksplisit.

## Konsekuensi

**Lebih mudah**

- Satu sumber kebenaran skema yang netral bahasa. SQL di 04-SKEMA-DATABASE.md sama persis dengan migrasi awal.
- Semua fitur Postgres dipakai langsung. Query penting (ambil job, retry, rollback reorg, pencarian pasal kebijakan) ditulis sebagai SQL yang bisa dibaca dan dijalankan apa adanya.
- Kysely memberi pengecekan tipe saat kompilasi tanpa mengambil alih skema.

**Lebih sulit**

- Tipe TypeScript bergantung pada database yang sudah dimigrasi. Urutannya selalu `pnpm db:migrate` lalu `pnpm db:codegen`, dan codegen dijalankan ulang setelah setiap migrasi baru.
- Bagian `migrate:down` ditulis tangan dan perlu diuji seperti migrasi awal, yang sudah lolos up → down → up.
- Python tidak punya tipe hasil codegen. SQL dan model pydantic di Wasit harus mengikuti migrasi secara manual.
- Tidak ada fasilitas ORM; join dan transaksi database ditulis eksplisit.

**Risiko dan mitigasi**

- Tipe hasil codegen basi setelah migrasi, atau SQL di Python tidak cocok lagi dengan skema. Mitigasi: integration test berjalan terhadap Postgres dari Docker Compose, dan constraint di skema menolak data yang salah (22 kasus sudah diuji pada migrasi awal).
- Migrasi yang sudah diterapkan diubah diam-diam. Aturan proyek melarangnya; perubahan skema selalu lewat file baru.

## Rujukan

- [02-ARSITEKTUR.md, "Keputusan arsitektur (ADR)"](../02-ARSITEKTUR.md#keputusan-arsitektur-adr) dan ["Struktur monorepo"](../02-ARSITEKTUR.md#struktur-monorepo)
- [04-SKEMA-DATABASE.md, "Konvensi"](../04-SKEMA-DATABASE.md#konvensi), ["Query penting"](../04-SKEMA-DATABASE.md#query-penting), dan ["Hasil uji skema"](../04-SKEMA-DATABASE.md#hasil-uji-skema)
- [CLAUDE.md](../../CLAUDE.md), aturan 6 dan bagian "Perintah"
- [ADR-007](007-typescript-dan-python.md) untuk pembagian bahasa
