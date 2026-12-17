/**
 * Migration.gs - Export semua sheet ke CSV di folder Google Drive baru.
 * Jalankan SEKALI dari editor Apps Script project lama (sebelum ganti ke Drive Adapter).
 * Hasil: folder "pantau-migration-YYYYMMDD-HHmm" berisi users.csv, tickets.csv, dst.
 */
function exportAllSheetsToDrive() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var stamp = Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMdd-HHmm');
  var folder = DriveApp.createFolder('pantau-migration-' + stamp);
  var sheets = ss.getSheets();

  sheets.forEach(function(sheet) {
    var name = sheet.getName();
    var values = sheet.getDataRange().getValues();
    var lines = values.map(function(row) {
      var cells = row.map(function(v) {
        return csvEscape(cellToCsvValue(v));
      });
      return cells.join(',');
    });
    var csv = '\uFEFF' + lines.join('\r\n');
    folder.createFile(name + '.csv', csv, MimeType.CSV);
  });

  var url = folder.getUrl();
  Logger.log('Folder CSV: ' + url);
  return url;
}

function cellToCsvValue(v) {
  if (v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return Utilities.formatDate(v, 'Asia/Makassar', "yyyy-MM-dd'T'HH:mm:ss");
  }
  return v;
}

function csvEscape(value) {
  var s = String(value === null || value === undefined ? '' : value);
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}
