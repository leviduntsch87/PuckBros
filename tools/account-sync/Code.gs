// Puck Bros account sync. Deploy -> New deployment -> Web app,
// Execute as: Me, Who has access: Anyone. Put the web app URL in
// js/core/config.js (ACCOUNT_SYNC_URL).
//
// The game posts { accounts: [ {email, name, ...stats} ] }. Each account is one
// row, keyed by email; a newer post updates the row in place.

// the Puck Bros Accounts sheet; change it to use another sheet
var SHEET_ID = '1BCAtCoJAkEJrElHb51oMqdzGmMmW-PMIpgKn7KUuG8A';

var COLS = ['email', 'name', 'created', 'updated', 'tokens', 'earned', 'owned', 'stick', 'games', 'wins', 'losses',
  'time', 'goals', 'assists', 'shots', 'saves', 'hits', 'drillRuns', 'golds', 'drills'];

function doPost(e) {
  var data;
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    return out({ ok: false, error: 'bad json' });
  }
  var list = (data && data.accounts) || [];
  if (!Array.isArray(list) || list.length > 50) return out({ ok: false, error: 'bad request' });

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = SpreadsheetApp.openById(SHEET_ID).getSheets()[0];
    if (sheet.getLastRow() === 0) sheet.appendRow(COLS);
    var last = sheet.getLastRow();
    var emails = last > 1 ? sheet.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]).toLowerCase(); }) : [];
    var saved = 0;
    list.forEach(function (a) {
      var email = String((a && a.email) || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) return;
      var row = COLS.map(function (k) {
        var v = k === 'email' ? email : a[k];
        if (typeof v === 'number') return isFinite(v) ? v : 0;
        // keep text short, and stop the sheet from treating it as a formula
        v = String(v == null ? '' : v).slice(0, k === 'drills' ? 2000 : 200);
        return /^[=+\-@]/.test(v) ? "'" + v : v;
      });
      var i = emails.indexOf(email);
      if (i >= 0) sheet.getRange(i + 2, 1, 1, COLS.length).setValues([row]);
      else {
        sheet.appendRow(row);
        emails.push(email);
      }
      saved++;
    });
    return out({ ok: true, saved: saved });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return out({ ok: true, app: 'puckbros-account-sync' });
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
