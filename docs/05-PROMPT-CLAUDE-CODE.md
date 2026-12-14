# 05 — Prompt eksekusi Claude Code

Proyek dikerjakan dalam 9 fase. Setiap fase dijalankan di satu sesi Claude Code, dimulai dari plan mode, dan baru dilanjutkan setelah semua cek di fase itu lulus.

## Persiapan (sekali saja)

Prasyarat di komputer: Git, Docker, Node.js LTS + pnpm, Python + uv, Foundry, dbmate, dan Claude Code yang sudah login.

```bash
mkdir rekberin && cd rekberin && git init
mkdir docs
cp /path/ke/rekberin-docs/0*.md docs/
cp /path/ke/rekberin-docs/CLAUDE.md .
claude
```

`CLAUDE.md` harus ada di root repo supaya Claude Code memuatnya otomatis di setiap sesi. Lima dokumen spesifikasi ada di `docs/`, dan `CLAUDE.md` menyuruh Claude membacanya sebelum bekerja.

## Cara memakai prompt

1. Mulai setiap fase di sesi baru, atau jalankan `/clear` dulu, supaya konteks bersih.
2. Masuk plan mode: tekan `Shift+Tab` sampai status bar menampilkan `⏸ plan mode on`, atau jalankan `claude --permission-mode plan`.
3. Tempel prompt fase. Baca rencananya, koreksi bila perlu, lalu setujui.
4. Setelah selesai, minta bukti berupa perintah yang dijalankan dan output-nya. Jalankan `/code-review` agar diff ditinjau subagent yang belum melihat percakapan.
5. Commit, beri tag `fase-N`, lalu lanjut ke fase berikutnya.

Tips:

- Untuk fase panjang, pasang target dengan `/goal`, misalnya `/goal forge test dan forge coverage lulus dengan coverage baris RekberinEscrow ≥ 95%`.
- Bila Claude menyimpang dua kali, jalankan `/clear` dan tulis ulang prompt dengan koreksinya, daripada mengoreksi untuk ketiga kalinya.
- Rujuk file dengan `@`, misalnya `@docs/03-DESAIN-KONTRAK.md`.
- Lanjutkan sesi terakhir dengan `claude --continue`.

