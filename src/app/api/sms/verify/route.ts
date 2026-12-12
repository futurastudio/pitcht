import { verifiedAccount } from '@/services/practiceServer';
import { consentingOwner, isVerified } from '@/services/smsAgent';
import { makeChallenge, usPhone } from '@/services/smsPolicy';
import { checkRateLimit } from '@/middleware/rateLimiter';

const reply = (status: number, data: object) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Authorization' },
});

export async function POST(request: Request) {
  try {
    const account = await verifiedAccount(request);
    if (!account) return reply(401, { error: 'Sign in with a verified account.' });
    if (!checkRateLimit('sms-verify:' + account.user.id, 20, 60_000).allowed) {
      return reply(429, { error: 'Wait a minute before checking again.' });
    }
    if (Number(request.headers.get('content-length')) > 512) return reply(413, { error: 'Invalid request.' });
    const raw = await request.text();
    const input = raw.length <= 512 ? JSON.parse(raw || 'null') : null;
    if (typeof input?.phoneNumber !== 'string' || !usPhone.test(input.phoneNumber) ||
        Object.keys(input).length !== 2) return reply(400, { error: 'Check your phone number.' });
    if (input.expectedUserId !== account.user.id) return reply(403, { error: 'Check the signed-in account.' });

    const p = await consentingOwner(account.db, input.phoneNumber, account.user.id, true);
    if (!p) {
      return reply(409, { error: 'Check your saved number and consent. If you texted STOP, reply START first and save your preferences again.' });
    }
    if (await isVerified(account.db, p)) return reply(200, { verified: true });
    if (p.sms_opt_in) return reply(409, { error: 'Save your preferences again to confirm this number.' });
    return reply(200, makeChallenge(p));
  } catch (error) {
    if (error instanceof SyntaxError) return reply(400, { error: 'Invalid request.' });
    return reply(503, { error: 'Phone verification is temporarily unavailable.' });
  }
}
