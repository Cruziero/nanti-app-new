# Meninjau tindak lanjut invoice vendor

Rencana ini membatasi tahap pertama pada satu percakapan sintetis dan satu pengingat di aplikasi. Pemilik usaha berhak meninjau dan mengubah draf. Tidak ada pengiriman pesan.

## Skenario penerimaan

Pada 14 Januari 2031 pukul 09.00 WIB, pemilik usaha menempelkan catatan berikut.

> Bu Sari janji kirim invoice Januari tanggal 15 Januari 2031 jam 14.30 WIB. Kalau belum masuk, ingetin gue pas jam itu buat follow up.

NANTI mencatat satu komitmen Bu Sari. Pemilik usaha menunggu invoice dan menerima pengingat. Ia tidak mendapatkan tugas mengirim invoice. Jika invoice sudah diterima, pengingat dan usulan tindak lanjut hilang.

## Temuan dari simulasi lokal

Uji dengan jam tetap dimulai dari hasil ekstraksi sintetis, tanpa model atau penyimpanan eksternal. Fungsi `draftToItem` mengenali `waiting` dan `owner=other`. Fungsi itu menetapkan `followUpAt` dua hari setelah impor sehingga pemeriksaan jatuh pada 16 Januari pukul 09.00 WIB. Pada jam yang diminta, `detectFollowUps` menghasilkan nol usulan.

Dalam simulasi kedua, hanya nilai `followUpAt` pada salinan objek di memori yang berubah menjadi `2031-01-15T07:30:00.000Z`. Pada 14.29 WIB tidak ada usulan. Pada 14.30 WIB muncul satu usulan, dan `generateFollowUpMessage` menghasilkan draf untuk Bu Sari. Simulasi ini belum menguji ekstraksi percakapan, penyimpanan, antarmuka atau pengiriman notifikasi.

## Urutan implementasi

1. **Tangkap komitmen.** Di `src/lib/nanti-ai.server.ts`, bedakan orang yang berjanji dari pengguna yang meminta pengingat. Simpan kutipan, tindakan, orang, waktu janji dan waktu pemeriksaan sebagai informasi terpisah. Uji dengan keluaran sintetis yang mengikuti kontrak `ExtractedItem`. Jika ada dua orang bernama sama atau jam koreksi tidak jelas, tampilkan pertanyaan konfirmasi di inbox.
2. **Tentukan waktu pemeriksaan.** Di `src/lib/nanti-import.ts`, tambahkan fungsi murni yang menerima waktu acuan dan zona Asia/Jakarta. Gunakan waktu pemeriksaan eksplisit. Untuk “pas jam itu”, gunakan waktu janji yang disepakati. Jika pengguna menyebut jam lain, dahulukan jam tersebut. Pertahankan aturan dua hari untuk kasus tanpa waktu pemeriksaan dan tanpa tenggat. Jika hanya ada tenggat, tawarkan waktu pemeriksaan untuk dikonfirmasi. Jangan mengisi tenggat tugas pribadi untuk item waiting.
3. **Pertahankan memori.** Gunakan satu identitas komitmen untuk impor ulang dan koreksi yang jelas. Pertahankan kutipan pertama dan revisi. Periksa pemetaan `followUpAt` ke `follow_up_at` di `src/lib/nanti-supabase.ts` dengan repositori tiruan. Simpan revisi dengan nomor versi. Abaikan pengingat versi lama dan tangani koreksi ambigu lewat konfirmasi.
4. **Tampilkan pengingat.** Pakai pemeriksaan yang sama untuk `src/lib/nanti-followup.ts`, `src/routes/app.waiting.tsx` dan `src/lib/nanti-briefing.functions.ts`. Saat sesi aktif, periksa pada jam yang ditentukan dan ketika tab kembali aktif. Gunakan kunci unik per komitmen dan waktu pemeriksaan. Periksa status terbaru sebelum menampilkan. Jika aplikasi ditutup, tampilkan saat dibuka kembali. Ringkasan harian menampilkan item yang sama tanpa membuat pengingat kedua.
5. **Siapkan draf.** Gunakan `generateFollowUpMessage` untuk menghasilkan teks yang bisa ditinjau dan diedit. Sediakan pilihan salin, tunda dan tandai diterima. Membuka atau menyalin draf tidak boleh menandai pesan terkirim atau menaikkan penghitung tindak lanjut. Hanya konfirmasi eksplisit pengguna bahwa ia telah menghubungi vendor yang memperbarui riwayat tersebut.

## Tes yang harus lulus sebelum implementasi dirilis

Gunakan Node test runner, jam tetap, penyimpanan dalam memori dan fungsi pengiriman tiruan yang menggagalkan tes bila dipanggil. Jalankan dalam zona UTC dan Asia/Jakarta. Tambahkan tes ke rangkaian kualitas sebelum menjalankan `npm run verify:launch`.

| Kasus | Hasil yang diharapkan |
|---|---|
| Catatan awal diimpor dua kali | Satu waiting untuk Bu Sari, satu kutipan sumber yang sama, nol tugas mengirim untuk pengguna |
| Pemilik usaha sendiri berjanji mengirim | Satu task milik pengguna, nol waiting |
| Batas waktu 14.29.59 dan 14.30.00 WIB | Nol lalu satu pengingat dalam aplikasi, juga setelah memuat ulang |
| Janji 14.30, pengguna minta diingatkan 15.00 | Waktu janji tetap 14.30, pengingat muncul pukul 15.00 |
| Ralat menjadi 16.00 sebelum pemeriksaan | Tidak ada pengingat pukul 14.30, tepat satu pukul 16.00 |
| Sudah diterima atau dibatalkan | Tidak ada pengingat atau draf aktif, termasuk setelah pemuatan ulang |
| Vendor atau jam ambigu | Satu pertanyaan, tidak ada penjadwalan otomatis |
| Buka, edit, salin dan tutup draf | Penerima dan invoice benar, tidak ada panggilan keluar atau perubahan status kirim |

Evaluasi model live dan uji push pada perangkat fisik memerlukan verifikasi terpisah. Tahap ini tidak menambahkan integrasi, OAuth, server, email atau WhatsApp.
