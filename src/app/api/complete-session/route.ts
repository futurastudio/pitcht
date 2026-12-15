// Older clients send a beacon on tab changes. Only the explicit finish
// path should complete a saved practice session.
export async function POST() {
  return new Response(null, { status: 204 });
}
