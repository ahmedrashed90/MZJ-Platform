import type { VercelRequest,VercelResponse } from '@vercel/node';
import { safeSecretEquals } from '../_auth.js';
import { getSql } from '../_db.js';
import { runAdTrackingSync } from '../_ad-tracking-auto-sync.js';
export function adTrackingCron(provider:'meta'|'tiktok'|'google'|'snapchat'){
  return async function handler(request:VercelRequest,response:VercelResponse){
    response.setHeader('Cache-Control','no-store');
    if(request.method!=='GET')return response.status(405).json({ok:false,error:'Method not allowed'});
    const secret=String(process.env.CRON_SECRET||'').trim(),auth=String(request.headers.authorization||'');
    const token=auth.startsWith('Bearer ')?auth.slice(7).trim():'';
    if(!secret)return response.status(503).json({ok:false,error:'CRON_SECRET is required'});
    if(!token||!safeSecretEquals(token,secret))return response.status(401).json({ok:false,error:'Unauthorized'});
    try{const result=await runAdTrackingSync(getSql(),request,provider);console.info('Ad tracking automatic sync',JSON.stringify(result));return response.status(result?.ok?200:503).json(result);}
    catch{console.error('Ad tracking automatic sync failed',provider);return response.status(500).json({ok:false,provider,error:'تعذر تنفيذ المزامنة الإعلانية'});}
  };
}
