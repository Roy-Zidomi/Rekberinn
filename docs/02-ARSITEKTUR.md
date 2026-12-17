# 02 — Arsitektur sistem Rekberin

Rekberin terdiri dari lima komponen yang berbagi satu database Postgres: web, API, worker, layanan Wasit, dan smart contract. Status dana selalu dibaca dari chain; database hanya menyimpan proyeksinya plus data off-chain.

```mermaid
flowchart LR
  U(["Pembeli · Penjual · Panelis"])
  subgraph Klien
    W["Web<br/>Next.js + wagmi"]
    WL["Wallet<br/>EOA atau smart account"]
  end
  subgraph Backend
    A["API<br/>NestJS"]
    K["Worker<br/>indexer · relayer · oracle · keeper · notifier"]
    S["Wasit<br/>Python · LangGraph"]
  end
  subgraph Data
    P[("PostgreSQL 16<br/>+ pgvector")]
    O[("MinIO / S3<br/>bukti dan putusan")]
  end
  C[("RekberinEscrow<br/>Anvil / Base Sepolia")]
  X1["API cek resi"]
  X2["Anthropic API"]
  X3["SMTP"]

  U --> W
  W -->|REST + sesi SIWE| A
  W --> WL
  WL -->|tanda tangan dan tx| C
  A --> P
  A -->|presigned URL| O
  A -->|/risk/score| S
  S -->|data kasus /internal| A
  K --> P
  K -->|getLogs| C
  K -->|kirim tx| C
  K --> X1
  K --> X3
  S --> P
  S --> O
  S --> X2
```

## Komponen

| Komponen | Teknologi | Tanggung jawab |
| --- | --- | --- |
| Web `apps/web` | Next.js (App Router), TypeScript, Tailwind, wagmi + viem | UI penjual, pembeli, panelis, admin; tanda tangan wallet (SIWE, `Offer`, tx) |
| API `apps/api` | NestJS, Kysely, zod, OpenAPI | Auth SIWE, draft transaksi dan terms, bukti (presigned URL), sengketa, panel, admin, endpoint internal untuk Wasit |
| Worker `apps/worker` | Node.js, TypeScript, viem | Lima peran dalam satu codebase: indexer, oracle resi, keeper, relayer, notifier |
| Wasit `services/wasit` | Python 3.12+, FastAPI, LangGraph, Anthropic SDK, pydantic | Pemrosesan bukti, analisis sengketa, putusan bertanda tangan EIP-712, skor risiko, evaluasi |
| Kontrak `contracts/` | Solidity, Foundry, OpenZeppelin 5 | `RekberinEscrow` (aturan dana) dan `MockIDR` (token uji, 2 desimal) |
| Data | PostgreSQL 16 + pgvector, MinIO (S3-compatible) | Proyeksi status, data off-chain, antrean job, embedding kebijakan, file bukti |
| Chain | Anvil (lokal), Base Sepolia (chain ID 84532) | Eksekusi kontrak |
| Eksternal | API cek resi, Anthropic API, SMTP (Mailpit di lokal) | Status pengiriman, LLM, email |

## Prinsip

- Chain adalah sumber kebenaran untuk uang dan status escrow. API tidak pernah menulis status dana; hanya indexer yang memproyeksikannya.
- Semua pekerjaan asinkron lewat tabel `jobs` (Postgres, `FOR UPDATE SKIP LOCKED`), dan semua tx keluar lewat outbox `chain_txs`. Keduanya atomik dengan data bisnis, bisa di-retry, dan idempoten.
- Setiap kunci privat punya satu peran: `ORACLE`, `WASIT`, `RELAYER`, `PANEL` (demo), `DEPLOYER`. Kunci peran tidak pernah memegang dana.
- Oracle dan Wasit hanya menandatangani pesan; relayer yang mengirim tx dan membayar gas.

## Konvensi data

