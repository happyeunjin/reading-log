/**
 * 우리집 독서기록장 — Google Apps Script 웹앱 서버
 *
 * - 시트: '독서기록' 탭, 1행 머리글, 2행부터 기록
 * - 열: ID | 독자 | 제목 | 저자 | KDC | 상태 | 날짜 | 별점 | 한줄평 | 수정일시
 * - 웹앱(Index.html)의 google.script.run 호출이 이 함수들을 부릅니다.
 */

var SHEET_NAME = '독서기록';
var APP_NAME = '우리집 독서기록장';
var HEADERS = ['ID', '독자', '제목', '저자', 'KDC', '상태', '날짜', '별점', '한줄평', '수정일시'];
var COL_COUNT = HEADERS.length;
var READERS = ['엄마', '아들', '딸'];
var STATUSES = ['완독', '읽는 중', '읽고 싶은 책'];
var KDC_CODES = ['000', '100', '200', '300', '400', '500', '600', '700', '800', '900'];

/** 웹앱 진입점: 주소에 ?action=... 이 있으면 JSON, 없으면 앱 화면(HTML) */
function doGet(e) {
  var action = (e && e.parameter) ? String(e.parameter.action || '') : '';
  if (action) {
    try {
      if (action === 'list' || action === 'books') return jsonOut_(listPayload_());
      if (action === 'status') return jsonOut_(statusPayload_());
      if (action === 'ping') return jsonOut_({ ok: true, app: APP_NAME });
      return jsonOut_({ ok: false, error: 'unknown-action: ' + action });
    } catch (err) {
      return jsonOut_({ ok: false, error: errorText_(err) });
    }
  }
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle(APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1');
}

/**
 * GitHub Pages 앱(PWA)이 부르는 JSON API.
 * 본문은 { action: 'upsert' | 'delete' | 'import' | 'list', ... } 형태의 JSON 문자열입니다.
 */
function doPost(e) {
  var body = {};
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '';
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    return jsonOut_({ ok: false, error: 'bad-json' });
  }

  try {
    var action = String(body.action || '');
    if (action === 'upsert') return jsonOut_(upsertBook(body.book));
    if (action === 'delete') return jsonOut_(deleteBook(body.id));
    if (action === 'import') return jsonOut_(importBooks(body.books || body.list, body.mode));
    if (action === 'list') return jsonOut_(listPayload_());
    return jsonOut_({ ok: false, error: 'unknown-action: ' + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: errorText_(err) });
  }
}

function listPayload_() {
  var ss = getSpreadsheet_();
  var books = getBooks();
  return {
    ok: true,
    app: APP_NAME,
    title: ss.getName(),
    sheetName: SHEET_NAME,
    sheetUrl: ss.getUrl(),
    count: books.length,
    books: books,
    serverTime: new Date().toISOString()
  };
}

function statusPayload_() {
  var ss = getSpreadsheet_();
  var sh = ensureSheet_();
  return {
    ok: true,
    app: APP_NAME,
    title: ss.getName(),
    sheetName: sh.getName(),
    sheetUrl: ss.getUrl(),
    count: Math.max(0, sh.getLastRow() - 1)
  };
}

/** 브라우저가 바로 읽을 수 있는 JSON 응답 */
function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function errorText_(err) {
  return String(err && err.message ? err.message : err);
}

/* ─────────────────────────── 시트 준비 ─────────────────────────── */

function getSpreadsheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    var props = PropertiesService.getScriptProperties();
    var id = props.getProperty('SPREADSHEET_ID');
    if (id) ss = SpreadsheetApp.openById(id);
  }
  if (!ss) throw new Error('스프레드시트를 찾을 수 없어요. 이 스크립트를 스프레드시트에 연결해 주세요.');
  return ss;
}

function ensureSheet_() {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.setFrozenRows(1);
  }
  ensureHeader_(sh);
  return sh;
}

function ensureHeader_(sh) {
  var first = sh.getRange(1, 1, 1, COL_COUNT).getValues()[0];
  var same = true;
  for (var i = 0; i < COL_COUNT; i++) {
    if (String(first[i]).trim() !== HEADERS[i]) { same = false; break; }
  }
  if (same) return;

  sh.getRange(1, 1, 1, COL_COUNT).setValues([HEADERS]);
  sh.getRange(1, 1, 1, COL_COUNT)
    .setFontWeight('bold')
    .setFontSize(11)
    .setBackground('#f4e3d7')
    .setFontColor('#2a2420')
    .setVerticalAlignment('middle')
    .setHorizontalAlignment('left');
  sh.setFrozenRows(1);
}

