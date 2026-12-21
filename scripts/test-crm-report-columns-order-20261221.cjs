const s=require("fs").readFileSync("src/crm/pages/CrmReportsPage.tsx","utf8");
const want="<th>الحالة</th><th>تاريخ التسجيل</th><th>آخر تحديث</th><th>عدد المباع</th>";
if(s.split(want).length!==3){console.error("FAIL report columns order");process.exit(1)}
if(!s.includes('{row.status_label || "—"}</td><td>{formatDate(row.registered_at || row.created_at)}</td><td>{formatDate(row.updated_at)}</td>')){console.error("FAIL screen cells order");process.exit(1)}
console.log("ok report columns order");
