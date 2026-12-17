// Match GitHub's fixed request and UTC hour key so both timers can report
// the same failure without sending two notices to the operator.
export async function uptimeNotice(apiKey: string | undefined, send = fetch, now = new Date()) {
  if (!apiKey?.trim()) return 'unconfigured';
  try {
    const response = await send('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        'Authorization': 'Bearer ' + apiKey.trim(),
        'Content-Type': 'application/json',
        'Idempotency-Key': 'pitcht-health/failed-' + now.toISOString().slice(0, 13),
      },
      body: JSON.stringify({
        from: 'Pitcht Alerts <alerts@pitcht.us>',
        to: ['contact@pitcht.us'],
        subject: 'Pitcht needs a health check',
        text: 'The scheduled Pitcht website check failed after retries. Check https://app.pitcht.us/api/health and the Pitcht monitoring logs before declaring an outage.',
      }),
    });
    return response.ok && (await response.json())?.id ? 'accepted' : 'failed';
  } catch {
    return 'failed';
  }
}
