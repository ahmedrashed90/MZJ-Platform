const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const read=(p)=>fs.readFileSync(p,"utf8").replace(/\r\n/g,"\n");
const api=read("server/access-control.ts");
const schema=read("server/_access-control-schema.ts");
const panel=read("src/access-control/UsersPermissionsPanel.tsx");

// Run the real normalizer from the API source.
const source=api.match(/function normalizePbxExtension[\s\S]*?\n}\n/)?.[0];
assert.ok(source,"normalizer missing");
const clean=(v)=>String(v??"").trim();
const normalize=new Function("clean",ts.transpile(source)+"return normalizePbxExtension;")(clean);
assert.equal(normalize(" 4007 "),"4007");
assert.equal(normalize("٤٠٠٧"),"4007");
assert.equal(normalize("۱۰۰۸"),"1008");
assert.equal(normalize(""),null);
for(const bad of ["4","abc","40 07","1234567","+4007"]) assert.throws(()=>normalize(bad),(e)=>e.status===400);

assert.ok(schema.includes("await ensurePbxExtensionSchema();"));
assert.ok(schema.includes("create unique index if not exists core_users_pbx_extension_unique"));
assert.ok(api.includes("input.pbxExtension === undefined"),"a missing field must keep the stored value");
assert.ok(api.includes("pbx_extension=null"),"deleted accounts must free their extension");
assert.equal(api.split("pbx_extension=${pbxExtension},").length-1,2,"both update paths save it");
assert.ok(panel.includes("pbxExtension: form.pbxExtension"));
console.log("ok user PBX extension field");
