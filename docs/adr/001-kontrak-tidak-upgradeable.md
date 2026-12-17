# ADR-001: Kontrak tidak upgradeable

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Kelemahan pertama rekber manual adalah dana dipegang admin yang harus dipercaya penuh. Tujuan pertama Rekberin membalik itu: dana escrow hanya bisa bergerak ke pembeli, penjual, atau treasury fee, sesuai aturan kontrak. PRD menuliskannya sebagai kebutuhan non-fungsional "Keamanan dana": tidak ada fungsi admin yang bisa memindahkan dana escrow, dan kontrak tidak upgradeable.

Alternatifnya adalah pola proxy, yaitu kontrak yang logikanya bisa diganti setelah deploy. Pola itu memudahkan perbaikan bug, tetapi pemegang hak upgrade bisa mengganti aturan dana kapan saja, termasuk untuk transaksi yang sedang berjalan. Jaminan "tidak perlu mempercayai admin" berubah menjadi "percaya kepada pemegang kunci upgrade", padahal kepercayaan semacam itu yang ingin dihapus.

Admin platform tetap butuh kontrol operasional (token, fee, treasury, jendela sengketa, role, jeda) tanpa akses ke dana escrow, jadi batas kontrol itu harus ditetapkan di kode yang sama.

## Keputusan

`RekberinEscrow` di-deploy sebagai kontrak biasa, tanpa proxy dan tanpa cara mengganti kode. Perbaikan atau perubahan aturan berarti deploy versi baru di alamat baru.

Kontrol admin dibatasi kode:

- `DEFAULT_ADMIN_ROLE` mengatur token (`setTokenAllowed`), fee (`setFeeBps`), treasury (`setTreasury`), jendela sengketa (`setDisputeWindows`), dan role; `PAUSER_ROLE` memanggil `pause`.
- `setFeeBps` revert di atas `MAX_FEE_BPS` (500, yaitu 5%). Fee dan tiga jendela sengketa disalin ke `Deal` saat `fund`, jadi perubahan hanya berlaku untuk transaksi baru.
- `minWindow` dan `maxWindow` immutable dari constructor.
- `pause` hanya memblok `fund`; semua jalan keluar transaksi yang sudah ada tetap terbuka.
- Tidak ada fungsi admin yang memindahkan dana.

## Konsekuensi

**Lebih mudah**

- Aturan dana cukup diperiksa sekali: kode yang diverifikasi di sepolia.basescan.org adalah kode yang berjalan, dan tidak bisa diganti.
- Tidak ada kunci upgrade yang harus dijaga dan tidak ada kompatibilitas storage antarversi yang harus dipertahankan.

**Lebih sulit**

- Versi baru berarti alamat baru: `ESCROW_ADDRESS` dan `contracts/deployments/{chainId}.json` ikut berubah, begitu juga ABI di `packages/shared` bila interface-nya berubah. Domain EIP-712 memuat `verifyingContract`, jadi `Offer` yang sudah ditandatangani tetapi belum didanai tidak berlaku di kontrak baru.
- Kontrak lama tidak bisa dimatikan, dan transaksinya tetap berjalan sampai final menurut aturan lama. Skema sudah menyimpan `escrow_address` di setiap baris `deals` dan kursor indexer per (`chain_id`, `contract_address`), tetapi prosedur peralihan antarversi belum dirinci di spesifikasi dan perlu ADR tersendiri saat pertama kali dibutuhkan.

**Risiko dan mitigasi**

- Bug yang lolos ke deployment tidak bisa ditambal. Sebelum deploy: unit, fuzz, dan invariant test (INV-1 sampai INV-7, ≥ 10.000 run), coverage baris ≥ 95%, Slither tanpa temuan high atau medium, dan gate G1. Sesudah deploy: `pause` menghentikan `fund`, sedangkan transaksi yang sudah berjalan tetap bisa mencapai status final lewat aksi pihak atau timeout (INV-6).
- Role tetap bisa diubah admin, termasuk siapa yang memegang `WASIT_ROLE` dan `PANEL_ROLE`. Dana tetap hanya bisa dikredit ke pembeli, penjual, atau treasury transaksi itu (INV-5), dan di produksi admin dipegang Safe multisig dengan timelock 48 jam untuk perubahan role. Di demo cukup EOA.

## Rujukan

- [01-PRD.md, "Tujuan dan batasan"](../01-PRD.md#tujuan-dan-batasan) dan ["Kebutuhan non-fungsional"](../01-PRD.md#kebutuhan-non-fungsional)
- [02-ARSITEKTUR.md, "Trust model"](../02-ARSITEKTUR.md#trust-model) dan ["Keputusan arsitektur (ADR)"](../02-ARSITEKTUR.md#keputusan-arsitektur-adr)
- [03-DESAIN-KONTRAK.md, "Kontrak"](../03-DESAIN-KONTRAK.md#kontrak), ["Peran"](../03-DESAIN-KONTRAK.md#peran), ["Aturan implementasi"](../03-DESAIN-KONTRAK.md#aturan-implementasi), dan ["Deployment"](../03-DESAIN-KONTRAK.md#deployment)
