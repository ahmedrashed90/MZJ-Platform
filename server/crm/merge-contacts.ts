import type { VercelRequest,VercelResponse } from '@vercel/node';
import { requireCrmUser } from '../_crm-utils.js';
import { hasPermission } from '../../shared/access-control.js';
import { mergeCrmContacts,previewCrmContactMerge } from '../_crm-contact-merges.js';
export default async function handler(request:VercelRequest,response:VercelResponse){
  response.setHeader('Cache-Control','no-store');
  if(request.method!=='GET'&&request.method!=='POST')return response.status(405).json({ok:false,error:'Method not allowed'});
  const user=await requireCrmUser(request,response);if(!user)return;
  if(!hasPermission(user,'crm.contacts.purge'))return response.status(403).json({ok:false,error:'دمج بيانات العملاء متاح للمسؤول المخوّل فقط'});
  try{
    if(request.method==='GET')return response.status(200).json({ok:true,...await previewCrmContactMerge(request.query.oldPhone,request.query.newPhone)});
    const body=typeof request.body==='string'?JSON.parse(request.body):request.body||{};
    if(body.confirm!==true)return response.status(400).json({ok:false,error:'يجب تأكيد الدمج بعد مراجعة السجلين'});
    const result=await mergeCrmContacts(body.oldPhone,body.newPhone,body.primaryPhone,user.id,body.note);
    return response.status(200).json(result);
  }catch(error){return response.status(400).json({ok:false,error:error instanceof Error?error.message:'تعذر تنفيذ الدمج'});}
}
