/**
 * login.js - Halaman Login (admin, user, pbj)
 */

const LoginPage = {
  render(container) {
    const isConfigured = CONFIG.API_URL && !CONFIG.API_URL.includes('REPLACE_WITH')
      && CONFIG.GAS_URL && !CONFIG.GAS_URL.includes('REPLACE_WITH');

    container.innerHTML = `
      <div class="min-h-[85vh] flex items-center justify-center">
        <div class="w-full max-w-md bg-white rounded-2xl shadow-xl border border-slate-200 p-8">
          <div class="text-center mb-6">
            <div class="w-14 h-14 mx-auto rounded-2xl bg-blue-600 text-white flex items-center justify-center text-2xl font-bold shadow-lg shadow-blue-600/30 mb-3">
              PP
            </div>
            <h1 class="text-xl font-bold text-slate-900">Pantau Pengadaan Infokom</h1>
            <p class="text-sm text-slate-500 mt-1">Monitoring Pesanan, Anggaran MAK & Proyeksi Realisasi</p>
          </div>

          ${!isConfigured ? `
            <div class="mb-5 p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              <p class="font-semibold mb-1">⚠️ URL Supabase API / GAS Drive Adapter belum lengkap</p>
              <p class="mb-2">Masukkan URL Edge Function Supabase dan URL Web App GAS Drive Adapter sebelum login/upload dokumen.</p>
              <button type="button" onclick="LoginPage.openServerConfig()" class="px-3 py-1 bg-amber-600 text-white rounded font-medium hover:bg-amber-700">
                Atur URL Server Sekarang
              </button>
            </div>
          ` : ''}

          <form id="login-form" class="space-y-4">
            <div>
              <label class="block text-sm font-medium text-slate-700 mb-1">Username</label>
              <input id="login-username" type="text" required placeholder="admin / user / pbj"
                class="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" />
            </div>

            <div>
              <label class="block text-sm font-medium text-slate-700 mb-1">Password</label>
              <input id="login-password" type="password" required placeholder="••••••••••••"
                class="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" />
            </div>

            <div id="login-error" class="hidden p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium"></div>

            <button type="submit"
              class="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg shadow-sm transition text-sm">
              Masuk ke Aplikasi
            </button>
          </form>

          <div class="mt-6 pt-5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-400">
            <span>Role: admin, user, pbj</span>
            <button type="button" onclick="LoginPage.openServerConfig()" class="text-blue-600 hover:underline">
              Konfigurasi URL Server
            </button>
          </div>
        </div>
      </div>
    `;

    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('login-username').value.trim();
      const password = document.getElementById('login-password').value;
      const errBox = document.getElementById('login-error');
      errBox.classList.add('hidden');

      try {
        const user = await Auth.login(username, password);
        Toast.success(`Selamat datang, ${user.nama}!`);
        App.navigate('dashboard');
      } catch (err) {
        errBox.textContent = err.message || 'Login gagal.';
        errBox.classList.remove('hidden');
      }
    });
  },

  openServerConfig() {
    const currentApi = CONFIG.API_URL.includes('REPLACE_WITH') ? '' : CONFIG.API_URL;
    const currentGas = CONFIG.GAS_URL.includes('REPLACE_WITH') ? '' : CONFIG.GAS_URL;
    const currentKey = CONFIG.SUPABASE_ANON_KEY || '';
    Modal.open(`
      <div class="p-6 space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="text-lg font-bold text-slate-900">Konfigurasi URL Server</h3>
          <button onclick="Modal.close()" class="text-slate-400 hover:text-slate-600 text-xl">&times;</button>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Supabase Edge Function URL (API data)</label>
          <input id="api-url-input" type="url" value="${Formatter.escapeHtml(currentApi)}" placeholder="https://<project-ref>.supabase.co/functions/v1/api"
            class="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono mb-1 focus:ring-2 focus:ring-blue-500 outline-none" />
          <p class="text-[11px] text-slate-400">Semua data (login, ticket, anggaran, user) lewat URL ini.</p>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Supabase Anon / Publishable Key</label>
          <input id="supabase-key-input" type="text" value="${Formatter.escapeHtml(currentKey)}" placeholder="eyJhbGciOiJIUzI1NiIs..."
            class="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono mb-1 focus:ring-2 focus:ring-blue-500 outline-none" />
          <p class="text-[11px] text-slate-400">Project Settings → API → anon/publishable key. Bukan service_role key.</p>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Google Apps Script Drive Adapter URL</label>
          <input id="gas-url-input" type="url" value="${Formatter.escapeHtml(currentGas)}" placeholder="https://script.google.com/macros/s/.../exec"
            class="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono mb-1 focus:ring-2 focus:ring-blue-500 outline-none" />
          <p class="text-[11px] text-slate-400">Hanya untuk upload/hapus file dokumen di Google Drive.</p>
        </div>
        <div class="flex justify-end gap-2 pt-2">
          <button onclick="Modal.close()" class="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50">Batal</button>
          <button onclick="LoginPage.saveServerConfig()" class="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">Simpan URL</button>
        </div>
      </div>
    `, 'max-w-lg');
  },

  saveServerConfig() {
    const apiVal = document.getElementById('api-url-input').value.trim();
    const gasVal = document.getElementById('gas-url-input').value.trim();
    const keyVal = document.getElementById('supabase-key-input').value.trim();
    if (!apiVal) {
      Toast.warning('URL Supabase API tidak boleh kosong.');
      return;
    }
    localStorage.setItem('api_url_override', apiVal);
    CONFIG.API_URL = apiVal;
    if (keyVal) {
      localStorage.setItem('supabase_anon_key_override', keyVal);
      CONFIG.SUPABASE_ANON_KEY = keyVal;
    } else {
      localStorage.removeItem('supabase_anon_key_override');
      CONFIG.SUPABASE_ANON_KEY = '';
    }
    if (gasVal) {
      localStorage.setItem('gas_url_override', gasVal);
      CONFIG.GAS_URL = gasVal;
    } else {
      localStorage.removeItem('gas_url_override');
    }
    Modal.close();
    Toast.success('URL Server disimpan.');
    this.render(document.getElementById('app'));
  }
};
