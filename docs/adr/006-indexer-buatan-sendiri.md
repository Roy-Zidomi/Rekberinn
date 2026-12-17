# ADR-006: Indexer buatan sendiri

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Chain adalah sumber kebenaran untuk uang dan status escrow; database hanya menyimpan proyeksinya. Komponen yang menyalin event kontrak ke database menentukan apakah proyeksi itu bisa dipercaya. Ia harus aman dijalankan ulang, tahan reorg, dan cukup cepat: PRD menargetkan status on-chain tersinkron ≤ 30 detik setelah konfirmasi.

Alternatifnya adalah Ponder, framework indexer siap pakai. Memakainya lebih cepat, tetapi idempotensi dan penanganan reorg lalu ada di dalam framework, bukan di kode proyek. Tujuan keempat PRD adalah kualitas engineering yang bisa diperiksa, dan dua mekanisme itu termasuk yang ingin ditunjukkan. Yang diindeks juga hanya satu kontrak, `RekberinEscrow`, dengan proyeksi yang sudah ditabelkan per event.

## Keputusan

Indexer ditulis sendiri sebagai salah satu peran di `apps/worker` (Node.js, TypeScript, viem).

- Membaca `eth_getLogs` per rentang maksimal 2.000 blok sampai `latest − CONFIRMATIONS`.
- Menyimpan log mentah ke `chain_events` dengan `ON CONFLICT (chain_id, tx_hash, log_index) DO NOTHING`.
- Menyimpan blok terakhir dan hash-nya di `chain_cursors`. Sebelum membaca rentang baru, hash itu dibandingkan dengan hash di chain. Bila berbeda (reorg), event sejak blok yang berubah ditandai `removed = true`, lalu proyeksi setiap transaksi terdampak dihitung ulang dari event yang tersisa.
- Proyeksi adalah fungsi murni dari urutan event per transaksi dan mengikuti tabel "Proyeksi event". Setelah memproyeksikan event, indexer membuat job turunan seperti `notify.send`, `oracle.track`, dan `dispute.opened`.
- Hanya indexer yang menulis kolom proyeksi on-chain di `deals` (`status` on-chain, `*_at`, `buyer_address`, `fee_bps`, `final_buyer_bps`).
- Ponder menjadi cadangan bila waktu mepet.

## Konsekuensi

**Lebih mudah**

- Idempotensi dan penanganan reorg ada di kode proyek dan bisa diuji langsung. Kriteria Fase 3 meminta event yang sama diproses dua kali dengan hasil tetap, dan reorg yang disimulasikan dengan snapshot/revert Anvil.
- Event mentah, proyeksi, dan job turunan ditulis ke skema proyek sendiri lewat `packages/db`.
- Karena proyeksi adalah fungsi murni dari event, proyeksi bisa dihitung ulang dari `chain_events` kapan saja.

**Lebih sulit**

- Lebih banyak kode yang harus ditulis dan diuji sendiri: pembacaan per rentang blok, kursor, deteksi reorg, rollback, dan urutan penerapan event (`deals.last_event_id`).
- Latensi sinkron bergantung pada `CONFIRMATIONS` dan pada seberapa sering indexer membaca. Target ≤ 30 detik diuji di Fase 3, dan lag indexer (dalam blok) menjadi metrik.

**Risiko dan mitigasi**

- Jadwal Fase 3 (minggu 6–7) meleset. Mitigasi: beralih ke Ponder. Bila itu terjadi, aturan "hanya indexer yang menulis proyeksi" dan tabel "Proyeksi event" tetap berlaku, dan ADR ini diperbarui di commit yang sama.
- Bug proyeksi membuat database menyimpang dari chain. Dana tetap aman, karena kontrak memeriksa status sendiri di setiap fungsi dan API tidak pernah menulis status dana. Yang terdampak adalah tampilan dan aksi otomatis seperti keeper dan notifikasi, sampai proyeksi diperbaiki dan dihitung ulang.

## Rujukan

- [01-PRD.md, "Tujuan dan batasan"](../01-PRD.md#tujuan-dan-batasan) dan ["Kebutuhan non-fungsional"](../01-PRD.md#kebutuhan-non-fungsional)
- [02-ARSITEKTUR.md, "Prinsip"](../02-ARSITEKTUR.md#prinsip) dan ["Worker: indexer, relayer, keeper"](../02-ARSITEKTUR.md#worker-indexer-relayer-keeper)
- [04-SKEMA-DATABASE.md, "Status transaksi"](../04-SKEMA-DATABASE.md#status-transaksi), ["Proyeksi event"](../04-SKEMA-DATABASE.md#proyeksi-event), dan ["Query penting"](../04-SKEMA-DATABASE.md#query-penting)
- [05-PROMPT-CLAUDE-CODE.md](../05-PROMPT-CLAUDE-CODE.md): pekerjaan dan kriteria selesai Fase 3
