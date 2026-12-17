/**
 * api.js - Wrapper Komunikasi ke Supabase Edge Function & GAS Drive Adapter
 */

const API = {
  async call(action, data = {}, method = 'POST', loadingText = 'Menghubungkan ke database...') {
    const isDrive = Array.isArray(CONFIG.DRIVE_ACTIONS) && CONFIG.DRIVE_ACTIONS.includes(action);
    const baseUrl = isDrive ? CONFIG.GAS_URL : CONFIG.API_URL;
    const providerName = isDrive ? 'Google Apps Script (Drive)' : 'Supabase API';

    if (!baseUrl || baseUrl.includes('REPLACE_WITH_YOUR')) {
      Toast.error(`URL ${providerName} belum diatur di Pengaturan atau js/config.js.`);
      throw new Error(`URL ${providerName} belum dikonfigurasi`);
    }

    const token = localStorage.getItem('pp_token') || '';
    Loading.show(loadingText);

    try {
      let response;
      if (isDrive) {
        // GAS: gunakan GET/POST lama; text/plain agar tidak memicu preflight CORS.
        if (method === 'GET') {
          const params = new URLSearchParams({ action, token, ...data });
          response = await fetch(`${baseUrl}?${params.toString()}`, {
            method: 'GET',
            redirect: 'follow'
          });
        } else {
          response = await fetch(baseUrl, {
            method: 'POST',
            redirect: 'follow',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action, token, ...data })
          });
        }
      } else {
        // Supabase Edge Function: selalu JSON POST, token aplikasi di body.
        const headers = { 'Content-Type': 'application/json' };
        if (CONFIG.SUPABASE_ANON_KEY) {
          headers['apikey'] = CONFIG.SUPABASE_ANON_KEY;
          headers['Authorization'] = `Bearer ${CONFIG.SUPABASE_ANON_KEY}`;
        }
        response = await fetch(baseUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ action, token, ...data })
        });
      }

      const text = await response.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch (_) {
        throw new Error(`Respons ${providerName} tidak valid (HTTP ${response.status}).`);
      }

      if (!json.success) {
        if (json.code === 401 && action !== 'login') {
          Auth.clearSession();
          App.navigate('login');
        }
        throw new Error(json.error || 'Terjadi kesalahan pada server.');
      }

      return json.data;
    } catch (err) {
      if (err.name === 'TypeError' && err.message.includes('Failed to fetch')) {
        throw new Error(`Gagal terhubung ke ${providerName}. Periksa koneksi internet atau URL server.`);
      }
      throw err;
    } finally {
      Loading.hide();
    }
  },

  get(action, params = {}, loadingText = 'Menghubungkan ke database...') {
    return this.call(action, params, 'GET', loadingText);
  },

  post(action, data = {}, loadingText = 'Menghubungkan ke database...') {
    return this.call(action, data, 'POST', loadingText);
  }
};