Panduan resmi: [Best practices](https://code.claude.com/docs/en/best-practices.md) dan [Common workflows](https://code.claude.com/docs/en/common-workflows.md).

## Fase 0 — Fondasi monorepo (minggu 1)

```text
Baca CLAUDE.md dan semua file di docs/. Kita mengerjakan Fase 0: fondasi monorepo, tanpa fitur bisnis.

Kerjakan:
1. pnpm workspace + Turborepo dengan apps/web (Next.js App Router), apps/api (NestJS), apps/worker (Node.js TypeScript), packages/shared, packages/db. TypeScript strict, ESLint, Prettier, Vitest.
2. contracts/: proyek Foundry dengan OpenZeppelin Contracts 5. Salin kode IRekberinEscrow.sol dan RekberinTypes.sol dari docs/03-DESAIN-KONTRAK.md apa adanya ke contracts/src/interfaces/ dan contracts/src/libraries/. Buat profil foundry `default` (fuzz 256 run) dan `ci` (fuzz 1000 run, invariant 10000 run).
3. Salin migrasi SQL dari docs/04-SKEMA-DATABASE.md apa adanya ke db/migrations/20261214000001_init.sql. packages/db berisi klien Kysely dan tipe dari kysely-codegen.
4. services/wasit/: proyek Python dengan uv (FastAPI, pydantic v2, psycopg 3, ruff, mypy, pytest), endpoint /health, dan satu smoke test.
5. infra/docker-compose.yml: Postgres 16 dengan pgvector, MinIO (bucket rekberin-media dan rekberin-evidence dibuat otomatis), Anvil, Mailpit, grafana/otel-lgtm. Semua dengan healthcheck.
6. .env.example berisi semua variabel di docs/02-ARSITEKTUR.md bagian "Variabel lingkungan", tanpa nilai rahasia. .gitignore mencakup .env.
7. Script root: pnpm dev, pnpm check (lint + typecheck + test TypeScript + forge test + pytest), pnpm db:migrate, pnpm db:codegen. Bila nama script berbeda, perbarui bagian "Perintah" di CLAUDE.md.
8. .github/workflows/ci.yml dengan job contracts, typescript, dan python yang sudah berjalan.
9. docs/adr/001 sampai 010: satu file per baris tabel ADR di docs/02-ARSITEKTUR.md (konteks, keputusan, konsekuensi). docs/PROGRESS.md berisi checklist Fase 0–8. README.md singkat: pitch, cara menjalankan, tautan ke docs/.

Selesai bila (jalankan dan tunjukkan output-nya):
- docker compose up -d → semua service healthy
- pnpm db:migrate lolos dan pnpm db:codegen menghasilkan tipe
- forge build lolos
- pnpm check hijau
Perbarui docs/PROGRESS.md lalu commit "chore: bootstrap monorepo (phase 0)".
```

## Fase 1 — Smart contract (minggu 1–4)

```text
Fase 1: smart contract. Baca docs/03-DESAIN-KONTRAK.md secara penuh; dokumen itu spesifikasi yang mengikat.

Kerjakan:
1. contracts/src/MockIDR.sol: ERC20 + ERC20Permit, nama "Mock Rupiah", simbol mIDR, 2 desimal, faucet() maksimal 10.000.000 mIDR (1.000.000.000 unit) per alamat per 24 jam.
2. contracts/src/RekberinEscrow.sol `is IRekberinEscrow`: implementasikan setiap fungsi persis sesuai tabel transisi, aturan implementasi, dan NatSpec interface. Pakai RekberinTypes untuk typehash, dealId, dan split. OpenZeppelin: AccessControl, Pausable, EIP712, ReentrancyGuard, SafeERC20, SignatureChecker, ECDSA. Constructor: (admin, treasury, minWindow, maxWindow, feeBps, rulingTimeout, appealWindow, panelTimeout).
3. Test:
   - Unit test per fungsi: jalur sukses, setiap custom error, dan event (vm.expectEmit).
   - Fuzz test: split, batas waktu tepat di tepi (>= dan <), deadline tanda tangan.
   - Invariant test INV-1 sampai INV-7 dengan handler beraktor pembeli, penjual, oracle, Wasit, panel, orang asing, plus vm.warp.
   - Fixture contracts/test/fixtures/eip712.json: input dan digest yang diharapkan untuk Offer, DeliveryAttestation, Ruling, Settlement. Fixture ini dipakai ulang oleh TypeScript dan Python.
4. script/Deploy.s.sol: deploy MockIDR + RekberinEscrow, grant role dari env, setTokenAllowed(mIDR, true), tulis contracts/deployments/{chainId}.json. Jalankan ke Anvil.
5. Ekspor ABI ke packages/shared/src/abi/ dan buat packages/shared/src/eip712.ts (tipe + domain) beserta test Vitest yang mencocokkan digest dengan fixture.

Selesai bila (tunjukkan output):
- forge fmt --check dan forge build lolos
- forge test lolos, dan FOUNDRY_PROFILE=ci forge test lolos (invariant 10000 run)
- forge coverage: baris RekberinEscrow ≥ 95%
- slither . tanpa temuan high atau medium; setiap false positive dijelaskan di ADR
- deploy ke Anvil berhasil dan file deployments terbentuk
Perbarui docs/PROGRESS.md lalu commit "feat(contracts): escrow state machine (phase 1)". Ini Gate G1.
```

## Fase 2 — Database + API inti (minggu 5–6)

```text
Fase 2: API inti. Baca docs/02-ARSITEKTUR.md (Alur 1, Konvensi data, Keamanan off-chain) dan docs/04-SKEMA-DATABASE.md.

Kerjakan di apps/api (NestJS):
1. Env tervalidasi zod, modul health, OpenAPI di /docs, log pino JSON, format error yang konsisten.
2. Auth SIWE: GET /auth/nonce, POST /auth/verify (verifikasi pesan SIWE, nonce sekali pakai di auth_nonces), sesi cookie httpOnly (token disimpan sebagai hash di sessions), POST /auth/logout, CSRF untuk request yang mengubah data.
3. Deals:
   - POST /deals: draft dengan validasi (nominal Rp10.000–Rp50.000.000, judul, deskripsi, kategori, jendela waktu sesuai DEMO_MODE); buat dealRef acak, public_code, terms kanonik (JCS), termsHash, onchain_deal_id.
   - POST /deals/:id/media: presigned PUT ke MinIO; SHA-256 foto masuk ke terms.
   - GET /deals/:id/offer: typed data EIP-712 Offer dari packages/shared.
   - POST /deals/:id/offer-signature: verifikasi tanda tangan penjual (viem verifyTypedData), simpan, ubah status ke awaiting_payment.
   - GET /d/:code (publik) dan GET /me/deals.
   - Job keeper untuk offer kedaluwarsa → status expired.
4. Enkripsi aplikasi (AES-256-GCM) dan HMAC di packages/shared/src/crypto.ts, lengkap dengan test.
5. Guard otorisasi per transaksi (pembeli, penjual, panelis, admin) dan audit_logs untuk aksi sensitif.

Selesai bila:
- Unit test (validasi, JCS + keccak256, crypto) dan integration test terhadap Postgres dari Docker lolos
- Test otomatis: login SIWE dengan akun Anvil → buat draft → tanda tangani offer → GET /d/:code mengembalikan data yang benar
- pnpm check hijau
Perbarui docs/PROGRESS.md lalu commit "feat(api): auth and deal offers (phase 2)".
```

## Fase 3 — Worker: antrean, indexer, relayer, keeper (minggu 6–7)

```text
Fase 3: worker. Baca docs/02-ARSITEKTUR.md bagian "Worker" serta docs/04-SKEMA-DATABASE.md bagian "Proyeksi event" dan "Query penting".

Kerjakan di apps/worker:
1. Job runner generik: dequeue SKIP LOCKED, concurrency per queue, backoff, status dead, reclaim job macet, idempotency key, propagasi traceparent. Fungsi enqueue ada di packages/db agar dipakai juga oleh API.
2. Indexer: getLogs per rentang ≤ 2000 blok sampai latest − CONFIRMATIONS; simpan chain_events secara idempoten; deteksi reorg lewat hash blok di chain_cursors; rollback (removed = true) lalu proyeksi ulang. Proyeksi adalah fungsi murni dari urutan event per deal, mengikuti tabel "Proyeksi event", lalu membuat job turunan.
3. Relayer: proses chain_txs (simulasi eth_call, nonce berurutan, kirim, tunggu receipt, bump gas, status confirmed/reverted/failed).
4. Keeper: job keeper.scan tiap menit untuk finalizeAfterInspection, finalizeRuling, dan forceSplit lewat chain_txs dengan idempotency_key, plus notifikasi saat jendela kirim lewat.
5. Notifier: notifications in-app dan email lewat SMTP (Mailpit di lokal), template Bahasa Indonesia.

Selesai bila (integration test dengan Anvil + Postgres, tunjukkan output):
- fund lewat skrip viem → status deals menjadi funded dalam ≤ 30 detik
- event yang sama diproses dua kali → hasil tetap sama
- reorg disimulasikan (snapshot/revert Anvil lalu blok berbeda) → event lama ditandai removed dan proyeksi benar
- finalizeAfterInspection terkirim otomatis setelah waktu dimajukan (evm_increaseTime)
- pnpm check hijau
Perbarui docs/PROGRESS.md lalu commit "feat(worker): jobs, indexer, relayer, keeper (phase 3)".
```

## Fase 4 — Web: alur transaksi (minggu 7–8)

```text
Fase 4: web. Baca docs/01-PRD.md (US-01 sampai US-08 dan US-12) serta docs/02-ARSITEKTUR.md Alur 1 dan 2.

Kerjakan di apps/web (Next.js App Router, Tailwind, wagmi + viem, teks UI Bahasa Indonesia):
1. Login SIWE; konfigurasi chain Anvil dan Base Sepolia; tombol faucet mIDR di mode demo.
2. Penjual: form buat tautan (foto, harga dalam rupiah, kategori, jendela waktu), tanda tangan Offer, halaman bagikan tautan.
3. Pembeli: halaman /d/[code] dengan ringkasan terms, tempat skor risiko, approve + fund, dan status langkah demi langkah.
4. Penjual: input kurir + resi → API → tx markShipped.
5. Pembeli: tombol "Barang sesuai" (release) dan "Batalkan" (cancelUnshipped) setelah jendela kirim lewat. Penjual: refund sukarela.
6. Dashboard "Transaksi saya" dan halaman saldo dengan withdraw.
7. Format rupiah konsisten (Rp6.500.000); konversi unit mIDR hanya lewat satu util.

Selesai bila:
- Playwright e2e dengan wallet uji (wagmi mock connector + akun Anvil) lolos dalam mode demo: buat tautan → bayar → kirim → release → withdraw
- pnpm check hijau
Perbarui docs/PROGRESS.md lalu commit "feat(web): deal happy path (phase 4)". Ini Gate G2.
```

## Fase 5 — Oracle resi + keeper (minggu 9–10)

```text
Fase 5: oracle. Baca docs/02-ARSITEKTUR.md Alur 2 dan docs/03-DESAIN-KONTRAK.md bagian DeliveryAttestation.

Kerjakan:
1. Interface CourierProvider: track(kurir, resi) → status ternormalisasi + riwayat. MockCourierProvider dengan awalan DEMO-OK, DEMO-LOST, DEMO-INVALID. Kerangka adapter penyedia nyata di balik COURIER_PROVIDER, dengan rate limit dan retry.
2. Job oracle.track: jadwal ulang (30 menit di produksi, 15 detik di demo), simpan shipment_events, tanda tangani DeliveryAttestation dengan ORACLE_PRIVATE_KEY (viem signTypedData, tipe dari packages/shared), lalu buat chain_txs.
3. Validasi resi: resi yang dibuat sebelum transaksi didanai atau kota tujuan yang tidak cocok → status Invalid.
4. UI: timeline pelacakan di halaman transaksi, notifikasi "paket sampai" dan "dana cair".

Selesai bila (test otomatis):
- DEMO-OK → Delivered → keeper mencairkan dana setelah jendela inspeksi
- DEMO-INVALID → sengketa terbuka otomatis dengan alasan invalid_shipment
- DEMO-LOST → setelah jendela pengiriman, pembeli bisa membuka sengketa
- tanda tangan oracle cocok dengan fixture lintas bahasa
Perbarui docs/PROGRESS.md lalu commit "feat(oracle): courier tracking and attestations (phase 5)".
```

## Fase 6 — Sengketa, Wasit, banding (minggu 10–12)

```text
Fase 6: sengketa dan Wasit. Baca docs/02-ARSITEKTUR.md (Alur 3, Desain Wasit, Keamanan off-chain) dan docs/03-DESAIN-KONTRAK.md (Ruling, escalate, appeal, panel).

Kerjakan:
1. API + web: form sengketa (alasan dan deskripsi → reasonHash JCS), tx openDispute, unggah bukti (presigned, whitelist MIME, ≤ 50 MB), tombol "Bukti lengkap", tampilan putusan, appeal, dan escalate.
2. docs/kebijakan-sengketa.md: kebijakan sengketa berbahasa Indonesia dengan pasal bernomor per kategori alasan. Perintah uv run wasit-embed-policy memotong dan meng-embed kebijakan ke policy_chunks.
3. services/wasit:
   - Job runner Python (SKIP LOCKED, perilaku sama dengan versi TypeScript).
   - evidence.process: hapus EXIF (Pillow; ffmpeg -map_metadata -1 untuk video), SHA-256, hash perseptual, tandai duplikat.
   - Graf LangGraph 6 langkah persis seperti tabel "Desain Wasit"; model dari env; prompt di prompts/wasit_v1.md; bukti dibungkus tag <evidence>; output skema pydantic; guardrails deterministik.
   - Putusan: JSON → JCS → keccak256 → simpan ke MinIO dan rulings → tanda tangani Ruling (eth-account, cocok dengan fixture) → chain_txs. Catat wasit_runs (token, biaya, trace).
   - WASIT_LLM_MODE=mock untuk test (respons terekam).
4. Evaluasi: 60 kasus sintetis berlabel di services/wasit/evals/cases/ (6 kategori × 10, termasuk kasus prompt injection) dan perintah uv run wasit-eval yang menulis laporan ke docs/evals/.
5. Panel: antrean PanelReview untuk panelis, tampilan bukti + putusan Wasit, dan form putusan final → resolveByPanel dari wallet panel.

Selesai bila:
- pytest lolos (guardrails, skema, JCS, tanda tangan, bukti berisi instruksi ditandai dan dirujuk ke panel)
- e2e sengketa dengan LLM mock lolos: bukti → putusan → finalizeRuling, dan jalur banding → resolveByPanel
- uv run wasit-eval dengan model asli: akurasi ≥ 80% dan recall rujukan panel 100% (lampirkan laporannya)
Perbarui docs/PROGRESS.md lalu commit "feat(wasit): AI dispute resolution and appeals (phase 6)". Ini Gate G3.
```

## Fase 7 — Kualitas: risiko, observability, CI, hardening (minggu 13–14)

```text
Fase 7: kualitas. Baca docs/02-ARSITEKTUR.md (Skor risiko, Observability, Keamanan off-chain, Lingkungan dan CI).

Kerjakan:
1. Skor risiko v1 berbasis aturan di services/wasit (/risk/score), dipanggil API, disimpan di risk_assessments, dan tampil sebagai badge + 3 alasan di halaman pembayaran. Test per sinyal.
2. OpenTelemetry di web, API, worker, dan Wasit; traceparent mengalir lewat jobs; dashboard Grafana (antrean, lag indexer, relayer, latensi/biaya/keyakinan Wasit) diprovision dari infra/.
3. CI penuh: kontrak (fmt, build, test profil ci, coverage, slither), TypeScript (lint, typecheck, test), Python (ruff, mypy, pytest), e2e Playwright dengan Docker Compose.
4. Hardening: rate limit, header keamanan, batas ukuran body, audit dependensi (pnpm audit, pip-audit), review akses bukti dan audit_logs.
5. Jalan damai (US-13) bila waktu cukup: usulan, dua tanda tangan Settlement, relayer mengirim settle.

Selesai bila:
- satu trace di Grafana Tempo menyambung dari request "Bayar" di web sampai proyeksi indexer (tunjukkan trace ID dan daftar span-nya)
- semua job CI hijau di GitHub
- tidak ada temuan high dari audit dependensi
Perbarui docs/PROGRESS.md lalu commit "chore: observability, CI, hardening (phase 7)".
```

## Fase 8 — Rilis demo (minggu 15–16)

```text
Fase 8: rilis. Baca docs/01-PRD.md (Metrik sukses) dan docs/02-ARSITEKTUR.md (Lingkungan dan CI).

Kerjakan:
1. Deploy kontrak ke Base Sepolia (84532) dengan parameter demo, verifikasi di sepolia.basescan.org, simpan deployments/84532.json.
2. Deploy API, worker, dan Wasit sebagai container; web ke Vercel; Postgres terkelola dengan pgvector; storage S3-compatible. Tulis langkahnya di docs/DEPLOY.md.
3. Login tanpa wallet (US-16): pilih penyedia embedded wallet + smart account + paymaster yang mendukung Base Sepolia (cek juga status account abstraction native Base di https://docs.base.org/upgrades/overview), lalu tulis ADR-011. Pastikan tanda tangan ERC-1271 lolos di fund dan settle.
4. Data demo (seed) dan skrip demo 3 menit: buat tautan → bayar → kirim (DEMO-OK) → cair; lalu satu sengketa → putusan Wasit.
5. README final: pitch, screenshot atau GIF, diagram, tautan demo, ADR, laporan evaluasi, cara menjalankan lokal.

Selesai bila:
- demo publik berjalan end-to-end di Base Sepolia
- checklist keamanan akhir (kunci per peran, tidak ada rahasia di repo, role kontrak benar) terdokumentasi di docs/DEPLOY.md
Perbarui docs/PROGRESS.md lalu commit "feat: public demo on Base Sepolia (phase 8)". Ini Gate G4.
```

## Prompt bantu

```text
Review diff fase ini terhadap docs/03-DESAIN-KONTRAK.md dan docs/04-SKEMA-DATABASE.md. Cari pelanggaran aturan di CLAUDE.md, bug, dan test yang hilang. Jangan ubah kode; tulis temuan dulu, urut dari yang paling berisiko.
```

```text
Test ini gagal berulang. Jelaskan akar masalahnya dengan bukti (log, nilai variabel, langkah reproduksi) sebelum mengubah kode.
```

```text
Bandingkan implementasi saat ini dengan docs/PROGRESS.md dan roadmap di docs/01-PRD.md. Apa yang tertinggal, dan apa risiko terbesar untuk gate berikutnya?
```
