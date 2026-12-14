/** Static checks: automatic preparation + activation of complete posts (final file, caption, hashtags). */
import assert from 'node:assert/strict';
import fs from 'node:fs';

const workflow = fs.readFileSync('server/marketing/workflow.ts', 'utf8');
const settings = fs.readFileSync('server/_marketing-bulkpublish-settings.ts', 'utf8');
const api = fs.readFileSync('server/marketing/platform-connections.ts', 'utf8');
const panel = fs.readFileSync('src/marketing/components/BulkPublishSettingsPanel.tsx', 'utf8');

const runner = workflow.slice(workflow.indexOf('export async function runAutoActivation'), workflow.indexOf('export async function runDueWorkflowPublications'));
assert.ok(runner.length > 500, 'runAutoActivation exists');

// Off until a person turns it on; acts as that person.
assert.match(settings, /export async function getAutoActivationSettings/);
assert.match(settings, /enabled = row\?\.settings\?\.enabled === true && Boolean\(row\?\.updated_by\)/, 'needs the person who enabled it');
assert.match(settings, /typeof enabled !== "boolean"\) throw/);
assert.match(runner, /if \(!settings\.enabled \|\| !settings\.enabledBy\) return result;/);
assert.match(runner, /publishControlSettings\(sql\)\)\.enabled\) return result;/, 'the publish-button kill switch still applies');
assert.match(runner, /loadUserProfile\(settings\.enabledBy\)/);

// Scope: approved agendas only, the next 7 days only, never past days.
assert.match(runner, /pl\.kind='agenda' and pl\.review_status='publishing'/);
assert.match(runner, /l\.scheduled_on between \(now\(\) at time zone 'Asia\/Riyadh'\)::date and \(now\(\) at time zone 'Asia\/Riyadh'\)::date \+ 7/);
assert.doesNotMatch(runner, /and i\.status='approved'/, 'no approved-product gate: any ready final file publishes');
assert.match(runner, /coalesce\(l\.manual_post_url,''\)=''/, 'a recorded link means it was published by hand');
assert.match(runner, /btrim\(coalesce\(l\.caption,''\)\)<>''.*btrim\(coalesce\(l\.hashtags,''\)\)<>''/s);
assert.match(runner, /jf\.category='final' and f\.status='ready'/, 'needs a ready final file');
assert.match(runner, /autoActivationOff' is distinct from 'true'/, 'a post a person stopped is left alone');
assert.match(runner, /was_manual/, 'manual-flagged posts are prepared again');
assert.match(runner, /limit 20/);

// Manual formats and late posts are skipped, never published by surprise.
assert.doesNotMatch(workflow, /autoActivationExcluded/, 'only the two truly manual kinds are skipped');
assert.match(runner, /workManualOnlyPublish\(code, name, row\.media_kind\)\) \{ result\.skipped\+\+/);
assert.match(runner, /clock\.minutes > 21 \* 60/, 'late posts publish now, never after 21:00');

// One code path: the interactive prepare + activate with the same gates.
assert.match(runner, /savePreparation\(sql, owner,/);
assert.match(runner, /setLineAutoPublish\(sql, owner, \{ lineId: row\.line_id, automatic: true \}, true\)/);
assert.match(runner, /if \(!row\.schedule_id \|\| row\.was_manual\) await savePreparation/, 'a prepared post is only activated; manual-flagged ones are re-prepared');

// Stopping by hand sticks; activating clears the marker; editing the copy keeps it.
assert.match(workflow, /-'autoActivated' \|\| \$\{tx\.json\(\{ autoActivationOff: true \}\)\}/);
assert.match(workflow, /publish_options=\(publish_options-'autoActivationOff'\) \|\|/);
assert.match(workflow, /old\?\.publish_options\?\.autoActivationOff === true \? \{ autoActivationOff: true \}/);

// Runs before the due query in the same tick, and reports its result.
const due = workflow.slice(workflow.indexOf('export async function runDueWorkflowPublications'));
assert.ok(due.indexOf('runAutoActivation(sql, services)') > 0 && due.indexOf('runAutoActivation(sql, services)') < due.indexOf('const due = await sql'));
assert.match(due, /bulkLinked: linked, autoActivation \}/);

// Settings API + panel toggle (off by default in the UI until saved).
assert.match(api, /action === "save_auto_activation_settings"/);
assert.match(api, /autoActivation: await getAutoActivationSettings\(sql\)/);
assert.match(panel, /save_auto_activation_settings/);
assert.match(panel, /data-testid="auto-activation"/);
console.log('marketing auto activation checks passed');

// Undoing an approval is a person's decision: no automatic re-preparation from the old files.
assert.match(workflow, /status='cancelled',\s*publish_options=\(publish_options-'autoPublish'[\s\S]{0,120}autoActivationOff":true/, 'undo marks the cancelled preparation as stopped by a person');
assert.match(runner, /ss\.status='cancelled' and ss\.publish_options->>'autoActivationOff'='true'/, 'auto-activation skips a line whose preparation was cancelled by an undo');
