import { verifiedAccount } from '@/services/practiceServer';

// Keep /api/delete-account unavailable. Legacy clients treat *any* 2xx from
// that endpoint as proof of permanent deletion and immediately sign out.
const queue = 'account_deletion_requests';
const reply = (status: number, body: object) => Response.json(body, {
  status,
  headers: { 'Cache-Control': 'private, no-store', Vary: 'Authorization' },
});
const unavailable = () => reply(503, { error: 'Could not confirm the request status. Please retry or contact support.' });

async function handleRequest(request: Request, submit: boolean) {
  try {
    const account = await verifiedAccount(request);
    if (!account) return reply(401, { error: 'Please sign in with a verified account.' });
    const { db, user } = account;

    if (submit) {
      const input = await request.json().catch(() => null);
      if (input?.confirmation !== 'REQUEST_DELETION' || Object.keys(input).length !== 2) {
        return reply(400, { error: 'Explicit confirmation is required.' });
      }
      // This second check protects an open form if the browser switched accounts.
      // The only identifier sent to Postgres comes from the verified bearer token.
      if (input.expectedUserId !== user.id) return reply(403, { error: 'Please check the signed-in account.' });
      const result = await db.from(queue).upsert(
        { user_id: user.id },
        { onConflict: 'user_id', ignoreDuplicates: true }
      );
      if (result.error) return unavailable();
    }

    // Never acknowledge a submission without reading its durable receipt.
    const { data, error } = await db.from(queue)
      .select('user_id, request_id, requested_at, status').eq('user_id', user.id).limit(2);
    if (error || !Array.isArray(data) || data.length > 1) return unavailable();
    if (!data.length) return submit ? unavailable() : reply(200, { status: 'none' });

    const receipt = data[0];
    if (receipt.user_id !== user.id || typeof receipt.request_id !== 'string' || !receipt.request_id ||
        typeof receipt.requested_at !== 'string' || !Number.isFinite(Date.parse(receipt.requested_at)) ||
        !['pending', 'reviewing'].includes(receipt.status)) return unavailable();
    return reply(submit ? 202 : 200, {
      status: receipt.status, requestId: receipt.request_id, requestedAt: receipt.requested_at,
    });
  } catch {
    return unavailable();
  }
}

export async function GET(request: Request) {
  return handleRequest(request, false);
}

export async function POST(request: Request) {
  return handleRequest(request, true);
}