/* ─────────────────────────── 읽기 ─────────────────────────── */

/** 시트의 모든 책을 돌려줍니다. */
function getBooks() {
  var sh = ensureSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, COL_COUNT).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var book = rowToBook_(values[i]);
    if (!book.id && !book.title) continue; // 빈 줄
    if (!book.id) {
      book.id = makeId_();
      sh.getRange(i + 2, 1).setValue(book.id); // 나중에 수정할 수 있게 ID 채워 둠
    }
    out.push(book);
  }
  return out;
}

function rowToBook_(row) {
  return {
    id: text_(row[0]),
    reader: pick_(text_(row[1]), READERS, '엄마'),
    title: text_(row[2]),
    author: text_(row[3]),
    kdc: text_(row[4]),
    status: pick_(text_(row[5]), STATUSES, '완독'),
    date: dateString_(row[6]),
    rating: rating_(row[7]),
    review: row[8] == null ? '' : String(row[8]),
    updatedAt: (Object.prototype.toString.call(row[9]) === '[object Date]')
      ? row[9].toISOString()
      : text_(row[9])
  };
}

/* ─────────────────────────── 쓰기 ─────────────────────────── */

/**
 * 책 한 권을 저장합니다. 같은 ID가 있으면 그 줄을 고치고, 없으면 새 줄을 더합니다.
 * @param {Object} book {id, reader, title, author, kdc, status, date, rating, review}
 * @return {{ok: boolean, created: boolean, book: Object}}
 */
function upsertBook(book) {
  if (!book || !text_(book.title)) throw new Error('책 제목이 없어요.');

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = ensureSheet_();
    var now = new Date().toISOString();
    var id = text_(book.id) || makeId_();
    var row = bookToRow_(book, id, now);
    var rowIndex = findRowById_(sh, id);

    if (rowIndex > 0) {
      sh.getRange(rowIndex, 1, 1, COL_COUNT).setValues([row]);
    } else {
      var target = Math.max(sh.getLastRow() + 1, 2);
      sh.getRange(target, 1, 1, COL_COUNT).setValues([row]);
    }
    SpreadsheetApp.flush();
    return { ok: true, created: rowIndex < 0, book: rowToBook_(row) };
  } finally {
    lock.releaseLock();
  }
}

/** ID로 책 한 권을 지웁니다. */
function deleteBook(id) {
  var key = text_(id);
  if (!key) throw new Error('지울 책 ID가 없어요.');

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = ensureSheet_();
    var rowIndex = findRowById_(sh, key);
    if (rowIndex < 0) return { ok: true, deleted: false };
    sh.deleteRow(rowIndex);
    SpreadsheetApp.flush();
    return { ok: true, deleted: true };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 여러 권을 한 번에 넣습니다.
 * @param {Array<Object>} books
 * @param {string} mode 'replace' | 'merge'
 *   replace — 시트의 책 목록을 지우고 이 목록으로 바꿉니다.
 *   merge   — 독자+제목+날짜가 같은 책은 건너뛰고 나머지만 더합니다.
 * @return {{ok: boolean, mode: string, added: number, skipped: number, total: number}}
 */
function importBooks(books, mode) {
  var list = Array.isArray(books) ? books : [];
  var action = mode === 'replace' ? 'replace' : 'merge';
  var items = [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] && text_(list[i].title)) items.push(list[i]);
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = ensureSheet_();

    if (action === 'replace') {
      var last = sh.getLastRow();
      if (last > 1) sh.getRange(2, 1, last - 1, COL_COUNT).clearContent();
    }

    var existing = {};
    if (action === 'merge') {
      existing = existingSignatures_(sh);
    }

    var now = new Date().toISOString();
    var rows = [];
    var seen = {};
    var skipped = 0;
    for (var j = 0; j < items.length; j++) {
      var b = items[j];
      var id = text_(b.id) || makeId_();
      var row = bookToRow_(b, id, text_(b.updatedAt) || now);
      var sig = signature_(row);
      if (action === 'merge' && (existing[sig] || seen[sig])) { skipped++; continue; }
      if (seen[sig]) { skipped++; continue; }
      seen[sig] = true;
      rows.push(row);
    }

    if (rows.length) {
      var start = 2;
      if (action === 'merge') {
        var lastRow = sh.getLastRow();
        start = Math.max(lastRow + 1, 2);
      }
      sh.getRange(start, 1, rows.length, COL_COUNT).setValues(rows);
    }
    SpreadsheetApp.flush();
    return {
      ok: true,
      mode: action,
      added: rows.length,
      skipped: skipped,
      total: sh.getLastRow() - 1 > 0 ? sh.getLastRow() - 1 : 0
    };
  } finally {
    lock.releaseLock();
  }
}

