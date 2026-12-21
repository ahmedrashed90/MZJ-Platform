const fs=require("fs");
const s=fs.readFileSync("src/crm/components/LeadDrawer.tsx","utf8");
const css=fs.readFileSync("src/styles.css","utf8");
const fail=(m)=>{console.error("FAIL "+m);process.exit(1)};
if(!s.includes("storedOnServer"))fail("send recovery missing");
if(!/catch \(error\) \{\s*const reason/.test(s))fail("catch block not updated");
if(s.includes("setMessages((current) => current.filter((message) => message.id !== tempId));\n      setMessageText((current) => current.trim() ? current : draftText);"))fail("old blind rollback still present");
if(!css.includes("professional layout (desktop)")||!css.includes("grid-template-columns: minmax(0,1fr) 470px"))fail("design css missing");
console.log("ok crm drawer send recovery + design");
