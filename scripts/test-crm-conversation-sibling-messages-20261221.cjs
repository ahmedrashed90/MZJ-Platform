const s=require("fs").readFileSync("server/crm/conversations.ts","utf8");
if(!s.includes("m.metadata->>'deliveryRoute'=${clean(conversation.channel_code)}")||!s.includes("sc.id<>${conversationId}::uuid"))throw new Error("FAIL sibling conversation messages not merged");
console.log("ok sibling conversation sent messages merged");