/** 웹앱이 연결 상태와 시트 위치를 확인할 때 씁니다. */
function getStatus() {
  var ss = getSpreadsheet_();
  var sh = ensureSheet_();
  return {
    ok: true,
    title: ss.getName(),
    sheetName: sh.getName(),
    url: ss.getUrl(),
    count: Math.max(0, sh.getLastRow() - 1)
  };
}

/* ─────────────────────────── 도우미 ─────────────────────────── */

function bookToRow_(b, id, updatedAt) {
  var rating = rating_(b.rating);
  return [
    id,
    pick_(text_(b.reader), READERS, '엄마'),
    text_(b.title).slice(0, 200),
    text_(b.author).slice(0, 120),
    KDC_CODES.indexOf(text_(b.kdc)) > -1 ? text_(b.kdc) : '',
    pick_(text_(b.status), STATUSES, '완독'),
    dateString_(b.date) || todayISO_(),
    rating > 0 ? rating : '',
    b.review == null ? '' : String(b.review).slice(0, 2000),
    updatedAt || new Date().toISOString()
  ];
}

function findRowById_(sh, id) {
  var last = sh.getLastRow();
  if (last < 2) return -1;
  var ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (text_(ids[i][0]) === id) return i + 2;
  }
  return -1;
}

function existingSignatures_(sh) {
  var map = {};
  var last = sh.getLastRow();
  if (last < 2) return map;
  var values = sh.getRange(2, 1, last - 1, COL_COUNT).getValues();
  for (var i = 0; i < values.length; i++) map[signature_(values[i])] = true;
  return map;
}

/** 독자 + 제목 + 날짜 로 같은 책을 가려냅니다. */
function signature_(row) {
  return text_(row[1]) + '|' + text_(row[2]).toLowerCase() + '|' + dateString_(row[6]);
}

function text_(v) {
  return String(v == null ? '' : v).trim();
}

function pick_(value, allowed, fallback) {
  return allowed.indexOf(value) > -1 ? value : fallback;
}

function rating_(v) {
  var n = Number(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));
  if (!isFinite(n) || n < 0) return 0;
  return Math.min(5, Math.round(n));
}

function dateString_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  var s = text_(v);
  var m = s.match(/^(\d{4})[-.\/]\s?(\d{1,2})[-.\/]\s?(\d{1,2})/);
  if (m) {
    return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  }
  return '';
}

function todayISO_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function makeId_() {
  return 'b' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
}

/**
 * 처음 한 번만 실행하면 시트 모양(머리글·굵게·배경·고정)을 잡아 줍니다.
 * 편집기에서 setupSheet 를 고르고 실행해도 됩니다.
 */
function setupSheet() {
  var sh = ensureSheet_();
  sh.getRange(1, 1, 1, COL_COUNT)
    .setFontWeight('bold')
    .setFontSize(11)
    .setBackground('#f4e3d7')
    .setFontColor('#2a2420')
    .setVerticalAlignment('middle');
  sh.setFrozenRows(1);
  sh.getRange(2, 7, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat('@'); // 날짜 열은 글자로
  sh.setColumnWidth(1, 210);
  sh.setColumnWidth(2, 60);
  sh.setColumnWidth(3, 230);
  sh.setColumnWidth(4, 130);
  sh.setColumnWidth(5, 60);
  sh.setColumnWidth(6, 95);
  sh.setColumnWidth(7, 100);
  sh.setColumnWidth(8, 60);
  sh.setColumnWidth(9, 300);
  sh.setColumnWidth(10, 160);
  return 'ok';
}