| Hal | Aturan |
| --- | --- |
| Uang | Integer satuan terkecil token. mIDR punya 2 desimal, jadi Rp1 = 100 unit. String di JSON/API, `bigint` di TypeScript, `int` di Python, `numeric(78,0)` di DB. Tidak pernah float |
| Alamat | Huruf kecil `0x…` di DB dan API; checksum hanya untuk tampilan |
| Hash | `0x` + 64 hex di API, `bytea` 32 byte di DB |
| JSON yang di-hash | Terms, alasan sengketa, dan putusan dikanonikkan dengan RFC 8785 (JCS), lalu `keccak256` → `termsHash`, `reasonHash`, `rulingHash`. Library: `canonicalize` (npm), `rfc8785` (Python) |
| `trackingHash` | `HMAC-SHA256(TRACKING_HMAC_KEY, lower(kurir) + ":" + upper(trim(resi)))` |
| `dealRef` | 32 byte acak dari CSPRNG; `dealId = keccak256(abi.encode(seller, dealRef))` |
| `public_code` | 8 karakter acak `[A-Z0-9]`, dipakai di URL `/d/{kode}` |
| Waktu | UTC ISO 8601 di API; detik unix di kontrak |
| Tipe EIP-712 | Satu sumber: `packages/shared/src/eip712.ts`, disalin dari `RekberinTypes.sol` dan diuji dengan fixture yang sama di Solidity, TypeScript, dan Python |

## Alur 1: buat tautan dan bayar

1. Penjual mengisi form. API membuat `dealRef` acak (32 byte), terms kanonik, dan `termsHash`, lalu mengembalikan typed data EIP-712 `Offer`.
2. Penjual menandatangani `Offer` di wallet tanpa gas. API menyimpan tanda tangan dan menerbitkan tautan `/d/{kode}`.
3. Pembeli membuka tautan, login SIWE, dan melihat skor risiko.
4. Pembeli menjalankan `approve` mIDR lalu `fund(offer, sellerSig)`. Kontrak memverifikasi tanda tangan, menarik dana, dan memancarkan `DealFunded`.
5. Indexer membaca event setelah konfirmasi cukup, menyimpannya ke `chain_events` secara idempoten, mengubah `deals.status` menjadi `funded`, dan membuat job notifikasi.

## Alur 2: pengiriman sampai dana cair

1. Penjual mengisi kurir, resi, dan kota tujuan seperti tertulis di label kurir (opsional). API mengenkripsi resi, menyimpan kota di `shipments.destination_city`, menghitung `trackingHash`, dan mengembalikan data untuk tx `markShipped`. Selama tx belum tercatat, kota masih bisa dikoreksi dengan resi yang sama. Pembeli melihat kota itu di halaman transaksi.
2. Penjual mengirim `markShipped(dealId, trackingHash)`. Kontrak menolak `trackingHash` yang sudah pernah dipakai transaksi lain.
3. Indexer membuat job `oracle.track` pertama saat `DealShipped`. Job memeriksa API resi lewat adapter `CourierProvider` dan menyimpan riwayat kurir ke `shipment_events`. Selama belum ada putusan, job menjadwalkan pengecekan berikutnya sendiri: tiap 30 menit di produksi, tiap 15 detik di demo.
4. Saat paket sampai, oracle menandatangani `DeliveryAttestation` berstatus `Delivered`. Resi tidak valid menghasilkan status `Invalid`, yang otomatis membuka sengketa dengan alasan `invalid_shipment`. Attestation masuk `chain_txs` dengan idempotency key `delivery_attestation:<deal id>`, dan `audit_logs` mencatat status, alasan, dan penanda tangan, tanpa resi.
5. Relayer mengirim attestation. Status menjadi `Delivered`, jendela inspeksi mulai, dan kedua pihak mendapat notifikasi "Paket sudah sampai".
6. Pembeli menekan "Barang sesuai" (`release`), atau keeper memanggil `finalizeAfterInspection` saat jendela habis. Penjual mendapat notifikasi "Dana cair".
7. Penjual menarik saldo dengan `withdraw(token)`.

**Penilaian resi.** Oracle menilai jawaban kurir dengan aturan berikut, berurutan:

