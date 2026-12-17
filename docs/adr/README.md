# Catatan keputusan arsitektur (ADR)

Setiap ADR mencatat satu keputusan desain Rekberin dengan struktur yang sama: konteks, keputusan, konsekuensi, dan rujukan ke spesifikasi. Tabel asalnya ada di [02-ARSITEKTUR.md](../02-ARSITEKTUR.md#keputusan-arsitektur-adr).

| ADR | Judul | Ringkasan |
| --- | --- | --- |
| 001 | [Kontrak tidak upgradeable](001-kontrak-tidak-upgradeable.md) | Aturan dana tidak bisa diubah sepihak; perbaikan berarti deploy versi baru |
| 002 | [Pull payment (saldo + `withdraw`)](002-pull-payment.md) | Penerima yang revert tidak bisa mengunci penyelesaian transaksi |
| 003 | [Oracle dan Wasit menandatangani pesan EIP-712, relayer yang mengirim](003-tanda-tangan-eip712-dan-relayer.md) | Penanda tangan terpisah dari pembayar gas; anti-replay lewat domain, `dealId`, dan `deadline`; siap multi-oracle |
| 004 | [`Offer` ditandatangani penjual](004-offer-ditandatangani-penjual.md) | Terms terikat secara kriptografis; tidak ada transaksi palsu atas nama penjual |
| 005 | [Postgres sebagai antrean (`SKIP LOCKED`) + outbox `chain_txs`](005-postgres-antrean-dan-outbox.md) | Atomik dengan data bisnis, bisa dipakai TypeScript dan Python, satu dependensi lebih sedikit |
| 006 | [Indexer buatan sendiri](006-indexer-buatan-sendiri.md) | Menunjukkan idempotensi dan penanganan reorg; Ponder jadi cadangan bila waktu mepet |
| 007 | [TypeScript untuk web, API, worker; Python untuk AI](007-typescript-dan-python.md) | Satu bahasa untuk mayoritas kode; ekosistem AI ada di Python |
| 008 | [Wasit hanya memilih 5 tingkat pembagian](008-wasit-lima-tingkat-pembagian.md) | Putusan lebih konsisten dan mudah dievaluasi; ditegakkan juga di kontrak |
| 009 | [SQL murni + dbmate untuk migrasi, Kysely untuk tipe TypeScript](009-sql-murni-dbmate-kysely.md) | Satu skema untuk dua bahasa, tanpa ORM yang memiliki skema |
| 010 | [Testnet + mIDR](010-testnet-dan-midr.md) | Batasan regulasi (lihat [01-PRD.md](../01-PRD.md#asumsi-regulasi)) |
| 012 | [Temuan Slither yang diterima](012-temuan-slither-yang-diterima.md) | Dua false positive medium dibungkam di barisnya; CI gagal pada temuan medium baru |

ADR-011 dipesan untuk penyedia login tanpa wallet di Fase 8, sesuai [05-PROMPT-CLAUDE-CODE.md](../05-PROMPT-CLAUDE-CODE.md#fase-8--rilis-demo-minggu-1516).

## Kapan menambah ADR

Tambahkan ADR baru, dengan nomor berikutnya yang belum dipakai atau dipesan dan struktur yang sama, setiap kali muncul keputusan desain yang belum tercatat di sini. Bila keputusan yang sudah ada berubah, perbarui dokumen di `docs/` dan ADR-nya di commit yang sama, sesuai [CLAUDE.md](../../CLAUDE.md).
