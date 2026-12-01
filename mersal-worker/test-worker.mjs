import worker from './src/index.js';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const originalFetch = globalThis.fetch;

async function invoke(path, body, env = {}, headers = {}) {
  const request = new Request(`https://worker.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mzj-gateway-secret': 'secret', ...headers },
    body: JSON.stringify(body),
  });
  return worker.fetch(request, {
    MZJ_GATEWAY_SECRET: 'secret',
    MERSAL_TOKEN: 'token',
    MERSAL_API_ENDPOINT: 'https://w-mersal.com',
    MERSAL_SEND_URL: 'https://w-mersal.com/api/wpbox/sendmessage',
    MERSAL_TEMPLATE_URL: 'https://w-mersal.com/api/wpbox/sendtemplatemessage',
    PLATFORM_INBOUND_URL: 'https://mzj-platform.vercel.app/api/integrations/whatsapp',
    ...env,
  }, { waitUntil() {} });
}

// 1) Template arrived but provider HTTP is non-2xx: a real WAMID must win.
{
  let calledUrl = '';
  globalThis.fetch = async (url, options) => {
    calledUrl = String(url);
    const sent = JSON.parse(options.body);
    assert(sent.template_name === 'status_template', 'template_name was not sent');
    return new Response(JSON.stringify({ status: 'success', message_wamid: 'wamid.template.1' }), { status: 500 });
  };
  const response = await invoke('/send/mersal', { type: 'template', phone: '0541421013', template_name: 'status_template', template_language: 'ar', components: [] });
  const data = await response.json();
  assert(response.status === 200, 'template response should be 200 after provider acceptance');
  assert(data.ok === true && data.status === 'sent', 'template should be marked sent');
  assert(data.provider_message_id === 'wamid.template.1', 'template provider message id missing');
  assert(calledUrl.endsWith('/api/wpbox/sendtemplatemessage'), 'wrong template endpoint');
}

// 1b) Variable template payload must forward body components and Bearer auth.
{
  globalThis.fetch = async (url, options) => {
    assert(String(url).endsWith('/api/wpbox/sendtemplatemessage'), 'wrong variable-template endpoint');
    assert(options.headers.authorization === 'Bearer token', 'template Bearer auth missing');
    const sent = JSON.parse(options.body);
    assert(Array.isArray(sent.components) && sent.components.length === 1, 'template components missing');
    assert(sent.components[0].parameters.length === 6, 'six template parameters were not forwarded');
    assert(sent.components[0].parameters[4].text === 'هل السيارة متاحة؟', 'template parameter order changed');
    return new Response(JSON.stringify({ status: 'success', message_id: 321, message_wamid: 'wamid.template.variables.1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const components = [{ type: 'body', parameters: [
    { type: 'text', text: 'TSK-000253' },
    { type: 'text', text: 'تعريفي - بالويب سايت' },
    { type: 'text', text: 'فيديو' },
    { type: 'text', text: 'محمود فؤاد' },
    { type: 'text', text: 'هل السيارة متاحة؟' },
    { type: 'text', text: '10 دقيقة' },
  ] }];
  const response = await invoke('/send/mersal', { type: 'template', phone: '0508821819', template_name: 'task', template_language: 'ar', components });
  const data = await response.json();
  assert(response.status === 200 && data.ok === true, 'variable template should succeed');
  assert(data.provider_message_id === 'wamid.template.variables.1', 'variable template provider id missing');
}

// 1c) Ambiguous HTTP 200 must not be treated as a successful template send.
{
  globalThis.fetch = async () => new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
  const response = await invoke('/send/mersal', { type: 'template', phone: '0508821819', template_name: 'task', template_language: 'ar', components: [] });
  const data = await response.json();
  assert(response.status === 502 && data.ok === false, 'ambiguous template HTTP 200 must fail');
  assert(String(data.error).includes('did not include success status or message id'), 'ambiguous template error is not diagnostic');
}

// 1d) HTML/session responses must not be treated as successful template sends.
{
  globalThis.fetch = async () => new Response('<html><form><input type="password"></form></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const response = await invoke('/send/mersal', { type: 'template', phone: '0508821819', template_name: 'task', template_language: 'ar', components: [] });
  const data = await response.json();
  assert(response.status === 502 && data.ok === false, 'HTML template response must fail');
  assert(String(data.error).includes('HTML/session'), 'HTML/session error is not diagnostic');
}

// 2) Free text must use the exact text endpoint and exact message field.
{
  globalThis.fetch = async (url, options) => {
    assert(String(url).endsWith('/api/wpbox/sendmessage'), 'wrong text endpoint');
    const sent = JSON.parse(options.body);
    assert(sent.phone === '966541421013', 'phone was not normalized');
    assert(sent.message === 'رسالة نص حر', 'free text message field is wrong');
    assert(!('template_name' in sent), 'free text payload contains template_name');
    return new Response(JSON.stringify({ ok: true, status: 'success', message_wamid: 'wamid.text.1' }), { status: 200 });
  };
  const response = await invoke('/send/mersal', { type: 'text', phone: '0541421013', message: 'رسالة نص حر' });
  const data = await response.json();
  assert(response.status === 200 && data.ok === true, 'free text should succeed');
  assert(data.provider_message_id === 'wamid.text.1', 'free text provider id missing');
}


// 3) Outbound images continue to use the SendImage endpoint as multipart/form-data.
{
  let calls = 0;
  globalThis.fetch = async (url, options = {}) => {
    calls += 1;
    if (calls === 1) {
      assert(String(url) === 'https://files.example.com/test.jpg', 'worker did not download the stored attachment');
      return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200, headers: { 'content-type': 'image/jpeg', 'content-disposition': 'attachment; filename="test.jpg"' } });
    }
    assert(String(url).endsWith('/api/wpbox/sendmessage'), 'wrong attachment endpoint');
    assert(options.body instanceof FormData, 'attachment body must be multipart FormData');
    assert(options.body.get('token') === 'token', 'attachment token missing');
    assert(options.body.get('phone') === '966541421013', 'attachment phone missing');
    assert(options.body.get('message') === 'ملف اختبار', 'attachment caption missing');
    const file = options.body.get('image');
    assert(file && typeof file.arrayBuffer === 'function', 'attachment file field image missing');
    return new Response(JSON.stringify({ ok: true, status: 'success', message_wamid: 'wamid.media.1' }), { status: 200 });
  };
  const response = await invoke('/send/mersal', { type: 'media', phone: '0541421013', media_url: 'https://files.example.com/test.jpg', media_type: 'image', file_name: 'test.jpg', caption: 'ملف اختبار' }, { MERSAL_ATTACHMENT_SEND_URL: 'https://w-mersal.com/api/wpbox/sendmessage' });
  const data = await response.json();
  assert(response.status === 200 && data.ok === true, 'attachment should succeed');
  assert(data.provider_message_id === 'wamid.media.1', 'attachment provider id missing');
}

// 4) Incoming phone reply must be forwarded to PostgreSQL endpoint.
{
  let platformBody = null;
  let platformHeaders = null;
  globalThis.fetch = async (url, options) => {
    assert(String(url) === 'https://mzj-platform.vercel.app/api/integrations/whatsapp', 'wrong platform inbound URL');
    platformBody = JSON.parse(options.body);
    platformHeaders = options.headers;
    return new Response(JSON.stringify({ ok: true, result: { conversationId: 'conv-1', messageId: 'msg-db-1' } }), { status: 202 });
  };
  const payload = {
    entry: [{
      changes: [{
        value: {
          contacts: [{ wa_id: '966541421013', profile: { name: 'عميل اختبار' } }],
          messages: [{ id: 'wamid.in.1', from: '966541421013', timestamp: '1784310000', type: 'text', text: { body: 'رد من التليفون' } }],
        },
      }],
    }],
  };
  const response = await invoke('/webhook/mersal', payload);
  const data = await response.json();
  assert(response.status === 200 && data.ok === true && data.processed === 1, 'inbound webhook should be accepted');
  assert(platformBody.eventId === 'wamid.in.1', 'inbound event id changed');
  assert(platformBody.phone === '966541421013', 'inbound phone missing');
  assert(platformBody.text === 'رد من التليفون', 'inbound text missing');
  assert(platformBody.direction === 'in' && platformBody.provider === 'mersal', 'inbound direction/provider wrong');
  assert(platformBody.providerEntryFlowHandled === true && platformBody.entryFlowProvider === 'mersal', 'Mersal external entry menu hint missing');
  assert(platformBody.flowAction === 'customer_input' && !platformBody.serviceSelectionKey, 'free text must not invent a service selection');
  assert(platformBody.crmAssignmentRequested === true, 'CRM assignment should be requested for free text');
  assert(platformBody.crmNoSelectionFallbackPolicy === 'finance_after_second_inbound', 'finance fallback policy hint missing');
  assert(platformBody.trustedServiceClassification === false, 'fallback must not be trusted explicit classification');
  assert(platformHeaders['x-mzj-gateway-secret'] === 'secret', 'gateway secret missing');
  assert(platformHeaders['x-event-id'] === 'wamid.in.1', 'x-event-id missing');
}

// 5) A rejected PostgreSQL write must not be acknowledged to Mersal.
{
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, error: 'db rejected' }), { status: 500 });
  const response = await invoke('/webhook/mersal', {
    entry: [{ changes: [{ value: { messages: [{ id: 'wamid.in.2', from: '966541421013', type: 'text', text: { body: 'retry me' } }] } }] }],
  });
  const data = await response.json();
  assert(response.status === 502 && data.ok === false, 'rejected inbound event must return 502');
}


// 6) Template synchronization remains available on the exact /templates/mersal route.
{
  globalThis.fetch = async (url, options) => {
    assert(String(url).includes('/api/wpbox/getTemplates?token='), 'wrong templates provider endpoint');
    assert(options.method === 'GET', 'templates provider request must be GET');
    return new Response(JSON.stringify({ data: [{ id: 'tpl-1', name: 'status_template', status: 'APPROVED' }] }), { status: 200 });
  };
  const response = await invoke('/templates/mersal', { action: 'sync_templates' });
  const data = await response.json();
  assert(response.status === 200 && data.ok === true, 'template synchronization should succeed');
  assert(Array.isArray(data.templates) && data.templates.length === 1, 'template synchronization payload missing');
}


// 7) Every explicit service button, including finance, must request trusted reclassification.
{
  const expected = [
    ["مبيعات الكاش", "cash"],
    ["مبيعات التمويل", "finance"],
    ["خدمة العملاء", "service"],
  ];
  for (const [title, key] of expected) {
    let platformBody = null;
    globalThis.fetch = async (_url, options) => {
      platformBody = JSON.parse(options.body);
      return new Response(JSON.stringify({ ok: true, result: { conversationId: `conv-${key}`, messageId: `msg-${key}` } }), { status: 202 });
    };
    const response = await invoke('/webhook/mersal', {
      entry: [{
        changes: [{
          value: {
            contacts: [{ wa_id: '201004400083', profile: { name: 'اختبار تغيير القسم' } }],
            messages: [{
              id: `wamid.selection.${key}`,
              from: '201004400083',
              type: 'interactive',
              interactive: { type: 'button_reply', button_reply: { id: `btn-${key}`, title } },
            }],
          },
        }],
      }],
    });
    const data = await response.json();
    assert(response.status === 200 && data.processed === 1, `${key} selection was not accepted`);
    assert(platformBody.serviceSelectionKey === key, `${key} service key was not forwarded`);
    assert(platformBody.trustedServiceClassification === true, `${key} selection was not trusted`);
    assert(platformBody.forceServiceReclassification === true, `${key} selection did not force reclassification`);
    assert(platformBody.flowAction === 'service_selection', `${key} flow action is wrong`);
    assert(!platformBody.crmNoSelectionFallbackPolicy, `${key} explicit choice must disable no-selection fallback`);
  }
}

globalThis.fetch = originalFetch;
console.log('Mersal worker tests passed');