- Kurir menolak resi: `Invalid`. Resi yang belum dikenal kurir dianggap belum ada kabar, bukan `Invalid`, karena kurir sering baru mencatat resi beberapa jam setelah dibuat.
- Resi dibuat lebih dari 3 jam sebelum transaksi didanai: `Invalid`. Toleransi 3 jam menampung selisih jam; waktu dari kurir yang tidak menyebut zona waktu dibaca sebagai WIB.
- Kota tujuan dari kurir tidak cocok dengan kota yang diisi penjual: `Invalid`. Pencocokannya longgar: huruf besar-kecil, kata administratif (`kota`, `kabupaten`, `kecamatan`, `provinsi`, …), dan arah (`utara`, `selatan`, `pusat`, …) diabaikan, dan cukup satu nama dari satu sisi termuat di sisi lain. Bila salah satu sisi kosong, kota tidak diperiksa.
- Kurir mencatat paket diterima: `Delivered`, dengan `observedAt` = waktu kurir mencatatnya. Untuk `Invalid`, `observedAt` = waktu oracle memeriksa.

Tanda tangan oracle berlaku 24 jam (`deadline` = waktu blok terbaru + 24 jam). Bila relayer macet lebih lama, tx gagal dengan `SignatureExpired` dan attestation perlu ditandatangani ulang secara manual. Oracle berhenti melacak bila transaksi tidak lagi `Shipped` di chain, bila `trackingHash` di chain berbeda dengan database, atau setelah 2 × jendela pengiriman sejak dikirim; pembeli sudah bisa membuka sengketa sejak 1 × jendela. Kurir yang tidak bisa dihubungi hanya menunda ke pengecekan berikutnya.

`MockCourierProvider` untuk demo menentukan hasil dari awalan resi: `DEMO-OK-…` sampai 60 detik setelah oracle pertama kali menanyakannya, `DEMO-LOST-…` berhenti di gudang sortir dan tidak pernah sampai, `DEMO-INVALID-…` langsung ditolak kurir. Hitungan 60 detik disimpan di memori worker, jadi mulai lagi bila worker di-restart. Mock tidak melaporkan tanggal resi dibuat atau kota tujuan, karena jam Anvil bisa jauh di depan jam dinding; kedua pemeriksaan itu hanya berlaku untuk penyedia nyata. Adapter penyedia nyata dipilih lewat `COURIER_PROVIDER`. Saat ini tersedia `binderbyte`, masih kerangka yang belum diuji terhadap API langsung, dengan rate limit satu permintaan per 500 ms, tiga percobaan dengan backoff eksponensial yang mematuhi `Retry-After`, dan timeout 10 detik. Tanpa `ORACLE_PRIVATE_KEY`, worker tetap berjalan tetapi tidak melacak resi.

## Alur 3: sengketa, Wasit, dan banding

1. Pembeli mengisi alasan di web; API menyimpannya dan menghitung `reasonHash`. Pembeli lalu mengirim tx `openDispute`.
2. Indexer membuat job `dispute.opened`. Jendela bukti 24 jam dimulai dan penjual dinotifikasi.
3. Kedua pihak mengunggah bukti. Job `evidence.process` (di layanan Wasit) menghapus EXIF, menghitung SHA-256 dan hash perseptual, lalu menandai duplikat.
4. Saat jendela bukti tutup, atau kedua pihak menekan "Bukti lengkap", job `wasit.analyze` berjalan.
5. Wasit menyimpan putusan JSON, menghitung `rulingHash`, menandatangani `Ruling`, dan membuat entri `chain_txs`.
6. Relayer mengirim `submitRuling`. Bila `escalate = true`, status langsung `PanelReview`; bila tidak, status `Ruled` dan jendela banding mulai.
7. Tanpa banding, keeper memanggil `finalizeRuling` setelah jendela banding. Dengan banding, panel memutus lewat `resolveByPanel`. Bila panel melewati batas waktu, keeper memanggil `forceSplit` (50:50).

## Worker: indexer, relayer, keeper

**Indexer.** Membaca `eth_getLogs` per rentang maksimal 2.000 blok sampai `latest − CONFIRMATIONS`. Sebelum membaca rentang baru, indexer membandingkan hash blok di `chain_cursors` dengan hash di chain. Bila berbeda (reorg), event sejak blok yang berubah ditandai `removed = true`, lalu proyeksi setiap transaksi terdampak dihitung ulang dari event yang tersisa. Proyeksi adalah fungsi murni dari urutan event, sehingga aman dijalankan ulang. Event disimpan secara idempoten per `(chain_id, tx_hash, log_index)`: baris aktif tidak berubah, dan baris yang ditandai `removed` dihidupkan lagi bila tx yang sama ditambang ulang. Event yang baru diterapkan membuat job turunan (notifikasi, `oracle.track`, `dispute.opened`) dengan idempotency key per transaksi dan langkah.

