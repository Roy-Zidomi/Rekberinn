# ADR-005: Postgres sebagai antrean (`SKIP LOCKED`) + outbox `chain_txs`

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Banyak pekerjaan berjalan di luar siklus request: pelacakan resi (`oracle.track`), pemrosesan bukti (`evidence.process`), analisis sengketa (`wasit.analyze`), pemindaian batas waktu (`keeper.scan`), notifikasi (`notify.send`), dan pengiriman tx ke chain. Pekerjaan itu dibuat oleh API, worker, dan Wasit, dalam dua bahasa, dan hampir selalu lahir bersamaan dengan perubahan data bisnis. Contohnya, indexer memproyeksikan event sekaligus membuat job notifikasi, dan Wasit menyimpan putusan sekaligus meminta tx `submitRuling`.

Alternatifnya adalah broker pesan atau antrean terpisah dari database. Dengan itu, menulis data bisnis dan mengantrekan pekerjaan menjadi dua operasi di dua sistem; bila proses mati di antaranya, hasilnya data tanpa job atau job tanpa data. Broker juga menambah satu layanan yang harus dijalankan di lokal, CI, dan demo, untuk proyek yang dikerjakan satu orang.

## Keputusan

Postgres menjadi antrean dan outbox. Tidak ada timer atau cron ad-hoc di luar dua tabel ini.

- Semua pekerjaan asinkron lewat tabel `jobs`. Pengambilan memakai `FOR UPDATE SKIP LOCKED`, urut `priority` lalu `run_at`. Job yang gagal dijadwalkan ulang dengan backoff 5 detik × 2ⁿ, maksimal 1 jam, lalu berstatus `dead` setelah `max_attempts` (bawaan 8). Job `running` yang terkunci lebih dari 5 menit dikembalikan ke antrean.
- Semua tx keluar lewat outbox `chain_txs`. API, worker, dan Wasit hanya menyisipkan baris; relayer yang mengirim dan mencatat statusnya (`pending`, `submitted`, `confirmed`, `reverted`, `failed`).
- Baris `jobs` dan `chain_txs` ditulis dalam transaksi database yang sama dengan data bisnisnya.
- Setiap job dan `chain_txs` punya `idempotency_key` unik, misalnya `ruling:<ruling id>` atau `finalize_inspection:<deal id>`. Nama antrean berformat `domain.aksi`.
- Job runner ada dua dengan perilaku yang sama: TypeScript di `apps/worker` (fungsi enqueue di `packages/db`, dipakai juga oleh API) dan Python di `services/wasit`.

## Konsekuensi

**Lebih mudah**

- Atomik: job atau permintaan tx tidak pernah ada tanpa data bisnisnya, dan sebaliknya.
- Satu dependensi lebih sedikit di Docker Compose, CI, dan deployment demo.
- TypeScript dan Python memakai antrean yang sama hanya dengan SQL; query-nya terdokumentasi dan sudah dijalankan pada skema.
- Isi antrean bisa diperiksa dengan SQL biasa, dan `jobs.trace_parent` menyambung trace OpenTelemetry melewati batas job.

**Lebih sulit**

- Pengiriman bersifat at-least-once: job yang gagal di tengah jalan atau dianggap macet akan dijalankan lagi, jadi setiap handler harus idempoten.
- Dua job runner harus tetap sama perilakunya. Keduanya mengikuti query di 04-SKEMA-DATABASE.md, dan job runner Python disyaratkan berperilaku sama dengan versi TypeScript.
- Antrean berbagi kapasitas dengan data bisnis di satu database. Kedalaman antrean per queue, job gagal, dan tx tertunda di relayer dipantau sebagai metrik.

**Risiko dan mitigasi**

- Job yang wajar berjalan lebih dari 5 menit ikut dianggap macet dan bisa berjalan dua kali. Untuk tx keluar ada dua pengaman: `idempotency_key` unik di `chain_txs`, dan status on-chain, karena relayer menandai simulasi yang revert sebagai `failed` tanpa retry.
- Job berstatus `dead` tidak diproses lagi. Job gagal masuk metrik, dan `last_error` tersimpan di barisnya.

## Rujukan

- [02-ARSITEKTUR.md, "Prinsip"](../02-ARSITEKTUR.md#prinsip), ["Worker: indexer, relayer, keeper"](../02-ARSITEKTUR.md#worker-indexer-relayer-keeper), dan ["Observability"](../02-ARSITEKTUR.md#observability)
- [04-SKEMA-DATABASE.md, "Katalog tabel"](../04-SKEMA-DATABASE.md#katalog-tabel), ["Query penting"](../04-SKEMA-DATABASE.md#query-penting), dan ["Hasil uji skema"](../04-SKEMA-DATABASE.md#hasil-uji-skema)
- [05-PROMPT-CLAUDE-CODE.md](../05-PROMPT-CLAUDE-CODE.md): job runner TypeScript di Fase 3 dan job runner Python di Fase 6
- [CLAUDE.md](../../CLAUDE.md), aturan 2
