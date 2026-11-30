/**
 * upload-fa.js - Upload FA Detail PDF & Parsing Menggunakan AI Router (Admin Only)
 */

const UploadFaPage = {
  parsedRows: [],
  oldSummary: null,

  async render(container) {
    this.parsedRows = [];
    this.oldSummary = null;
    try {
      this.oldSummary = await API.get('get_fa_summary', {}, 'Menghubungkan ke database...').catch(() => null);
    } catch (_) {}
    container.innerHTML = `
      <div class="max-w-5xl mx-auto space-y-6">
        <div class="flex items-center justify-between">
          <div>
            <h2 class="text-2xl font-bold text-slate-900">Import / Upload FA Detail (PDF / Excel)</h2>
            <p class="text-sm text-slate-500">Ekstrak otomatis pagu, realisasi, dan sisa khusus output <strong>BMB, BDC, dan BDB</strong> dari PDF atau Excel (.xlsx/.xls)</p>
          </div>
          <button onclick="App.navigate('anggaran')" class="px-3.5 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50">
            ← Kembali ke Anggaran
          </button>
        </div>

        <div class="bg-white p-6 rounded-xl border border-slate-200 shadow-sm space-y-4">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Tanggal / Periode Laporan FA</label>
              <input id="fa-periode" type="date" value="${new Date().toISOString().slice(0, 10)}"
                class="w-full px-3.5 py-2 rounded-lg border border-slate-300 text-sm" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Pilih File FA Detail (.pdf, .xlsx, .xls)</label>
              <input id="fa-file-input" type="file" accept=".pdf,.xlsx,.xls"
                class="w-full text-sm text-slate-600 file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-blue-600 file:text-white hover:file:bg-blue-700 cursor-pointer" />
            </div>
          </div>

          <div class="flex items-center justify-between pt-2">
            <p class="text-xs text-slate-400">Pastikan Endpoint, Model, dan API Key sudah diatur di menu <strong>Pengaturan AI & Drive</strong>.</p>
            <button onclick="UploadFaPage.processPdf()" class="px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold shadow-sm">
              🤖 Ekstrak & Parsing dengan AI
            </button>
          </div>
        </div>

        <div id="fa-preview-wrap" class="hidden bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden"></div>
      </div>
    `;
  },

  async processPdf() {
    const fileInput = document.getElementById('fa-file-input');
    const file = fileInput?.files?.[0];
    if (!file) {
      Toast.warning('Pilih file PDF atau Excel (.xlsx/.xls) FA Detail terlebih dahulu.');
      return;
    }

    try {
      const settings = await API.get('get_ai_settings', {}, 'Menghubungkan ke database...');
      if (!settings.ai_endpoint || !settings.ai_model || !settings.ai_api_key) {
        Toast.error('Pengaturan AI Router belum lengkap! Silakan isi di menu Pengaturan AI & Drive.');
        return;
      }

      const isExcel = /\.(xlsx|xls)$/i.test(file.name);
      Loading.show(isExcel ? 'Membaca data dari file Excel FA Detail...' : 'Membaca teks dari PDF FA Detail...');
      const fullText = isExcel
        ? await ExcelExport.readExcelAsText(file)
        : await PdfParser.extractText(file);
      Loading.hide();

      Loading.show(`Memparsing anggaran BMB/BDC/BDB menggunakan ${settings.ai_model}...`);
      const rows = await AiCaller.parseFaDetail(fullText, settings, (batch, total, outputKode) => {
        const textEl = document.getElementById('db-loading-text');
        if (textEl) textEl.textContent = `Memparsing bagian ${batch}/${total} (${outputKode || 'FA'}) menggunakan ${settings.ai_model}...`;
      });
      Loading.hide();

      this.parsedRows = rows;
      this.renderPreview();
      Toast.success(`Berhasil memparsing ${rows.length} baris MAK (BMB/BDC/BDB).`);
    } catch (err) {
      Loading.forceHide();
      Toast.error('Gagal memparsing PDF: ' + err.message);
    }
  },

  renderPreview() {
    const wrap = document.getElementById('fa-preview-wrap');
    if (!wrap) return;
    wrap.classList.remove('hidden');

    const newPagu = this.parsedRows.reduce((s, r) => s + (Number(r.pagu) || 0), 0);
    const newReal = this.parsedRows.reduce((s, r) => s + (Number(r.realisasi_total) || 0), 0);
    const oldPagu = this.oldSummary?.total_pagu || 0;
    const oldReal = this.oldSummary?.total_realisasi || 0;
    const oldPeriode = this.oldSummary?.periode ? Formatter.date(this.oldSummary.periode) : 'Belum ada';

    wrap.innerHTML = `
      <div class="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50">
        <div>
          <h3 class="text-base font-bold text-slate-900">Preview Hasil Parsing AI (${this.parsedRows.length} baris)</h3>
          <p class="text-xs text-slate-500">Periksa perbandingan dengan data lama. Data lama otomatis di-backup ke sheet <code>fa_detail_backup</code> dan pesanan aktif (yang belum SP2D) tetap terhitung di proyeksi.</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button onclick="UploadFaPage.exportPreviewExcel()" class="px-4 py-2 rounded-lg bg-slate-700 hover:bg-slate-800 text-white text-sm font-semibold shadow-sm">
            📥 Export Excel (.xlsx)
          </button>
          <button onclick="UploadFaPage.saveToDb()" class="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-sm">
            💾 Simpan ke Database
          </button>
        </div>
      </div>

      <!-- Panel Mitigasi & Perbandingan -->
      <div class="p-4 bg-amber-50/70 border-b border-amber-200 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div class="p-3 bg-white rounded-lg border border-amber-200">
          <span class="text-slate-400">Periode Lama → Baru</span>
          <p class="font-bold text-slate-800 mt-0.5">${oldPeriode} → ${Formatter.date(document.getElementById('fa-periode').value)}</p>
        </div>
        <div class="p-3 bg-white rounded-lg border border-amber-200">
          <span class="text-slate-400">Total Pagu Lama → Baru</span>
          <p class="font-bold text-slate-800 mt-0.5">${Formatter.rupiahCompact(oldPagu)} → ${Formatter.rupiahCompact(newPagu)}</p>
        </div>
        <div class="p-3 bg-white rounded-lg border border-amber-200">
          <span class="text-slate-400">Realisasi FA Lama → Baru</span>
          <p class="font-bold text-blue-700 mt-0.5">${Formatter.rupiahCompact(oldReal)} → ${Formatter.rupiahCompact(newReal)}</p>
        </div>
      </div>

      <div class="px-5 py-3 bg-white border-b border-slate-200 flex items-center gap-2 text-xs">
        <input id="fa-confirm-check" type="checkbox" class="rounded border-slate-300" />
        <label for="fa-confirm-check" class="font-semibold text-slate-700 cursor-pointer">
          Saya sudah memeriksa angka Pagu/Realisasi di atas dan yakin memperbarui FA Detail (data lama otomatis di-backup).
        </label>
      </div>
      <div class="overflow-x-auto max-h-[60vh]">
        <table class="w-full text-xs text-left">
          <thead class="bg-slate-100 text-slate-600 uppercase sticky top-0">
            <tr>
              <th class="px-3 py-2.5">Output</th>
              <th class="px-3 py-2.5">MAK Lengkap</th>
              <th class="px-3 py-2.5">Akun / Item</th>
              <th class="px-3 py-2.5 text-right">Pagu</th>
              <th class="px-3 py-2.5 text-right">Realisasi</th>
              <th class="px-3 py-2.5 text-right">Sisa</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${this.parsedRows.map(r => `
              <tr class="hover:bg-slate-50">
                <td class="px-3 py-2 font-bold">${Formatter.escapeHtml(r.output_kode)}</td>
                <td class="px-3 py-2 font-mono text-blue-700">${Formatter.escapeHtml(r.mak_full)}</td>
                <td class="px-3 py-2">
                  <div class="font-medium text-slate-800">${Formatter.escapeHtml(r.item_nama || r.akun_nama)}</div>
                  <div class="text-[11px] text-slate-400">${Formatter.escapeHtml(r.akun_nama)}</div>
                </td>
                <td class="px-3 py-2 text-right">${Formatter.rupiah(r.pagu)}</td>
                <td class="px-3 py-2 text-right">${Formatter.rupiah(r.realisasi_total)}</td>
                <td class="px-3 py-2 text-right font-semibold text-emerald-700">${Formatter.rupiah(r.sisa)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  },

  async saveToDb() {
    if (!this.parsedRows.length) return;
    const confirmed = document.getElementById('fa-confirm-check')?.checked;
    if (!confirmed) {
      Toast.warning('Centang kotak konfirmasi terlebih dahulu sebelum menyimpan FA Detail.');
      return;
    }
    const periode = document.getElementById('fa-periode').value;
    try {
      const res = await API.post('save_fa_parsed', {
        periode,
        rows: this.parsedRows
      }, 'Menghubungkan ke database...');
      Toast.success(res.message || 'Data FA Detail berhasil disimpan!');
      if (res.mismatch_maks && res.mismatch_maks.length > 0) {
        alert(
          `⚠️ Peringatan Mismatch MAK:\n\nKode MAK berikut ada di ticket pengadaan aktif, tetapi tidak ditemukan pada FA Detail baru:\n- ${res.mismatch_maks.join('\n- ')}\n\nMohon periksa kembali.`
        );
      }
      App.navigate('anggaran');
    } catch (err) {
      Toast.error(err.message);
    }
  },

  exportPreviewExcel() {
    if (!this.parsedRows.length) return;
    const periode = document.getElementById('fa-periode').value || new Date().toISOString().slice(0, 10);
    const rows = this.parsedRows.map(r => ({
      Output: r.output_kode,
      MAK: r.mak_full,
      SubOutput: r.output,
      Komponen: r.komponen,
      SubKomponen: r.subkomponen,
      Kode_Akun: r.akun_kode,
      Nama_Akun: r.akun_nama,
      No_Item: r.item_no,
      Nama_Item: r.item_nama,
      Pagu: Number(r.pagu) || 0,
      Realisasi_Lalu: Number(r.realisasi_lalu) || 0,
      Realisasi_Ini: Number(r.realisasi_ini) || 0,
      Realisasi_Total: Number(r.realisasi_total) || 0,
      Sisa: Number(r.sisa) || 0
    }));
    ExcelExport.exportWorkbook([{ name: 'FA_Detail_Parsed', rows }], `FA_Detail_BMB_BDC_BDB_${periode}.xlsx`);
  }
};
