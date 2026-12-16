type Reconciliation = { changed: boolean; status: string };

// Record only the disposition after signature verification. A valid Stripe
// delivery can be a replay, an unrelated invoice or a new state transition.
export function billingReceipt(type: string, result: Reconciliation | undefined, failed = false) {
  return {
    at: new Date().toISOString(),
    event: type,
    outcome: failed ? 'retry' : !result ? 'ignored' : result.changed ? 'updated' : 'unchanged',
    ...(result ? { status: result.status } : {}),
  };
}
