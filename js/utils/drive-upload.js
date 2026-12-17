/**
 * drive-upload.js - Konversi File ke Base64 & Upload ke Google Drive via GAS
 */

const DriveUpload = {
  fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });
  },

  async upload(file, ticketId, jenis, stageUpload) {
    if (!file) throw new Error('Pilih file terlebih dahulu.');
    // Batasi ukuran 15MB agar aman dengan limit payload GAS
    if (file.size > 15 * 1024 * 1024) {
      throw new Error('Ukuran file maksimal 15 MB. Silakan kompres PDF/gambar terlebih dahulu.');
    }

    const base64 = await this.fileToBase64(file);
    // 1) Upload file fisik ke Google Drive lewat GAS Drive Adapter (tanpa menulis DB).
    const driveMeta = await API.post('upload_to_drive', {
      ticket_id: ticketId,
      jenis: jenis,
      stage_upload: stageUpload,
      filename: file.name,
      mime_type: file.type || 'application/pdf',
      base64: base64
    }, 'Menghubungkan ke database... (Mengupload ke Google Drive)');

    // 2) Simpan metadata dokumen ke Supabase (termasuk auto-advance Stage 2).
    try {
      return await API.post('register_dokumen', {
        ticket_id: ticketId,
        jenis: jenis,
        stage_upload: stageUpload,
        filename: driveMeta.filename || file.name,
        mime_type: driveMeta.mime_type || file.type || 'application/pdf',
        gdrive_file_id: driveMeta.file_id,
        gdrive_url: driveMeta.url,
        gdrive_view_url: driveMeta.view_url,
        file_size_kb: driveMeta.size_kb || 0
      }, 'Menyimpan metadata dokumen...');
    } catch (err) {
      // Rollback file Drive jika metadata gagal disimpan.
      try {
        await API.post('delete_drive_file', { gdrive_file_id: driveMeta.file_id });
      } catch (_) {}
      throw err;
    }
  }
};
