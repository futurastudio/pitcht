import twilio from 'twilio';
import { handleInbound, smsDatabase } from '@/services/smsAgent';
import { smsWebhook, twilioSid, usPhone } from '@/services/smsPolicy';

function authenticated(request: Request, params: Record<string, string>) {
  const receiver = smsWebhook();
  const signature = request.headers.get('x-twilio-signature');
  // Match the configured public URL, never a client-supplied Host header.
  if (!receiver || !signature || receiver.account !== params.AccountSid || receiver.to !== params.To ||
      new URL(request.url).search) return false;
  return twilio.validateRequest(receiver.token, signature, receiver.url, params);
}

export async function POST(request: Request) {
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return new Response(null, { status: 415 });
  if (Number(request.headers.get('content-length')) > 32768) return new Response(null, { status: 413 });
  const raw = await request.text();
  if (raw.length > 32768) return new Response(null, { status: 413 });
  const form = new URLSearchParams(raw);
  const params = Object.fromEntries(form);
  if (Object.keys(params).length !== form.size || !authenticated(request, params)) {
    return new Response(null, { status: 403 });
  }
  if (!usPhone.test(params.From) || !twilioSid.test(params.MessageSid)) return new Response(null, { status: 400 });

  try {
    await handleInbound(smsDatabase(), params);
    // All app replies go through the same reserved, logged provider path.
    // Empty TwiML prevents duplicate replies, including carrier confirmations.
    return new Response('<Response/>', { headers: { 'Content-Type': 'text/xml' } });
  } catch {
    return new Response(null, { status: 503 });
  }
}
