# ADR-004: `Offer` ditandatangani penjual

- Status: Diterima
- Tanggal: 2026-12-14

## Konteks

Sebelum pembeli menyetor dana, penjual harus terikat pada terms tertentu: harga, token, jendela waktu, dan isi listing. US-01 mensyaratkan `termsHash` dihitung dari JSON kanonik dan terms terkunci setelah dibayar. Draft transaksi dibuat lewat API dan disimpan di database, tetapi chain adalah sumber kebenaran dana, jadi kontrak perlu bukti bahwa penjual sendiri yang menyetujui terms itu, bukan sekadar data kiriman backend.

Tanpa tanda tangan penjual, ada dua cara lain mengikat penjual:

- Penjual membuat transaksi lewat tx on-chain sebelum pembeli membayar. Penjual membayar gas untuk setiap tautan, termasuk yang tidak pernah dibayar.
- Kontrak mempercayai data yang dikirim backend. API yang salah atau diretas lalu bisa membuat transaksi palsu atas nama penjual atau mengubah terms.

## Keputusan

Penjual menandatangani penawaran sebagai pesan EIP-712 `Offer`, dan kontrak memverifikasinya saat pembeli membayar.

- API membuat `dealRef` acak 32 byte, terms kanonik (JCS), dan `termsHash`, lalu mengembalikan typed data `Offer(seller, buyer, token, amount, dealRef, termsHash, shipWindow, deliveryWindow, inspectionWindow, expiry)`.
- Penjual menandatangani di wallet tanpa gas. API memverifikasi tanda tangan itu, menyimpannya di `deals.seller_signature`, mengubah status `draft` menjadi `awaiting_payment`, dan menerbitkan tautan `/d/{kode}`.
- Pembeli memanggil `fund(offer, sellerSig)`. Kontrak memverifikasi tanda tangan dengan `SignatureChecker` (EOA dan ERC-1271) dan menolak offer yang kedaluwarsa, offer privat yang didanai alamat lain, pembeli yang sama dengan penjual, token yang tidak diizinkan, dan jendela di luar batas `minWindow` dan `maxWindow`.
- `dealId = keccak256(abi.encode(seller, dealRef))`, sehingga satu offer hanya bisa mendanai satu transaksi.
- `Offer.buyer = address(0)` berarti tautan terbuka; alamat pembeli diisi untuk transaksi privat.

## Konsekuensi

**Lebih mudah**

- Membuat tautan tidak butuh gas; transaksi baru ada on-chain saat pembeli membayar.
- API dan database tidak bisa memalsukan atau mengubah offer: satu field berbeda membuat tanda tangan tidak valid. Foto listing ikut terikat, karena SHA-256-nya masuk terms dan terms masuk `termsHash`.
- Smart account di Fase 8 langsung didukung lewat ERC-1271.
- Di database, constraint `deals_live_requires_signature` menolak transaksi di luar status `draft` dan `cancelled` yang tidak punya tanda tangan penjual.

**Lebih sulit**

- Terms di database harus persis sama dengan yang di-hash. Karena itu terms dikanonikkan dengan RFC 8785 (JCS) sebelum `keccak256` dan terkunci setelah dibayar.
- Fee dan tiga jendela sengketa tidak termasuk dalam `Offer`. Yang berlaku adalah konfigurasi platform saat `fund`, dengan fee dibatasi `MAX_FEE_BPS` (5%).
- Jendela kirim, pengiriman, dan inspeksi berasal dari offer. API memvalidasinya saat draft sesuai `DEMO_MODE`; kontrak hanya memeriksa batas `minWindow` dan `maxWindow`.

**Risiko dan mitigasi**

- Offer yang sudah ditandatangani tidak bisa dicabut on-chain: interface tidak punya fungsi pembatalan offer, dan status `cancelled` hanya ada di database. Siapa pun yang sudah memegang offer terbuka beserta tanda tangannya, atau pembeli yang ditunjuk di offer privat, tetap bisa memanggil `fund` sampai `expiry`. Mitigasi: `expiry` di setiap offer, offer privat lewat `Offer.buyer`, dan `refund` oleh penjual, yang mengembalikan dana penuh tanpa fee dari status non-final mana pun.

## Rujukan

- [01-PRD.md, "User stories MVP (P0)"](../01-PRD.md#user-stories-mvp-p0): US-01 dan US-02
- [02-ARSITEKTUR.md, "Alur 1: buat tautan dan bayar"](../02-ARSITEKTUR.md#alur-1-buat-tautan-dan-bayar) dan ["Konvensi data"](../02-ARSITEKTUR.md#konvensi-data)
- [03-DESAIN-KONTRAK.md, "Pesan EIP-712"](../03-DESAIN-KONTRAK.md#pesan-eip-712), ["Tabel transisi"](../03-DESAIN-KONTRAK.md#tabel-transisi), dan ["Struktur data"](../03-DESAIN-KONTRAK.md#struktur-data)
- [04-SKEMA-DATABASE.md, "Status transaksi"](../04-SKEMA-DATABASE.md#status-transaksi) dan tabel `deals` di migrasi
