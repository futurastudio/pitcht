// Only named dimensions are needed for the practice funnel. Never forward
// current paths, URLs, raw errors, draft text, questions, email or answer data.
const measures = new Set([
  'method', 'session_type', 'has_context', 'mode', 'media', 'take', 'takes',
  'prior_takes', 'questions_answered', 'reason', 'plan', 'authenticated', 'billing',
  'browser', 'camera_permission_state', 'microphone_permission_state',
  'permission_prompt_trigger', 'permission_error_name', 'seconds', 'step', 'source',
  'seconds_to_tip', 'returning', 'has_evidence', 'has_follow_up',
]);

export function eventProperties(input: Record<string,unknown>, sdk = false) {
  const safe: Record<string,string|boolean|number> = {};
  for (const [key,value] of Object.entries(input)) {
    const identifier = sdk && ['distinct_id','$device_id','$user_id','$anon_distinct_id','$insert_id','$lib','$lib_version','token'].includes(key);
    if (!identifier && !measures.has(key)) continue;
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && /^[a-z0-9_. $-]{1,100}$/i.test(value))) safe[key] = value;
  }
  return safe;
}

// Only time the current attempt. An old saved answer restored from History
// must not look like a student waited for hours for their first coaching tip.
let auditing = false;
export function setAuditMode(value: boolean) { auditing = value; }
export function isAuditMode() { return auditing; }

let began: number | undefined;
export function cancelTipTimer() { began = undefined; }
export function startTipTimer(now = Date.now()) { began = now; }
export function takeTipTime(now = Date.now()) {
  const elapsed = began === undefined ? -1 : now - began;
  began = undefined;
  return elapsed >= 0 && elapsed <= 30 * 60_000 ? Math.round(elapsed / 1000) : undefined;
}
