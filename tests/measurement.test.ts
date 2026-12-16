import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { billingReceipt } from '../src/utils/billingReceipt';
import { eventProperties, startTipTimer, takeTipTime } from '../src/utils/measurement';

test('only approved coarse fields leave the browser', () => {
  const props = { take: 2, has_context: true, mode: 'single', context:'posting', user_agent:'device',
    path:'/interview?resume=abc', '$set': {email:'x'}, transcript:'answer', question_text:'question',
    '$current_url':'https://app.pitcht.us/', permission_error_message:'private', '$device_id':'1234',
    plan:'user@sample.test', '$session_id': '123' };
  assert.deepEqual(eventProperties(props), { take: 2, has_context:true, mode:'single' });
  assert.deepEqual(eventProperties(props,true), { take:2, has_context:true, mode:'single', '$device_id':'1234' });
});

test('time to first tip is consumed once, never counted across a stale session', () => {
  startTipTimer(1000);
  assert.equal(takeTipTime(41200),40);
  assert.equal(takeTipTime(51200),undefined);
  startTipTimer(0);
  assert.equal(takeTipTime(3600000),undefined);
});

test('billing receipts distinguish writes, replay, ignored delivery and retry without identity', () => {
  const values = { changed:true, status:'active', userId:'private' };
  const report = billingReceipt('invoice.paid',values);
  assert.deepEqual(Object.keys(report).sort(),['at','event','outcome','status']);
  assert.equal(report.outcome,'updated');
  assert.equal(billingReceipt('invoice.paid',{ ...values, changed:false }).outcome,'unchanged');
  assert.equal(billingReceipt('invoice.paid',undefined).outcome,'ignored');
  assert.equal(billingReceipt('invoice.paid',undefined,true).outcome,'retry');
});
