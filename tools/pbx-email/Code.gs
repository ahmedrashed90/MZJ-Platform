// MZJ: reads the CDR file the PBX emails to this mailbox and sends it to the platform.
// Setup: paste in script.google.com (signed in to the dedicated mailbox), set SENDER, then run setup, test, install.
var SENDER = '';   // the address the PBX sends from, e.g. 'pbx@example.com'
var PLATFORM = 'https://mzj-platform.vercel.app';
var DONE = 'mzj-pbx-done';

function setup() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('PBX_INGEST_KEY');
  if (!key) {
    key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('PBX_INGEST_KEY', key);
  }
  Logger.log('Add this in Vercel as PBX_INGEST_KEY, then Redeploy:\n' + key);
}

function test() { run_(true); }   // reads the latest emails, saves nothing
function sync() { run_(false); }

function install() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) { ScriptApp.deleteTrigger(trigger); });
  ScriptApp.newTrigger('sync').timeBased().everyHours(1).create();
  Logger.log('Installed: emails are checked every hour.');
}

function csvFiles_(message) {
  var files = [];
  message.getAttachments().forEach(function (file) {
    var name = file.getName().toLowerCase();
    if (/\.csv$/.test(name)) files.push(file);
    else if (/\.zip$/.test(name)) Utilities.unzip(file.copyBlob().setContentType('application/zip'))
      .forEach(function (part) { if (/\.csv$/i.test(part.getName())) files.push(part); });
    else if (/\.csv\.gz$/.test(name)) files.push(Utilities.ungzip(file.copyBlob().setContentType('application/x-gzip')));
    else Logger.log('Unsupported attachment: ' + file.getName());
  });
  return files;
}

function run_(dryRun) {
  if (!SENDER) throw new Error('Set SENDER first (only mail from the PBX is accepted).');
  var key = PropertiesService.getScriptProperties().getProperty('PBX_INGEST_KEY');
  if (!key) throw new Error('Run setup first.');
  var label = GmailApp.getUserLabelByName(DONE) || GmailApp.createLabel(DONE);
  var query = 'from:' + SENDER + ' has:attachment newer_than:30d -label:' + DONE;
  var threads = GmailApp.search(query, 0, 20).reverse();
  Logger.log('Emails found: ' + threads.length);
  var failed = [];
  // The PBX may group several daily emails in one thread; re-sending is safe (the platform ignores duplicates).
  threads.forEach(function (thread) {
    var sent = 0;
    thread.getMessages().forEach(function (message) {
      if (message.getFrom().toLowerCase().indexOf(SENDER.toLowerCase()) < 0) return;
      csvFiles_(message).forEach(function (file) {
        var response = UrlFetchApp.fetch(PLATFORM + '/api/internal/pbx-ingest', {
          method: 'post', contentType: 'application/json', muteHttpExceptions: true,
          headers: { 'x-pbx-key': key },
          payload: JSON.stringify({ dryRun: dryRun, csv: file.getDataAsString('UTF-8') })
        });
        Logger.log(file.getName() + ' -> ' + response.getResponseCode() + ' ' + response.getContentText());
        if (response.getResponseCode() === 200) sent++;
        else failed.push(file.getName() + ' (' + response.getResponseCode() + ')');
      });
    });
    // A thread gets the label only after its files arrived, so failures are retried next hour.
    if (!dryRun && sent && !failed.length) thread.addLabel(label);
  });
  if (failed.length) throw new Error('Not accepted: ' + failed.join(', '));
}
