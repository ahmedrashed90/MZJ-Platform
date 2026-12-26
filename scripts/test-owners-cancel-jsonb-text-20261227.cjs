const s=require("fs").readFileSync("server/_owners.ts","utf8");
for(const k of ["nextErpSalesOrder","reason","source"]){
  if(!s.includes("${"+k+"}::text"))throw new Error("FAIL owners cancel jsonb param needs ::text: "+k);
}
if(/'cancelledSalesOrder',\$\{nextErpSalesOrder\},/.test(s))throw new Error("FAIL untyped jsonb_build_object param still present");
console.log("ok owners cancellation jsonb params typed");