**Relayer.** Mengambil `chain_txs` berstatus `pending`, memastikan tujuannya escrow dan fungsinya sesuai jenis baris (allowlist), mensimulasikan panggilan (`eth_call`), lalu menandatangani dengan nonce berurutan dari satu kunci relayer. Hash tx disimpan sebagai `submitted` sebelum dikirim, sehingga crash tidak menghilangkan tx yang sudah ditandatangani, dan advisory lock Postgres mencegah dua worker memakai kunci yang sama bersamaan. Simulasi yang revert karena status transaksi sudah berubah ditandai `failed` tanpa retry; `TooEarly` dicoba lagi saat waktunya tiba, dan error RPC memakai backoff. Tx yang tertahan dikirim ulang dengan nonce yang sama dan fee minimal 20% lebih tinggi (hash lama disimpan di `replaced_tx_hashes`). Tanda terima dicatat sebagai `confirmed` atau `reverted` setelah `CONFIRMATIONS` blok, sama dengan indexer.

**Keeper.** Job `keeper.scan` tiap menit mengembalikan job yang macet, lalu mencari transaksi yang melewati batas waktu menurut waktu blok terbaru, bukan jam server (`delivered` + inspeksi, `ruled` + banding, `panel_review` + batas panel). Jendela banding dan batas panel adalah snapshot per transaksi di kontrak, jadi dibaca lewat `getDeal`. Keeper membuat `chain_txs` dengan `idempotency_key` per transaksi dan jenis aksi, misalnya `finalize_inspection:<deal id>`. Untuk `funded` yang lewat jendela kirim, keeper hanya mengirim notifikasi, sekali untuk setiap pihak, karena `cancelUnshipped` adalah hak pembeli.

**Notifier.** Job `notify.send` membuat satu notifikasi in-app per job dan, untuk pengguna dengan email terverifikasi, satu email lewat SMTP (Mailpit di lokal). Teksnya berbahasa Indonesia dan disesuaikan dengan peran penerima. Email didekripsi hanya saat dikirim (AAD `users.email:<user id>`), dan error SMTP disimpan tanpa alamat. Email yang gagal mengulang job tanpa menggandakan notifikasi in-app. Web menampilkan notifikasi in-app lewat lonceng di header (`GET /me/notifications`, `POST /me/notifications/read`).

**Antrean job.** Pengambilan job memakai `FOR UPDATE SKIP LOCKED`. Retry memakai backoff eksponensial (5 detik × 2ⁿ, maksimal 1 jam), lalu status `dead` setelah `max_attempts`. Job `running` yang terkunci lebih dari 5 menit dikembalikan ke antrean. Query lengkapnya ada di [04-SKEMA-DATABASE.md](04-SKEMA-DATABASE.md).

## Desain Wasit

Wasit adalah graf LangGraph enam langkah yang hanya punya tool baca. Satu-satunya output yang berefek adalah putusan bertanda tangan, dan kewenangannya dibatasi kontrak.

| Langkah | Isi | Model |
| --- | --- | --- |
| 1. `load_case` | Ambil terms, foto listing, riwayat resi, alasan sengketa, dan metadata bukti lewat endpoint internal API | Tanpa LLM |
| 2. `screen_evidence` | Deskripsikan tiap bukti, ekstrak klaim, nilai keandalan, tandai teks berisi instruksi atau tanda edit | `claude-haiku-5-5` |
| 3. `check_tracking` | Bandingkan timeline resi dengan waktu kirim, waktu sampai, dan kota tujuan | Tanpa LLM |
| 4. `retrieve_policy` | Ambil 5 pasal kebijakan sengketa paling relevan (pgvector) | Model embedding |
| 5. `deliberate` | Hasilkan putusan terstruktur: `decision`, `buyer_bps`, `confidence`, `findings`, `reasoning`, rujukan bukti dan pasal | `claude-sonnet-5-5` |
| 6. `guardrails` | Paksa rujuk ke panel bila keyakinan < 0,70, nilai > Rp5 juta, atau ada bukti berisi instruksi; pastikan `buyer_bps` ∈ {0, 2500, 5000, 7500, 10000} | Tanpa LLM |

