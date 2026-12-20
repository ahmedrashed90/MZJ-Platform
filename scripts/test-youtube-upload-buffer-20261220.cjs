const fs=require('fs');const assert=require('assert');
const s=fs.readFileSync('server/_youtube-publisher.ts','utf8');
assert(!/duplex/.test(s),'upload must not stream a Response body (retry gives "disturbed or locked")');
assert(!/body:\s*response\.body/.test(s),'source must not reuse response.body');
assert(/Buffer\.from\(await response\.arrayBuffer\(\)\)/.test(s),'source is read fully into a buffer');
console.log('youtube upload buffer ok');
