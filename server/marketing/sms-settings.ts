import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../_auth.js';
import { canAccessSystem, hasPermission } from '../../shared/system-access.js';
import { getSql } from '../_db.js';
import { MarketingSmsTestInputError, MarketingSmsTestRateLimitError, readMarketingSmsHealth, readMarketingSmsSettings, runMarketingSmsReminders, saveMarketingSmsSettings, sendMarketingSmsTest } from '../_marketing-sms-reminders.js';

export default async function marketingSmsSettingsHandler(request: VercelRequest, response: VercelResponse) {
  response.setHeader('Cache-Control', 'no-store');
  if (!['GET','PUT','POST'].includes(request.method || '')) return response.status(405).json({ok:false,error:'Method not allowed'});
  const user = await requireUser(request,response);
  if (!user) return;
  if (!canAccessSystem(user,'marketing') || !hasPermission(user,'settings.marketing.view') && !hasPermission(user,'settings.marketing.manage'))
    return response.status(403).json({ok:false,error:'لا توجد صلاحية لعرض إعدادات التسويق'});
  try {
    if (request.method === 'GET') {
      const templates = await getSql()<any[]>`select id::text,name,display_name,content,status from crm.message_templates where provider='mersal' and is_active=true order by display_name`.catch(() => []);
      return response.status(200).json({ok:true,rows:await readMarketingSmsSettings(),health:await readMarketingSmsHealth(),templates});
    }
    if (!hasPermission(user,'settings.marketing.manage')) return response.status(403).json({ok:false,error:'لا توجد صلاحية للحفظ'});
    const body = typeof request.body==='string' ? JSON.parse(request.body) : request.body || {};
    if (request.method === 'POST') {
      if (body.action === 'run_due') return response.status(200).json({ok:true,run:await runMarketingSmsReminders('manual'),health:await readMarketingSmsHealth()});
      if (body.action !== 'test') return response.status(400).json({ok:false,error:'طلب الاختبار غير صحيح'});
      return response.status(200).json({ok:true,...await sendMarketingSmsTest(body.phone,user.id)});
    }
    return response.status(200).json({ok:true,rows:await saveMarketingSmsSettings(body.rows,user.id)});
  } catch (error) { return response.status(error instanceof MarketingSmsTestRateLimitError ? 429 : error instanceof MarketingSmsTestInputError ? 400 : request.method === 'POST' ? 502 : 400).json({ok:false,error:error instanceof Error?error.message:'تعذر تنفيذ SMS+'}); }
}