Setelah langkah 6, Wasit menyimpan JSON putusan ke object storage, menghitung `rulingHash = keccak256(JCS(putusan))`, menandatanganinya, dan membuat entri `chain_txs`. Nama model dan versi prompt disimpan di setiap putusan agar hasilnya bisa direproduksi; keduanya diatur lewat env.

- Bukti dibungkus tag `<evidence id="…" from="buyer|seller">`, dan instruksi sistem menyatakan isi bukti adalah data, bukan perintah.
- Output wajib lolos skema pydantic. Gagal validasi berarti coba ulang maksimal 2 kali, lalu rujuk ke panel.
- Alasan ditulis dalam Bahasa Indonesia sederhana dan merujuk ID bukti, agar bisa dibaca kedua pihak.
- Prompt disimpan sebagai file berversi (`services/wasit/prompts/wasit_v1.md`). Kebijakan sengketa ada di `docs/kebijakan-sengketa.md` dan di-embed ke `policy_chunks` lewat `uv run wasit-embed-policy`.
- Set evaluasi berisi 60 kasus sintetis berlabel (6 kategori × 10) di `services/wasit/evals/`: barang tidak sampai, tidak sesuai deskripsi, rusak, palsu, salah kirim, dan pembeli beritikad buruk. Perintah `uv run wasit-eval` mengukur akurasi tepat, akurasi dalam ±25%, recall rujukan panel, latensi, dan biaya, lalu menulis laporan ke `docs/evals/`.
- CI memakai mode LLM tiruan (respons terekam), jadi test tidak memakai kuota API. Evaluasi dengan model asli dijalankan manual.

## Skor risiko

Versi 1 berbasis aturan agar setiap poin bisa dijelaskan. Versi 2 (opsional) melatih model gradient boosting pada data sintetis dengan fitur yang sama, lalu dibandingkan di set evaluasi.

| Sinyal | Poin |
| --- | --- |
| Pernah memakai resi tidak valid | +30 |
| Rasio sengketa penjual > 20% | +25 |
| Akun penjual berumur < 7 hari | +20 |
| Penjual belum punya transaksi selesai | +15 |
| Nominal > 3× median transaksi penjual | +15 |
| > 5 tautan baru dalam 24 jam | +15 |
| Email penjual belum terverifikasi | +10 |

Skor dibatasi 100. Level 0–29 rendah, 30–59 sedang, ≥ 60 tinggi. Tiga sinyal dengan poin terbesar ditampilkan sebagai alasan.

## Trust model

| Aktor | Bisa | Tidak bisa |
| --- | --- | --- |
| Pembeli | `fund`, `release`, `cancelUnshipped`, `openDispute`, `appeal`, `escalate`, `settle` | Menarik kembali dana setelah status final |
| Penjual | Menandatangani `Offer`, `markShipped`, `refund`, `openDispute` setelah jendela pengiriman, `appeal`, `escalate`, `settle` | Mencairkan dana tanpa konfirmasi pembeli atau timeout |
| Oracle (`ORACLE_ROLE`) | Attestation `Delivered` atau `Invalid` untuk transaksi berstatus `Shipped` | Memindahkan dana |
| Wasit (`WASIT_ROLE`) | Membagi dana antara pembeli dan penjual, atau merujuk ke panel | Mengirim dana ke alamat lain; memutus setelah banding |
| Panel (`PANEL_ROLE`) | Putusan final atas transaksi `PanelReview` | Mengirim dana ke alamat lain |
| Admin (`DEFAULT_ADMIN_ROLE`) | Mengatur token, fee (≤ 5%, hanya transaksi baru), treasury, dan role; menjeda transaksi baru | Menyentuh dana escrow atau aturan transaksi yang sedang berjalan |
| Relayer dan keeper | Mengirim fungsi permissionless dan pesan bertanda tangan | Apa pun di luar itu |

