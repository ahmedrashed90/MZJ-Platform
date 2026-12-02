import type { VercelRequest, VercelResponse } from '@vercel/node';
import { safeSecretEquals } from '../_auth.js';
import { runMarketingSmsReminders } from '../_marketing-sms-reminders.js';
export default async function handler(request: VercelRequest,response: VercelResponse) {
  response.setHeader('Cache-Control','no-store');
  if(request.method!=='GET')return response.status(405).json({ok:false,error:'Method not allowed'});
  const secret=String(process.env.CRON_SECRET||'').trim();
  const auth=String(request.headers.authorization||'');
  if(!secret)return response.status(503).json({ok:false,error:'CRON_SECRET is required'});
  if(!auth.startsWith('Bearer ')||!safeSecretEquals(auth.slice(7).trim(),secret))return response.status(401).json({ok:false,error:'Unauthorized'});
  try { const result=await runMarketingSmsReminders();return response.status(200).json({ok:true,...result}); }
  catch(error){console.error('Marketing SMS tick failed',error);return response.status(500).json({ok:false,error:'تعذر فحص تنبيهات التسويق'});}
}
