const fs=require('fs'),assert=require('assert');
const r=p=>fs.readFileSync(p,'utf8');
const x=r('server/_direct-x-ads.ts'),ds=r('server/_direct-social.ts'),dp=r('server/marketing/direct-publish.ts'),ui=r('src/marketing/pages/DirectPublishPage.tsx');
// read-only: scopes and tools
assert(/const SCOPES = \["ads\.read", "offline\.access"\]/.test(x),'X Ads uses read-only scopes');
assert(!/ads\.write/.test(x.replace(/\/\/.*$/gm,'')),'no write scope requested');
const tools=(x.match(/X_ADS_READ_TOOLS = \[([\s\S]*?)\] as const/)||[])[1]||'';
assert(tools&&!/create_|update_|activate_|delete_|pause_/.test(tools),'only read tools are allowlisted');
assert(/if \(!X_ADS_READ_TOOLS\.includes\(name\)\)/.test(x),'every tool call is checked against the read allowlist');
// OAuth shape from X docs: PKCE S256, confidential client uses Basic auth, refresh token rotates
assert(/code_challenge_method", "S256"/.test(x)&&/authorization: basicAuth\(\)/.test(x),'PKCE + client_secret_basic');
assert(!/client_secret:/.test(x),'client secret is never sent in the body');
assert(/clean\(refreshed\.refresh_token\) \|\| refreshToken/.test(x),'rotated refresh token is saved');
// secrets stay out of responses
assert(!/accessToken[^;\n]*clip|clip\([^)]*accessToken/.test(x),'tokens are never part of probe output');
// wiring
assert(/"x_ads"/.test(ds)&&/'x_ads'\)/.test(ds)&&/DIRECT_SOCIAL_SCHEMA_VERSION = 5/.test(ds),'schema v5 allows x_ads');
assert(/x-ads-callback/.test(ds)&&/x-ads-callback/.test(r('api/index.ts'))&&/x-ads-callback/.test(r('server/_api-permissions.ts')),'callback route registered like the X console value');
assert(/"x_ads_connect", "x_ads_disconnect", "x_ads_probe"/.test(dp),'connect/probe need connections.manage');
assert(/x_ads_probe/.test(ui)&&/X_ADS_CLIENT_ID/.test(ds),'UI probe button and env names');
console.log('x ads source ok');