Di produksi, admin dan panel dipegang Safe multisig, dan perubahan role melewati timelock 48 jam. Di demo cukup EOA.

## Keamanan off-chain

- Auth: SIWE (EIP-4361) dengan nonce sekali pakai yang berlaku 10 menit dan terikat ke satu wallet, cookie sesi `httpOnly` + `SameSite=Lax` yang berlaku 7 hari, dan token CSRF untuk request yang mengubah data. Token CSRF diturunkan dari ID sesi (HMAC dengan `SESSION_SECRET`) dan dikirim web di header `x-csrf-token`; request yang mengubah data dari origin selain `WEB_ORIGIN` selalu ditolak. Sampai fase 8, API hanya memverifikasi tanda tangan EOA; smart account (ERC-1271) menyusul bersama US-16.
- Otorisasi per transaksi: guard API memeriksa peran pengguna (pembeli, penjual, panelis, admin) di setiap endpoint.
- Bukti: presigned PUT 5 menit, whitelist MIME, batas ukuran. Akses baca lewat presigned GET 5 menit, hanya untuk pihak terkait, panel, dan Wasit; setiap akses dicatat di `audit_logs`.
- Enkripsi: resi, email, dan nomor HP dienkripsi AES-256-GCM di level aplikasi. Kunci HMAC untuk `trackingHash` dan email terpisah dari kunci enkripsi.
- Rate limit per IP dan per wallet untuk login, unggah, dan pembuatan tautan.
- Rahasia hanya lewat env; `.env.example` tanpa nilai; kunci terpisah per peran.

## Observability

- OpenTelemetry di semua layanan. `traceparent` ikut di kolom `jobs.trace_parent`, sehingga satu trace menyambung dari klik di web sampai tx on-chain; `deal_id` dipasang sebagai atribut span.
- Metrik: kedalaman antrean per queue, job gagal, lag indexer (blok), tx tertunda di relayer, serta latensi, biaya, dan sebaran keyakinan Wasit.
- Log JSON (pino di TypeScript, structlog di Python) dengan `trace_id`.
- Lokal: satu container `grafana/otel-lgtm` (collector, Prometheus, Tempo, Loki, Grafana).

## Lingkungan dan CI

| Lingkungan | Chain | Infrastruktur |
| --- | --- | --- |
| Lokal | Anvil | Docker Compose: Postgres + pgvector, MinIO, Anvil, Mailpit, otel-lgtm |
| CI | Anvil | GitHub Actions: kontrak (fmt, build, test, coverage, Slither), TypeScript (lint, typecheck, test), Python (ruff, mypy, pytest), e2e Playwright |
| Demo publik | Base Sepolia (84532) | Web di Vercel; API, worker, dan Wasit sebagai container; Postgres terkelola dengan pgvector; storage S3-compatible |

## Variabel lingkungan

