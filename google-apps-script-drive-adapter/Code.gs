/**
 * Google Apps Script - Drive Adapter untuk Pantau Pengadaan Infokom
 *
 * Tugasnya HANYA: upload/hapus file Google Drive dan test akses folder.
 * Semua data (user, ticket, dokumen metadata, setting) ada di Supabase.
 *
 * Cara deploy:
 * 1. Buat project Apps Script baru, paste file Code.gs ini.
 * 2. Project Settings -> Script Properties -> tambahkan:
 *    SUPABASE_API_URL = https://<PROJECT-REF>.supabase.co/functions/v1/api
 * 3. Deploy -> New deployment -> Web app:
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 4. Copy URL /exec ke CONFIG.GAS_URL (js/config.js) atau menu Konfigurasi URL Server.
 */

function doGet(e) {
  return handleRequest(e, 'GET');
}

function doPost(e) {
  return handleRequest(e, 'POST');
}

function handleRequest(e, method) {
  try {
    var params = {};
    if (method === 'POST' && e.postData && e.postData.contents) {
      params = JSON.parse(e.postData.contents);
    } else if (e.parameter) {
      params = e.parameter;
    }

    var action = params.action || '';
    if (action === 'ping') {
      return ok({ message: 'Pantau Pengadaan Infokom Drive Adapter Ready', timestamp: new Date().toISOString() });
    }

    var token = params.token || '';
    if (!token) {
      return error('Unauthorized: Sesi tidak valid atau telah berakhir. Silakan login kembali.', 401);
    }

    // Validasi token ke Edge Function Supabase (server-to-server, tanpa CORS).
    var user = callSupabaseApi('validate_token', { token: token }).user;

    switch (action) {
      case 'upload_to_drive':
        return ok(uploadDokumen(params, token));
      case 'test_drive_access':
        if (user.role !== 'admin') {
          return error('Forbidden: Anda tidak memiliki akses untuk tindakan ini.', 403);
        }
        return ok(testDriveAccess(params, token));
      case 'delete_drive_file':
        return ok(deleteDriveFile(params));
      default:
        return error('Unknown action: ' + action, 400);
    }
  } catch (err) {
    return error(err.message || String(err), err.code || 500);
  }
}

function callSupabaseApi(action, payload) {
  var apiUrl = PropertiesService.getScriptProperties().getProperty('SUPABASE_API_URL');
  if (!apiUrl) {
    throw new Error('Script Property SUPABASE_API_URL belum diatur. Isi dengan URL Edge Function /functions/v1/api.');
  }

  var body = Object.assign({ action: action }, payload || {});
  var props = PropertiesService.getScriptProperties();
  var headers = {};
  var anonKey = (props.getProperty('SUPABASE_ANON_KEY') || '').trim();
  if (anonKey) {
    headers['apikey'] = anonKey;
    headers['Authorization'] = 'Bearer ' + anonKey;
  }
  var res = UrlFetchApp.fetch(apiUrl.trim(), {
    method: 'post',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
    followRedirects: true
  });

  var text = res.getContentText();
  var json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error('Respons API Supabase tidak valid: ' + text.slice(0, 200));
  }
  if (!json.success) {
    var err = new Error(json.error || 'Terjadi kesalahan pada server.');
    err.code = json.code || 400;
    throw err;
  }
  return json.data;
}

function uploadDokumen(params, token) {
  var ticketId = params.ticket_id;
  var jenis = params.jenis;
  var stageUpload = params.stage_upload || (['nodin', 'desain', 'spb'].indexOf(jenis) !== -1 ? 'stage2' : 'stage3');
  var filename = params.filename;
  var mimeType = params.mime_type || 'application/pdf';
  var base64Data = params.base64;

  if (!ticketId || !jenis || !filename || !base64Data) {
    throw new Error('Parameter upload dokumen tidak lengkap.');
  }

  var cfg = callSupabaseApi('get_drive_runtime_config', { token: token });
  var rootFolderId = (cfg.drive_root_folder_id || '').trim();
  if (!rootFolderId) {
    throw new Error('Folder Root Google Drive belum dikonfigurasi di Pengaturan.');
  }

  var stageFolder = stageUpload === 'stage2' ? 'Stage2 - Usulan' : 'Stage3 - Pengadaan';
  var result = uploadFileToDrive(base64Data, filename, mimeType, ticketId, stageFolder, rootFolderId);
  return {
    file_id: result.file_id,
    url: result.url,
    view_url: result.view_url,
    size_kb: result.size_kb,
    filename: filename,
    mime_type: mimeType
  };
}

function testDriveAccess(params, token) {
  var folderId = (params.folder_id || '').trim();
  if (!folderId) {
    var cfg = callSupabaseApi('get_drive_runtime_config', { token: token });
    folderId = (cfg.drive_root_folder_id || '').trim();
  }
  if (!folderId) {
    throw new Error('Folder Root Google Drive belum dikonfigurasi di Pengaturan.');
  }
  try {
    var folder = DriveApp.getFolderById(folderId);
    return { accessible: true, folder_name: folder.getName(), folder_id: folder.getId() };
  } catch (e) {
    throw new Error('Tidak bisa mengakses folder: ' + e.message);
  }
}

function deleteDriveFile(params) {
  var fileId = params.gdrive_file_id || '';
  if (!fileId) throw new Error('gdrive_file_id wajib diisi.');
  try {
    DriveApp.getFileById(fileId).setTrashed(true);
    return { message: 'File Drive dihapus.' };
  } catch (e) {
    throw new Error('Gagal menghapus file Drive: ' + e.message);
  }
}

// === GOOGLE DRIVE HELPERS ===

function getOrCreateSubfolder(parentFolder, name) {
  var folders = parentFolder.getFoldersByName(name);
  if (folders.hasNext()) return folders.next();
  return parentFolder.createFolder(name);
}

function uploadFileToDrive(base64Data, filename, mimeType, ticketId, stageFolderName, rootFolderId) {
  var root = DriveApp.getFolderById(rootFolderId);
  var ticketFolder = getOrCreateSubfolder(root, ticketId);
  var targetFolder = stageFolderName ? getOrCreateSubfolder(ticketFolder, stageFolderName) : ticketFolder;

  var cleanBase64 = base64Data;
  if (cleanBase64.indexOf(',') !== -1) {
    cleanBase64 = cleanBase64.split(',')[1];
  }

  var decoded = Utilities.base64Decode(cleanBase64);
  var blob = Utilities.newBlob(decoded, mimeType || 'application/octet-stream', filename);
  var file = targetFolder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  var fileId = file.getId();
  return {
    file_id: fileId,
    url: file.getUrl(),
    view_url: 'https://drive.google.com/file/d/' + fileId + '/preview',
    size_kb: Math.round(file.getSize() / 1024)
  };
}

// === RESPONSE HELPERS ===

function ok(data) {
  return ContentService
    .createTextOutput(JSON.stringify({ success: true, data: data }))
    .setMimeType(ContentService.MimeType.JSON);
}

function error(message, code) {
  return ContentService
    .createTextOutput(JSON.stringify({ success: false, error: message, code: code || 400 }))
    .setMimeType(ContentService.MimeType.JSON);
}
