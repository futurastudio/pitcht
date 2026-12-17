// Isolated fixture only. Never use provider credentials or a live redirect.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const port = Number(process.argv[2] ?? 3287);
assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535);
const origin = 'http://127.0.0.1:' + port;
const browser = await chromium.launch({ channel:'chrome', args:['--use-fake-device-for-media-stream'] });
try {
  const context = await browser.newContext({ serviceWorkers:'block', viewport:{width:390,height:844} });
  const page = await context.newPage();
  const person = { id:crypto.randomUUID(), email:'practice@example.invalid', created_at:'2025-01-01T00:00:00Z',
    app_metadata:{provider:'google'}, user_metadata:{}, aud:'authenticated' };
  let updates = 0;
  const errors = [];
  page.on('pageerror', err => errors.push(err.name));
  page.setDefaultTimeout(10000);
  await context.route('**/*', async route => {
    const req=route.request(), url=new URL(req.url());
    if (url.origin===origin && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/_vercel/')) return route.continue();
    if (url.hostname!=='fixture.supabase.co') return route.abort();
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,PUT,POST,OPTIONS,HEAD'};
    if(req.method()==='OPTIONS') return route.fulfill({headers,body:''});
    if(url.pathname==='/auth/v1/user'){
      if(req.method()==='PUT') updates++;
      return route.fulfill({headers,json:person});
    }
    return route.fulfill({headers:{...headers,'content-range':'*/0'},json:[]});
  });
  await page.goto(origin);
  await page.evaluate(()=>{
    sessionStorage.setItem('pitcht_setup_return',JSON.stringify({at:Date.now(),draft:{type:'internship-interview',single:true,context:'Fictional campus role',experience:'Club volunteer',focus:'Explain my own contribution'}}));
  });
  const fixture = '#access_token=local-fixture&refresh_token=local-only&expires_in=3600&token_type=bearer';
  await page.goto(origin+'/auth/callback'+fixture);
  await page.locator('textarea').first().waitFor();
  assert.equal(await page.locator('textarea').first().inputValue(),'Fictional campus role');
  assert.equal(await page.locator('#experience').inputValue(),'Club volunteer');
  assert.equal(await page.locator('#focus').inputValue(),'Explain my own contribution');
  assert.equal(page.url(),origin+'/');
  console.log('Google callback restored the same-tab setup');
  await page.goto(origin+'/auth/reset-password');
  await page.getByText(/expired or invalid/).waitFor();
  assert.equal(await page.locator('input[type=password]').count(),0);
  await page.goto(origin+'/auth/reset-password#error_code=otp_expired&error=access_denied');
  await page.getByText(/expired or invalid/).waitFor();
  assert.equal(updates,0);
  console.log('Expired and bare links stayed closed with a signed-in account');
  person.app_metadata.provider='email';
  await page.goto(origin+'/');
  await page.goto(origin+'/auth/reset-password'+fixture+'&type=recovery');
  await page.getByPlaceholder('New password',{exact:true}).fill('FixtureOnly-42!');
  await page.getByPlaceholder('Confirm new password').fill('FixtureOnly-42!');
  await page.getByRole('button',{name:'Update password'}).click();
  await page.getByText(/Password updated/).waitFor();
  assert.equal(updates,1);
  await page.waitForURL(origin+'/');
  await context.clearCookies();
  await page.evaluate(()=>localStorage.clear());
  await page.goto(origin+'/auth/callback?error=access_denied');
  await page.getByRole('link',{name:'Return to sign in'}).click();
  await page.getByPlaceholder(/^Email$/i).first().waitFor();
  assert.equal(errors.length,0);
  console.log('Password update and canceled Google sign-in returned to usable screens');
} finally { await browser.close(); }