```dotenv
# Umum
NODE_ENV=development
LOG_LEVEL=info
DEMO_MODE=true                      # jendela waktu dalam menit
API_PORT=4000                       # port API; web memakai 3000
WEB_ORIGIN=http://localhost:3000    # asal web: satu-satunya origin CORS dan domain pesan SIWE
DATABASE_URL=postgres://rekberin:rekberin@localhost:5432/rekberin?sslmode=disable
S3_ENDPOINT=http://localhost:9000
S3_ACCESS_KEY=
S3_SECRET_KEY=
S3_BUCKET_MEDIA=rekberin-media
S3_BUCKET_EVIDENCE=rekberin-evidence

# Chain
CHAIN_ID=31337                      # 84532 untuk Base Sepolia
RPC_URL=http://localhost:8545
ESCROW_ADDRESS=
ESCROW_START_BLOCK=0                # blok deploy escrow; indexer mulai dari sini
MIDR_ADDRESS=
CONFIRMATIONS=1

# Web: nilai publik yang disalin ke bundle browser saat build; setelah diubah, build ulang atau
# jalankan ulang pnpm dev. Web juga memakai CHAIN_ID, ESCROW_ADDRESS, MIDR_ADDRESS, dan DEMO_MODE.
API_ORIGIN=http://localhost:4000    # asal API yang dipanggil browser
PUBLIC_RPC_URL=                     # RPC untuk browser; kosong: RPC_URL di Anvil, RPC publik di Base Sepolia
WEB_TEST_WALLET=false               # true hanya untuk build e2e: wallet uji dengan akun Anvil

# Kunci per peran: akun Anvil di lokal, jangan pernah di-commit
DEPLOYER_PRIVATE_KEY=
RELAYER_PRIVATE_KEY=
ORACLE_PRIVATE_KEY=                 # kosong: worker tidak melacak resi
WASIT_PRIVATE_KEY=
PANEL_PRIVATE_KEY=                  # demo saja; produksi memakai Safe

# Kripto aplikasi
SESSION_SECRET=
ENCRYPTION_KEY=                     # 32 byte, base64
TRACKING_HMAC_KEY=
EMAIL_HMAC_KEY=

# Wasit
ANTHROPIC_API_KEY=
WASIT_MODEL=claude-sonnet-5-5
WASIT_SCREEN_MODEL=claude-haiku-5-5
WASIT_PROMPT_VERSION=wasit-v1
WASIT_CONFIDENCE_MIN=0.70
WASIT_MAX_AUTO_AMOUNT=500000000     # Rp5.000.000 dalam unit mIDR
WASIT_LLM_MODE=live                 # mock di CI
EMBEDDING_PROVIDER=
EMBEDDING_MODEL=
EMBEDDING_DIM=1024
INTERNAL_API_TOKEN=                 # Wasit -> API /internal

# Kurir dan email
COURIER_PROVIDER=mock               # mock (resi DEMO-…) atau binderbyte
COURIER_API_KEY=                    # wajib untuk binderbyte
SMTP_URL=smtp://localhost:1025      # Mailpit
SMTP_FROM=                          # default: Rekberin <noreply@rekberin.local>

# OpenTelemetry
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

## Keputusan arsitektur (ADR)

| ADR | Keputusan | Alasan |
| --- | --- | --- |
| 001 | Kontrak tidak upgradeable | Aturan dana tidak bisa diubah sepihak; perbaikan berarti deploy versi baru |
| 002 | Pull payment (saldo + `withdraw`) | Penerima yang revert tidak bisa mengunci penyelesaian transaksi |
| 003 | Oracle dan Wasit menandatangani pesan EIP-712, relayer yang mengirim | Penanda tangan terpisah dari pembayar gas; anti-replay lewat domain, `dealId`, dan `deadline`; siap multi-oracle |
| 004 | `Offer` ditandatangani penjual | Terms terikat secara kriptografis; tidak ada transaksi palsu atas nama penjual |
| 005 | Postgres sebagai antrean (`SKIP LOCKED`) + outbox `chain_txs` | Atomik dengan data bisnis, bisa dipakai TypeScript dan Python, satu dependensi lebih sedikit |
| 006 | Indexer buatan sendiri | Menunjukkan idempotensi dan penanganan reorg; Ponder jadi cadangan bila waktu mepet |
| 007 | TypeScript untuk web, API, worker; Python untuk AI | Satu bahasa untuk mayoritas kode; ekosistem AI ada di Python |
| 008 | Wasit hanya memilih 5 tingkat pembagian | Putusan lebih konsisten dan mudah dievaluasi; ditegakkan juga di kontrak |
| 009 | SQL murni + dbmate untuk migrasi, Kysely untuk tipe TypeScript | Satu skema untuk dua bahasa, tanpa ORM yang memiliki skema |
| 010 | Testnet + mIDR | Batasan regulasi (lihat [01-PRD.md](01-PRD.md)) |
| 012 | Temuan Slither yang diterima | Dua false positive medium dibungkam di barisnya; CI gagal pada temuan medium baru |

## Struktur monorepo

```text
rekberin/
├── CLAUDE.md
├── docs/                 01–05 (dokumen ini), adr/, evals/, PROGRESS.md, kebijakan-sengketa.md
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

Tooling: pnpm + Turborepo untuk TypeScript, uv untuk Python, Foundry untuk Solidity, dbmate untuk migrasi, dan Docker Compose untuk layanan lokal.
