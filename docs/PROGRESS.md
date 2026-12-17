# Progres Rekberin

Status pengerjaan Fase 0 sampai Fase 8. Judul, minggu, hasil, dan gate mengikuti roadmap di [01-PRD.md](01-PRD.md#roadmap-16-minggu). Butir "Pekerjaan" dan "Selesai bila" diringkas dari prompt tiap fase di [05-PROMPT-CLAUDE-CODE.md](05-PROMPT-CLAUDE-CODE.md), dengan urutan yang sama; prompt itulah yang mengikat bila ringkasan di sini kurang rinci.

Cara memperbarui: di akhir setiap fase, centang butir yang selesai, isi status dan tanggal di tabel, lalu commit bersama pekerjaan fase itu. Sebuah fase selesai bila semua butir "Selesai bila" lulus, dan fase berikutnya baru dimulai setelah gate lulus. Status yang dipakai: Belum mulai, Berjalan, Selesai.

| Fase | Status | Tanggal selesai |
| --- | --- | --- |
| Fase 0 — Fondasi monorepo | Selesai | 2026-12-17 |
| Fase 1 — Smart contract | Selesai | 2026-12-17 |
| Fase 2 — Database + API inti | Selesai | 2026-12-17 |
| Fase 3 — Worker inti | Selesai | 2026-12-17 |
| Fase 4 — Web | Selesai | 2026-12-17 |
| Fase 5 — Oracle + keeper | Selesai | 2026-12-17 |
| Fase 6 — Sengketa + Wasit | Belum mulai | - |
| Fase 7 — Kualitas | Belum mulai | - |
| Fase 8 — Rilis | Belum mulai | - |

## Fase 0 — Fondasi monorepo (minggu 1)

Hasil: monorepo, Docker Compose, migrasi, CI kerangka. Gate: tidak ada. Commit: `chore: bootstrap monorepo (phase 0)`, tag `fase-0`.

### Pekerjaan

- [x] pnpm workspace + Turborepo: `apps/web` (Next.js App Router), `apps/api` (NestJS), `apps/worker` (Node.js TypeScript), `packages/shared`, `packages/db`; TypeScript strict, ESLint, Prettier, Vitest
- [x] `contracts/`: proyek Foundry + OpenZeppelin Contracts 5; `IRekberinEscrow.sol` dan `RekberinTypes.sol` disalin apa adanya dari 03-DESAIN-KONTRAK.md; profil `default` (fuzz 256 run) dan `ci` (fuzz 1.000 run, invariant 10.000 run)
- [x] `db/migrations/20261214000001_init.sql` disalin apa adanya dari 04-SKEMA-DATABASE.md; `packages/db` berisi klien Kysely dan tipe dari kysely-codegen
- [x] `services/wasit/`: proyek Python dengan uv (FastAPI, pydantic v2, psycopg 3, ruff, mypy, pytest), endpoint `/health`, dan satu smoke test
- [x] `infra/docker-compose.yml`: Postgres 16 + pgvector, MinIO (bucket `rekberin-media` dan `rekberin-evidence` dibuat otomatis), Anvil, Mailpit, `grafana/otel-lgtm`; semua dengan healthcheck
- [x] `.env.example` berisi semua variabel lingkungan dari 02-ARSITEKTUR.md tanpa nilai rahasia; `.gitignore` mencakup `.env`
- [x] Script root `pnpm dev`, `pnpm check`, `pnpm db:migrate`, `pnpm db:codegen`; bagian "Perintah" di `CLAUDE.md` diperbarui bila nama script berbeda
- [x] `.github/workflows/ci.yml` dengan job contracts, typescript, dan python yang sudah berjalan
- [x] `docs/adr/` 001 sampai 010, `docs/PROGRESS.md`, dan `README.md` singkat (pitch, cara menjalankan, tautan ke `docs/`)

### Selesai bila

- [x] `docker compose up -d` → semua service healthy
- [x] `pnpm db:migrate` lolos dan `pnpm db:codegen` menghasilkan tipe
- [x] `forge build` lolos
- [x] `pnpm check` hijau

## Fase 1 — Smart contract (minggu 1–4)

Hasil: `RekberinEscrow`, `MockIDR`, unit/fuzz/invariant test, skrip deploy. Commit: `feat(contracts): escrow state machine (phase 1)`, tag `fase-1`.

### Pekerjaan

- [x] `contracts/src/MockIDR.sol`: ERC20 + ERC20Permit, nama "Mock Rupiah", simbol mIDR, 2 desimal, `faucet()` maksimal 10.000.000 mIDR (1.000.000.000 unit) per alamat per 24 jam
- [x] `contracts/src/RekberinEscrow.sol` `is IRekberinEscrow`: setiap fungsi persis sesuai tabel transisi, aturan implementasi, dan NatSpec interface; memakai `RekberinTypes` dan OpenZeppelin (AccessControl, Pausable, EIP712, ReentrancyGuard, SafeERC20, SignatureChecker, ECDSA)
- [x] Test: unit per fungsi (jalur sukses, setiap custom error, event), fuzz (`split`, batas waktu tepat di tepi, deadline tanda tangan), invariant INV-1 sampai INV-7 dengan handler multi-aktor, dan fixture `contracts/test/fixtures/eip712.json`
- [x] `script/Deploy.s.sol`: deploy `MockIDR` + `RekberinEscrow`, grant role dari env, `setTokenAllowed(mIDR, true)`, tulis `contracts/deployments/{chainId}.json`; dijalankan ke Anvil
- [x] Ekspor ABI ke `packages/shared/src/abi/`; `packages/shared/src/eip712.ts` (tipe + domain) dengan test Vitest yang mencocokkan digest dengan fixture

### Selesai bila

- [x] `forge fmt --check` dan `forge build` lolos
- [x] `forge test` lolos, dan `FOUNDRY_PROFILE=ci forge test` lolos (invariant 10.000 run)
- [x] `forge coverage`: baris `RekberinEscrow` ≥ 95%
- [x] `slither .` tanpa temuan high atau medium; setiap false positive dijelaskan di ADR
- [x] Deploy ke Anvil berhasil dan file deployments terbentuk

### Gate G1

- [x] Invariant ≥ 10.000 run dan Slither lulus

## Fase 2 — Database + API inti (minggu 5–6)

Hasil: auth SIWE, draft transaksi, `Offer` bertanda tangan, tautan. Gate: tidak ada. Commit: `feat(api): auth and deal offers (phase 2)`, tag `fase-2`.

### Pekerjaan

- [x] Env tervalidasi zod, modul health, OpenAPI di `/docs`, log pino JSON, format error yang konsisten
- [x] Auth SIWE: `GET /auth/nonce`, `POST /auth/verify` (nonce sekali pakai di `auth_nonces`), sesi cookie `httpOnly` (token disimpan sebagai hash di `sessions`), `POST /auth/logout`, CSRF untuk request yang mengubah data
- [x] Deals: `POST /deals` (draft tervalidasi, `dealRef`, `public_code`, terms kanonik, `termsHash`, `onchain_deal_id`), `POST /deals/:id/media`, `GET /deals/:id/offer`, `POST /deals/:id/offer-signature`, `GET /d/:code`, `GET /me/deals`, dan job keeper untuk offer kedaluwarsa
- [x] Enkripsi aplikasi (AES-256-GCM) dan HMAC di `packages/shared/src/crypto.ts`, lengkap dengan test
- [x] Guard otorisasi per transaksi (pembeli, penjual, panelis, admin) dan `audit_logs` untuk aksi sensitif

### Selesai bila

- [x] Unit test (validasi, JCS + keccak256, crypto) dan integration test terhadap Postgres dari Docker lolos
- [x] Test otomatis: login SIWE dengan akun Anvil → buat draft → tanda tangani offer → `GET /d/:code` mengembalikan data yang benar
- [x] `pnpm check` hijau

### Catatan

- Job `offer.expire` diantrekan bersama tanda tangan offer (`run_at` = `offer_expires_at` + 1 detik) dan handler-nya ada di `apps/worker/src/jobs/offer-expire.ts`; job runner Fase 3 yang menjalankannya.
- Tanda tangan SIWE dan `Offer` diverifikasi untuk EOA saja; smart account (ERC-1271) menyusul di Fase 8 bersama US-16.
- Untuk Fase 3: proyeksi `DealFunded` harus tetap berlaku untuk transaksi yang sudah `expired`, karena pembayaran yang ditambang tepat di batas waktu bisa terindeks setelah job kedaluwarsa berjalan.

## Fase 3 — Worker inti (minggu 6–7)

Hasil: antrean job, indexer tahan reorg, relayer, keeper dasar. Gate: tidak ada. Commit: `feat(worker): jobs, indexer, relayer, keeper (phase 3)`, tag `fase-3`.

### Pekerjaan

- [x] Job runner generik: dequeue `SKIP LOCKED`, concurrency per queue, backoff, status `dead`, reclaim job macet, idempotency key, propagasi `traceparent`; fungsi enqueue di `packages/db` agar dipakai juga oleh API
- [x] Indexer: `getLogs` per rentang ≤ 2.000 blok sampai `latest − CONFIRMATIONS`, `chain_events` idempoten, deteksi reorg lewat hash blok di `chain_cursors`, rollback (`removed = true`) lalu proyeksi ulang, dan job turunan
- [x] Relayer: proses `chain_txs` (simulasi `eth_call`, nonce berurutan, kirim, tunggu receipt, bump gas, status `confirmed`/`reverted`/`failed`)
- [x] Keeper: job `keeper.scan` tiap menit untuk `finalizeAfterInspection`, `finalizeRuling`, dan `forceSplit` lewat `chain_txs` dengan `idempotency_key`, plus notifikasi saat jendela kirim lewat
- [x] Notifier: `notifications` in-app dan email lewat SMTP (Mailpit di lokal), template Bahasa Indonesia

### Selesai bila

- [x] `fund` lewat skrip viem → status `deals` menjadi `funded` dalam ≤ 30 detik (terproyeksi sekitar 1,3–1,5 detik setelah tx terkonfirmasi)
- [x] Event yang sama diproses dua kali → hasil tetap sama
- [x] Reorg disimulasikan (snapshot/revert Anvil lalu blok berbeda) → event lama ditandai `removed` dan proyeksi benar
- [x] `finalizeAfterInspection` terkirim otomatis setelah waktu dimajukan (`evm_increaseTime`): runner → keeper → relayer → indexer, `released` sekitar 2,8 detik setelah jam dimajukan
- [x] `pnpm check` hijau

### Catatan

- Migrasi kedua `20261217000001_indexer_relayer.sql` menambah `chain_events.block_timestamp` (proyeksi ulang setelah reorg tidak perlu RPC) dan `chain_txs.replaced_tx_hashes` (hash lama setelah bump gas).
- Env baru: `ESCROW_START_BLOCK` (blok awal indexer, default 0) dan `SMTP_FROM`. `CONFIRMATIONS` dipakai indexer dan relayer.
- Keeper membandingkan batas waktu dengan waktu blok terbaru, bukan `now()`, karena kontrak memakai `block.timestamp` dan jam Anvil bisa dimajukan. Integration test worker memajukan jam Anvil pengembangan.
- Job `oracle.track` (dari `DealShipped`) dan `dispute.opened` (dari `DisputeOpened`) sudah dibuat indexer, tetapi handler-nya baru ada di Fase 5 dan 6; sampai saat itu job tersebut tetap `queued`.
- Email hanya dikirim ke alamat terverifikasi. API belum menyimpan email; saat fitur itu dibuat, enkripsi `users.email_enc` memakai `emailAad(userId)` dari `packages/shared/src/crypto.ts`.
- Sengketa yang dibuka langsung (bukan lewat oracle) dicatat indexer dengan alasan `other` bila API belum membuat barisnya; Fase 6 membuat baris itu lebih dulu bersama `reasonHash`.
- Baris `chain_txs` yang `failed` tidak dibuat ulang oleh keeper (idempotency key per transaksi dan aksi). Itu terjadi bila status transaksi sudah berubah atau error RPC melewati 10 percobaan.
- Transaksi yang dibatalkan off-chain lalu tetap didanai, kemudian pendanaannya hilang karena reorg, kembali ke `awaiting_payment` atau `expired`, bukan `cancelled`.

## Fase 4 — Web (minggu 7–8)

Hasil: buat tautan, bayar, kirim, konfirmasi, tarik saldo. Commit: `feat(web): deal happy path (phase 4)`, tag `fase-4`.

### Pekerjaan

- [x] Login SIWE; konfigurasi chain Anvil dan Base Sepolia; tombol faucet mIDR di mode demo
- [x] Penjual: form buat tautan (foto, harga dalam rupiah, kategori, jendela waktu), tanda tangan `Offer`, halaman bagikan tautan
- [x] Pembeli: halaman `/d/[code]` dengan ringkasan terms, tempat skor risiko, `approve` + `fund`, dan status langkah demi langkah
- [x] Penjual: input kurir + resi → API → tx `markShipped`
- [x] Pembeli: tombol "Barang sesuai" (`release`) dan "Batalkan" (`cancelUnshipped`) setelah jendela kirim lewat; penjual: `refund` sukarela
- [x] Dashboard "Transaksi saya" dan halaman saldo dengan `withdraw`
- [x] Format rupiah konsisten (Rp6.500.000); konversi unit mIDR hanya lewat satu util

### Selesai bila

- [x] Playwright e2e dengan wallet uji (wagmi mock connector + akun Anvil) lolos dalam mode demo: buat tautan → bayar → kirim → release → withdraw (`pnpm test:e2e`: 1 test sekitar 17 detik, sekitar 35 detik termasuk menyalakan stack dan build web)
- [x] `pnpm check` hijau

### Gate G2

- [x] Happy path end-to-end di lokal

### Catatan

- Web memanggil API langsung di `API_ORIGIN` dengan cookie sesi dan header `x-csrf-token`. Konfigurasi publik disalin ke bundle saat build oleh `apps/web/next.config.ts` dan divalidasi zod di `apps/web/src/lib/config.ts`, jadi build demo Base Sepolia harus dibuat dengan env Base Sepolia.
- Env baru: `API_ORIGIN`, `PUBLIC_RPC_URL`, dan `WEB_TEST_WALLET`. `RPC_URL` bisa berisi kunci penyedia, jadi browser hanya memakainya di Anvil; di Base Sepolia, `PUBLIC_RPC_URL` yang kosong berarti RPC publik chain.
- Halaman transaksi membaca status dari chain lebih dulu (`getDeal` tiap 2 detik), baru proyeksi API. Batas waktu dan kedaluwarsa offer dibandingkan dengan waktu blok terbaru, bukan jam browser, karena kontrak memakai `block.timestamp` dan jam Anvil bisa dimajukan.
- Form resi baru aktif setelah API mencatat status `funded`, karena pendaftaran resi butuh status itu dan indexer tertinggal sekitar 1–2 detik dari chain.
- Konversi rupiah ↔ unit mIDR hanya lewat `packages/shared/src/money.ts` (`formatRupiah`, `parseRupiah`, `groupRupiahDigits`). Alamat tampil dalam bentuk checksum EIP-55, sesuai konvensi data di 02-ARSITEKTUR.md.
- Wallet uji (connector `mock` wagmi) hanya ada di build dengan `WEB_TEST_WALLET=true`, dan aktif bila localStorage `rekberin.test-wallet` berisi alamat akun Anvil. Tanda tangan dan tx dikerjakan node Anvil lewat akun yang ter-unlock, jadi tidak ada kunci privat di browser maupun di repo.
- `pnpm test:e2e` memakai stack sendiri (Anvil 8645, API 4100, web 3100, database `rekberin_test_e2e`, bucket `rekberin-test-e2e-media`), jadi data dan jam Anvil pengembangan tidak tersentuh. Selain happy path, e2e juga menguji refund sukarela penjual dan pembatalan oleh pembeli setelah jendela kirim lewat (jam Anvil milik e2e dimajukan), lalu penarikan kedua dana itu. Job e2e di CI dibuat di Fase 7 (CI penuh).
- Skor risiko baru berupa tempat di panel pembayaran; isinya dari Fase 7. Timeline pelacakan dan notifikasi "paket sampai" dan "dana cair" di UI menyusul di Fase 5; sampai oracle berjalan, transaksi demo tetap `shipped` sampai pembeli menekan "Barang sesuai".
- Untuk Fase 8: cookie sesi `SameSite=Lax` hanya ikut di request satu situs, jadi web dan API demo harus berada di domain terdaftar yang sama (misalnya dua subdomain), atau API diproksikan lewat web.

## Fase 5 — Oracle + keeper (minggu 9–10)

Hasil: adapter kurir (mock + nyata), attestation, cair otomatis. Gate: tidak ada. Commit: `feat(oracle): courier tracking and attestations (phase 5)`, tag `fase-5`.

### Pekerjaan

- [x] Interface `CourierProvider` (`track(kurir, resi)` → status ternormalisasi + riwayat); `MockCourierProvider` dengan awalan `DEMO-OK`, `DEMO-LOST`, `DEMO-INVALID`; kerangka adapter penyedia nyata di balik `COURIER_PROVIDER`, dengan rate limit dan retry
- [x] Job `oracle.track`: jadwal ulang (30 menit di produksi, 15 detik di demo), simpan `shipment_events`, tanda tangani `DeliveryAttestation` dengan `ORACLE_PRIVATE_KEY` (viem `signTypedData`, tipe dari `packages/shared`), lalu buat `chain_txs`
- [x] Validasi resi: resi yang dibuat sebelum transaksi didanai atau kota tujuan yang tidak cocok → status `Invalid`
- [x] UI: timeline pelacakan di halaman transaksi, notifikasi "paket sampai" dan "dana cair"

### Selesai bila

- [x] `DEMO-OK` → `Delivered` → keeper mencairkan dana setelah jendela inspeksi (integration test worker `src/oracle/oracle.int.test.ts`: attestation terkirim lewat relayer, lalu jam Anvil dimajukan melewati jendela inspeksi dan keeper mengirim `finalizeAfterInspection` sampai `released`; e2e `tracking.spec.ts` mengikuti resi yang sama di browser)
- [x] `DEMO-INVALID` → sengketa terbuka otomatis dengan alasan `invalid_shipment` (integration test: indexer membuat baris `disputes` tanpa `opened_by_user_id`, `shipments.status = invalid`, status chain `Disputed`)
- [x] `DEMO-LOST` → setelah jendela pengiriman, pembeli bisa membuka sengketa (integration test: `openDispute` revert `TooEarly` sebelum jendela dan berhasil setelah jam Anvil dimajukan; oracle tidak pernah membuat attestation)
- [x] Tanda tangan oracle cocok dengan fixture lintas bahasa (`src/oracle/attestation.test.ts` mereproduksi digest dan kedua tanda tangan `DeliveryAttestation` di `contracts/test/fixtures/eip712.json`, yang juga diverifikasi test Foundry)

### Catatan

- Kota tujuan diisi penjual bersama resi (opsional) dan disimpan di `shipments.destination_city`, kolom yang sudah ada, jadi tidak ada migrasi baru. Selama tx `markShipped` belum tercatat, kota bisa dikoreksi dengan resi yang sama; pembeli melihat kota itu di halaman transaksi.
- Aturan penilaian resi, masa berlaku tanda tangan, dan kapan pelacakan berhenti ada di [02-ARSITEKTUR.md](02-ARSITEKTUR.md#alur-2-pengiriman-sampai-dana-cair). Ringkasnya: resi yang ditolak kurir, dibuat lebih dari 3 jam sebelum didanai (waktu tanpa zona dibaca WIB), atau kotanya tidak cocok (pencocokan longgar) → `Invalid`; resi yang belum dikenal kurir dianggap belum ada kabar. Pelacakan berhenti setelah 2 × jendela pengiriman sejak dikirim, atau bila `trackingHash` di chain berbeda dengan database (dicatat sebagai error).
- `MockCourierProvider` tidak melaporkan tanggal resi dibuat atau kota tujuan, karena jam Anvil bisa jauh di depan jam dinding. Kedua pemeriksaan itu diuji lewat unit test `verdict.test.ts` dan integration test dengan kurir tiruan. Hitungan 60 detik `DEMO-OK` disimpan di memori worker dan mulai lagi bila worker di-restart.
- Adapter `binderbyte` masih kerangka: diuji dengan `fetch` tiruan, belum terhadap API langsung. JNE di Binderbyte juga meminta lima digit terakhir nomor HP (`number`), yang belum dikumpulkan Rekberin, jadi resi JNE mungkin tidak bisa dilacak lewat adapter ini. Kunci API dan resi tidak pernah masuk pesan error atau log.
- Tanda tangan oracle berlaku 24 jam. Bila relayer macet lebih lama, tx attestation gagal dengan `SignatureExpired`; idempotency key `delivery_attestation:<deal id>` mencegah baris kedua, jadi attestation perlu ditandatangani ulang secara manual. Belum ada tanda tangan ulang otomatis.
- `ORACLE_PRIVATE_KEY` di worker opsional: tanpa kunci itu (atau tanpa `ENCRYPTION_KEY`), worker memberi peringatan dan tidak melacak resi. Worker juga memberi peringatan bila alamat oracle belum punya `ORACLE_ROLE`. `COURIER_PROVIDER=binderbyte` mewajibkan `COURIER_API_KEY`.
- `DealTimeParams` di `packages/shared` mendapat `trackingInterval` (15 detik di demo, 30 menit di produksi), dipakai oracle dan teks di web.
- API: tampilan transaksi kini memuat kota tujuan, waktu cek terakhir, dan 100 event kurir terbaru. Di `GET /d/:code` hanya pihak transaksi yang mendapatkannya, karena riwayat kurir bisa menyebut nama penerima; `GET /deals/:id` juga melayani panelis dan admin, dengan catatan audit. Endpoint baru `GET /me/notifications` dan `POST /me/notifications/read` untuk lonceng notifikasi.
- Web: timeline "Pelacakan paket" di halaman transaksi, field "Kota tujuan (opsional)" di form resi, dan lonceng notifikasi di header (dicek tiap 10 detik). Titik terbaru di timeline mengikuti status chain, jadi langsung hijau begitu attestation tercatat, walau indexer belum menyusul.
- E2E `tracking.spec.ts` memakai oracle sungguhan di stack e2e: worker mendapat kunci oracle acak yang diberi `ORACLE_ROLE` saat setup, dan kurir mock. Test ini lebih lama dari yang lain karena paket `DEMO-OK` baru sampai 60 detik setelah cek pertama.
- Job `oracle.track` yang antre sejak Fase 3 sekarang punya handler. Di database pengembangan, job lama untuk transaksi yang bukan lagi `shipped` langsung berhenti saat worker berjalan.
- Cek akhir: `pnpm check` hijau (unit test shared 70, API 38, worker 132, web 20; Foundry 189; Wasit pytest), `pnpm test:int` hijau (worker 45 test, termasuk 8 test oracle), dan `pnpm test:e2e` hijau (3 test dalam 2,1 menit, `tracking.spec.ts` sekitar 1,3 menit).

## Fase 6 — Sengketa + Wasit (minggu 10–12)

Hasil: bukti, agent Wasit, banding, panel. Commit: `feat(wasit): AI dispute resolution and appeals (phase 6)`, tag `fase-6`.

### Pekerjaan

- [ ] API + web: form sengketa (alasan dan deskripsi → `reasonHash` JCS), tx `openDispute`, unggah bukti (presigned, whitelist MIME, ≤ 50 MB), tombol "Bukti lengkap", tampilan putusan, `appeal`, dan `escalate`
- [ ] `docs/kebijakan-sengketa.md`: kebijakan sengketa berbahasa Indonesia dengan pasal bernomor per kategori alasan; `uv run wasit-embed-policy` memotong dan meng-embed kebijakan ke `policy_chunks`
- [ ] `services/wasit`: job runner Python (`SKIP LOCKED`, perilaku sama dengan versi TypeScript); `evidence.process` (hapus EXIF, SHA-256, hash perseptual, tandai duplikat); graf LangGraph 6 langkah sesuai tabel "Desain Wasit"; putusan JSON → JCS → keccak256 → MinIO dan `rulings` → tanda tangan `Ruling` → `chain_txs`, dengan catatan `wasit_runs`; `WASIT_LLM_MODE=mock` untuk test
- [ ] Evaluasi: 60 kasus sintetis berlabel di `services/wasit/evals/cases/` (6 kategori × 10, termasuk kasus prompt injection) dan `uv run wasit-eval` yang menulis laporan ke `docs/evals/`
- [ ] Panel: antrean `PanelReview` untuk panelis, tampilan bukti + putusan Wasit, dan form putusan final → `resolveByPanel` dari wallet panel

### Selesai bila

- [ ] `pytest` lolos (guardrails, skema, JCS, tanda tangan, bukti berisi instruksi ditandai dan dirujuk ke panel)
- [ ] e2e sengketa dengan LLM mock lolos: bukti → putusan → `finalizeRuling`, dan jalur banding → `resolveByPanel`
- [ ] `uv run wasit-eval` dengan model asli: akurasi ≥ 80% dan recall rujukan panel 100% (laporan dilampirkan)

### Gate G3

- [ ] Akurasi Wasit ≥ 80% di set evaluasi

## Fase 7 — Kualitas (minggu 13–14)

Hasil: skor risiko, OpenTelemetry, CI penuh, hardening. Gate: tidak ada. Commit: `chore: observability, CI, hardening (phase 7)`, tag `fase-7`.

### Pekerjaan

- [ ] Skor risiko v1 berbasis aturan di `services/wasit` (`/risk/score`), dipanggil API, disimpan di `risk_assessments`, dan tampil sebagai badge + 3 alasan di halaman pembayaran; test per sinyal
- [ ] OpenTelemetry di web, API, worker, dan Wasit; `traceparent` mengalir lewat `jobs`; dashboard Grafana (antrean, lag indexer, relayer, latensi/biaya/keyakinan Wasit) diprovision dari `infra/`
- [ ] CI penuh: kontrak (fmt, build, test profil `ci`, coverage, slither), TypeScript (lint, typecheck, test), Python (ruff, mypy, pytest), e2e Playwright dengan Docker Compose
- [ ] Hardening: rate limit, header keamanan, batas ukuran body, audit dependensi (`pnpm audit`, `pip-audit`), review akses bukti dan `audit_logs`
- [ ] Jalan damai (US-13) bila waktu cukup: usulan, dua tanda tangan `Settlement`, relayer mengirim `settle`

### Selesai bila

- [ ] Satu trace di Grafana Tempo menyambung dari request "Bayar" di web sampai proyeksi indexer (trace ID dan daftar span ditunjukkan)
- [ ] Semua job CI hijau di GitHub
- [ ] Tidak ada temuan high dari audit dependensi

## Fase 8 — Rilis (minggu 15–16)

Hasil: Base Sepolia, login tanpa wallet, demo, video. Commit: `feat: public demo on Base Sepolia (phase 8)`, tag `fase-8`.

### Pekerjaan

- [ ] Deploy kontrak ke Base Sepolia (84532) dengan parameter demo, verifikasi di sepolia.basescan.org, simpan `deployments/84532.json`
- [ ] Deploy API, worker, dan Wasit sebagai container; web ke Vercel; Postgres terkelola dengan pgvector; storage S3-compatible; langkahnya ditulis di `docs/DEPLOY.md`
- [ ] Login tanpa wallet (US-16): pilih penyedia embedded wallet + smart account + paymaster yang mendukung Base Sepolia, tulis ADR-011, dan pastikan tanda tangan ERC-1271 lolos di `fund` dan `settle`
- [ ] Data demo (seed) dan skrip demo 3 menit: buat tautan → bayar → kirim (`DEMO-OK`) → cair; lalu satu sengketa → putusan Wasit
- [ ] README final: pitch, screenshot atau GIF, diagram, tautan demo, ADR, laporan evaluasi, cara menjalankan lokal

### Selesai bila

- [ ] Demo publik berjalan end-to-end di Base Sepolia
- [ ] Checklist keamanan akhir (kunci per peran, tidak ada rahasia di repo, role kontrak benar) terdokumentasi di `docs/DEPLOY.md`

### Gate G4

- [ ] Demo publik + video 3 menit

## Catatan
