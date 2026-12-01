const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const ts = require('typescript');

function load(file, mocks = {}) {
  const result = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  assert.equal(result.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0, file);
  const m = { exports: {} };
  new Function('module', 'exports', 'require', result.outputText)(m, m.exports, key => {
    if (key in mocks) return mocks[key];
    if (key.startsWith('.')) {
      const target = path.resolve(path.dirname(file), key.replace(/\.js$/, '.ts'));
      if (fs.existsSync(target)) return load(target, mocks);
    }
    return require(key);
  });
  return m.exports;
}

const DAY = 86400, NORMAL = 43200, PERSISTENT = DAY * 30;
const id = '11111111-1111-4111-8111-111111111111';
const id2 = '22222222-2222-4222-8222-222222222222';
const account = { id, full_name:'User A', is_active:true, is_archived:false, persistent_login:false, version:1 };
const other = { id:id2, full_name:'User B', is_active:true, is_archived:false, persistent_login:false, version:1 };
const accounts = new Map([[id,account],[id2,other]]);
const sessions = new Map();
const calls = [];
let now = 10000000, allowed = true, actor, checks = 0;
const profileAccess = { permissions:[], inheritedPermissions:[], directPermissions:[], deniedPermissions:[], systemAccess:{}, permissionVersion:1 };
const keyHash = token => crypto.createHash('sha256').update(token).digest('hex');
function req(token) { return { headers:{ cookie:token ? `mzj_session=${token}` : '', 'user-agent':'test' }, query:{}, method:'GET' }; }
function res() { return { statusCode:200, headers:{}, setHeader(k,v){ this.headers[k]=v; }, status(n){ this.statusCode=n; return this; }, json(v){this.body=v; return this;} }; }
function tokenOf(r) { return /^mzj_session=([^;]+)/.exec(r.headers['Set-Cookie'])[1]; }
function ageOf(r) { return Number(/Max-Age=(\d+)/.exec(r.headers['Set-Cookie'])[1]); }
function check(label, fn) { return Promise.resolve().then(fn).then(()=>{checks++; console.log('PASS:',label);}); }
async function sql(parts, ...values) {
  const q = parts.join('?').replace(/\s+/g,' ').trim();
  calls.push({q,values});
  if(q.startsWith('insert into core.sessions')) {
    assert.match(q,/case when u\.persistent_login then \?::int else \?::int end/);
    assert.match(q,/u\.is_active=true/);
    assert.match(q,/returning floor\(extract\(epoch from expires_at-now\(\)\)\)::int as max_age/);
    const a=accounts.get(values.at(-1));
    if(!a?.is_active) return [];
    assert.equal(values[1],720); assert.equal(values[2],12);
    const max_age=a.persistent_login?PERSISTENT:NORMAL;
    sessions.set(values[0],{user_id:a.id, version:a.version, expires:now+max_age, verified_device_id:q.includes('verified_device_id)')?values.at(-2):null});
    return [{max_age}];
  }
  if(q.startsWith('select s.user_id::text,s.verified_device_id')) {
    assert.match(q,/s\.expires_at>now\(\)/); assert.match(q,/s\.permission_version=u\.permission_version/); assert.match(q,/u\.is_active=true/);
    const s=sessions.get(values[0]); const a=s&&accounts.get(s.user_id);
    if(!s||!a?.is_active||a.version!==s.version||s.expires<=now) return [];
    return [{user_id:s.user_id, verified_device_id:s.verified_device_id, persistent_login:a.persistent_login, remaining_seconds:s.expires-now}];
  }
  if(q.startsWith('select u.id::text,u.employee_no,u.full_name')) {
    const a=accounts.get(values[0]); return a?.is_active?[a]:[];
  }
  if(q.startsWith('update core.sessions set last_seen_at')) return [];
  if(q.startsWith('update core.sessions s set expires_at')) {
    assert.match(q,/s\.expires_at>now\(\)/); assert.match(q,/s\.permission_version=u\.permission_version/); assert.match(q,/u\.is_active=true and u\.persistent_login=true/);
    assert.match(q,/s\.expires_at<=now\(\)/);
    assert.equal(values[0],720); assert.equal(values[2],29*DAY);
    const s=sessions.get(values[1]); const a=s&&accounts.get(s.user_id);
    if(!s||!a?.is_active||!a.persistent_login||a.version!==s.version||s.expires<=now||s.expires>now+29*DAY) return [];
    s.expires=now+PERSISTENT;return [{remaining_seconds:PERSISTENT}];
  }
  if(q.startsWith('delete from core.sessions where token_hash=')) {sessions.delete(values[0]);return [];}
  if(q.startsWith('select persistent_login,is_active,is_archived from core.users')) {assert.match(q,/for update$/);const a=accounts.get(values[0]);return a?[{...a}]:[];}
  if(q.startsWith('update core.users set persistent_login=true')) {accounts.get(values[0]).persistent_login=true;return [];}
  if(q.startsWith('update core.users set persistent_login=false')) {assert.match(q,/permission_version=permission_version\+1/);const a=accounts.get(values[0]);a.persistent_login=false;a.version++;return [];}
  if(q.startsWith('delete from core.sessions where user_id=')) {for(const [k,s] of sessions) if(s.user_id===values[0])sessions.delete(k);return [];}
  throw Error('Unexpected SQL: '+q);
}
sql.begin = async f=>f(sql);
const shared = load('shared/access-control.ts');
const audit=[];
const accessMocks = { getEffectiveAccess:async()=>profileAccess, hasPermission:shared.hasPermission, logSecurityEvent:async value=>{audit.push(value);} };
const auth = load('server/_auth.ts', {'./_db.js':{getSql:()=>sql}, './_access-control-schema.js':{ensureAccessControlSchema:async()=>{}}, './_access-control.js':accessMocks, './_attendance.js':{isAttendanceSessionAllowed:async()=>allowed}});
const me = load('server/auth/me.ts',{'../_auth.js':auth}).default;
const adminApi = load('server/access-control.ts', {'./_db.js':{getSql:()=>sql}, './_auth.js':{requireUser:async()=>actor,requestIp:()=>null}, './_operations-schema.js':{ensureOperationsSchema:async()=>{}}, './_access-control.js':accessMocks,'../shared/access-control.js':shared}).default;
async function login(uid=id, device=null) { const r=res();await auth.createSession(req(),r,uid,{verifiedDeviceId:device});return {r,token:tokenOf(r)}; }
async function verify(token) { const r=res();await me(req(token),r);return r; }
async function toggle(uid,enabled,admin=true) {
  actor={...profileAccess,id:'admin',permissions:admin?['platform.superadmin']:['settings.users.update']};
  const r=res();const request={...req(),method:'POST',body:{action:'set_persistent_login',userId:uid,enabled}};
  const previous=console.error;console.error=()=>{};try{await adminApi(request,r);}finally{console.error=previous;}return r;
}
const renewalCount=()=>calls.filter(x=>x.q.startsWith('update core.sessions s set expires_at')).length;
async function run(){
  let ordinary, persistent, oldOther;
  await check('Ordinary user retains 12-hour cookie and database expiry',async()=>{ordinary=await login();assert.equal(ageOf(ordinary.r),NORMAL);assert.equal(sessions.get(keyHash(ordinary.token)).expires-now,NORMAL);assert.match(ordinary.r.headers['Set-Cookie'],/HttpOnly; SameSite=Lax/);});
  await check('Ordinary heartbeat does not renew or issue a cookie',async()=>{const n=renewalCount();const r=await verify(ordinary.token);assert.equal(r.statusCode,200);assert.equal(r.headers['Set-Cookie'],undefined);assert.equal(renewalCount(),n);});
  await check('Non-admin cannot change policy even with user edit permission',async()=>{const r=await toggle(id,true,false);assert.equal(r.statusCode,403);assert.equal(account.persistent_login,false);});
  await check('Invalid policy rejected without database mutation',async()=>{assert.equal((await toggle(id,'true')).statusCode,400);assert.equal((await toggle('bad',true)).statusCode,400);});
  await check('Admin selects one user; no effect on other user',async()=>{oldOther=await login(id2);const r=await toggle(id,true);assert.equal(r.statusCode,200);assert.equal(account.persistent_login,true);assert.equal(other.persistent_login,false);assert.equal(audit.at(-1).action,'persistent_login_changed');assert.ok(sessions.has(keyHash(ordinary.token)));});
  await check('Current valid session upgrades on next existing heartbeat',async()=>{const r=await verify(ordinary.token);assert.equal(r.statusCode,200);assert.equal(ageOf(r),PERSISTENT);assert.equal(tokenOf(r),ordinary.token);assert.equal(sessions.get(keyHash(ordinary.token)).expires-now,PERSISTENT);});
  await check('Persistent login preserves device and issues matching cookie',async()=>{persistent=await login(id,'device-1');assert.equal(ageOf(persistent.r),PERSISTENT);assert.equal(sessions.get(keyHash(persistent.token)).verified_device_id,'device-1');});
  await check('No database expiry write for frequent heartbeats',async()=>{const n=renewalCount();now+=10;const r=await verify(persistent.token);assert.equal(ageOf(r),PERSISTENT-10);assert.equal(renewalCount(),n);});
  await check('After a day the existing heartbeat extends the rolling window',async()=>{now+=DAY;const r=await verify(persistent.token);assert.equal(ageOf(r),PERSISTENT);assert.equal(sessions.get(keyHash(persistent.token)).expires-now,PERSISTENT);});
  await check('Other API routes do not alter cookie or expiry',async()=>{now+=DAY;const n=renewalCount();const r=res();assert.ok(await auth.requireUser(req(persistent.token),r));assert.equal(renewalCount(),n);assert.equal(r.headers['Set-Cookie'],undefined);});
  await check('Expired sessions cannot be revived',async()=>{const t=await login();sessions.get(keyHash(t.token)).expires=now;const r=await verify(t.token);assert.equal(r.statusCode,401);assert.equal(r.headers['Set-Cookie'],undefined);});
  await check('Attendance/device rejection removes token before renewal',async()=>{const t=await login(id,'device-2');allowed=false;const r=await verify(t.token);allowed=true;assert.equal(r.statusCode,401);assert.ok(!sessions.has(keyHash(t.token)));assert.equal(r.headers['Set-Cookie'],undefined);});
  await check('Inactive account cannot renew or receive persistent login',async()=>{const t=await login();account.is_active=false;assert.equal((await verify(t.token)).statusCode,401);assert.equal((await toggle(id,true)).statusCode,409);account.is_active=true;});
  await check('Permission version mismatch cannot renew',async()=>{const t=await login();sessions.get(keyHash(t.token)).version--;assert.equal((await verify(t.token)).statusCode,401);});
  await check('Manual logout invalidates token and clears cookie',async()=>{const t=await login();const r=res();await auth.clearSession(req(t.token),r);assert.equal(ageOf(r),0);assert.ok(!sessions.has(keyHash(t.token)));assert.equal((await verify(t.token)).statusCode,401);});
  await check('Removing persistent policy revokes all target sessions, not other users',async()=>{const t=await login();const oldVersion=account.version;const r=await toggle(id,false);assert.equal(r.statusCode,200);assert.equal(account.version,oldVersion+1);assert.equal(account.persistent_login,false);assert.equal((await verify(t.token)).statusCode,401);assert.ok(sessions.has(keyHash(oldOther.token)));assert.equal(ageOf((await login()).r),NORMAL);});
  await check('Re-enabling does not resurrect revoked tokens',async()=>{await toggle(id,true);assert.equal((await verify(persistent.token)).statusCode,401);});
  await check('Schema and UI have opt-in defaults and admin-only tab',()=>{const schema=fs.readFileSync('server/_access-control-schema.ts','utf8');const ui=fs.readFileSync('src/access-control/UsersPermissionsPanel.tsx','utf8');const migration=fs.readFileSync('database/migrations/20261130_user_persistent_login.sql','utf8');assert.match(schema,/persistent_login boolean not null default false/);assert.match(migration,/persistent_login boolean not null default false/);assert.match(ui,/if \(key === "sessions"\) return canManageSessions/);assert.match(ui,/set_persistent_login/);assert.match(ui,/sessionUsers\.map/);const result=ts.transpileModule(ui,{fileName:'UsersPermissionsPanel.tsx',reportDiagnostics:true,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}});assert.equal(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);});
  console.log(`${checks}/${checks} persistent login checks passed (mock database, actual auth and access-control handlers).`);
}
run().catch(err=>{console.error(err);process.exitCode=1;});
