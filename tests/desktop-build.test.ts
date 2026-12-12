import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { app, buildPlan, validateTag } from '../desktop/plan.mjs';

const tag = { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v' + app.version };
const apple = {
  ...tag, CSC_LINK: 'Zml4dHVyZQ==', CSC_KEY_PASSWORD: 'fixture',
  APPLE_ID: 'example@example.invalid', APPLE_APP_SPECIFIC_PASSWORD: 'fixture',
  APPLE_TEAM_ID: 'TESTTEAM12',
};
const azure = {
  ...tag, AZURE_TENANT_ID: 'tenant', AZURE_CLIENT_ID: 'client', AZURE_CLIENT_SECRET: 'fixture',
  SIGNING_ENDPOINT: 'https://eus.codesigning.azure.net/', SIGNING_ACCOUNT: 'example',
  SIGNING_PROFILE: 'fixture', SIGNING_PUBLISHER: 'Test Publisher',
};

test('desktop versions are exact, stable and portable to both platforms', () => {
  assert.equal(validateTag(tag.GITHUB_REF_NAME), app.version);
  for (const name of ['main', 'v0.1.0', 'v1.0.2', app.version, 'v' + app.version + '-alpha']) {
    assert.throws(() => validateTag(name));
  }
  for (const version of ['1.0.65536', '0.0.1', '1.00.3', '2.0', '1.2.3.4', '1.2.3/dir']) {
    assert.throws(() => validateTag('v' + version, version));
  }
});

test('release refuses every missing signing setting, branches, and alternate endpoints', () => {
  for (const [platform, env] of [['darwin', apple], ['win32', azure]] as const) {
    for (const key of Object.keys(env)) {
      assert.throws(() => buildPlan('release', 'x64', platform, { ...env, [key]: ' ' }));
    }
    assert.throws(() => buildPlan('release', 'x64', platform, { ...env, GITHUB_REF_TYPE: 'branch' }));
  }
  assert.throws(() => buildPlan('release', 'arm64', 'darwin', { ...apple, CSC_IDENTITY_AUTO_DISCOVERY: 'false' }));
  assert.throws(() => buildPlan('release', 'arm64', 'darwin', { ...apple, CSC_LINK: 'https://example.invalid/key' }));
  assert.throws(() => buildPlan('release', 'x64', 'win32', { ...azure, SIGNING_ENDPOINT: 'https://example.invalid/' }));
  assert.throws(() => buildPlan('release', 'arm64', 'win32', azure));
});

test('the real release entry point stops before packaging when signing is unavailable', () => {
  const result = spawnSync(process.execPath, ['desktop/build.mjs', 'release', 'x64'], { env: { ...tag, NODE_ENV: 'test' }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing signing settings|Expected a native Mac/);
  assert.doesNotMatch(result.stdout, /packaging|downloading/);
});

test('the smoke path only produces unpacked Mac bundles outside the release directory', () => {
  for (const arch of ['arm64', 'x64']) {
    const local = buildPlan('smoke', arch, 'darwin', {});
    assert.equal(local.target, 'dir');
    assert.equal(local.publish, 'never');
    assert.equal(local.config.directories.output, 'dist/desktop-smoke/' + arch);
    assert.ok('mac' in local.config);
    assert.equal(local.config.mac?.notarize, false);
  }
  assert.throws(() => buildPlan('smoke', 'x64', 'win32', azure));
  assert.throws(() => buildPlan('release', '../x64', 'darwin', apple));
});

test('all installers require signing, match the version, and exclude web dependencies', async () => {
  const intel = buildPlan('release', 'x64', 'darwin', apple);
  const arm = buildPlan('release', 'arm64', 'darwin', apple);
  const win = buildPlan('release', 'x64', 'win32', azure);
  for (const { config, publish } of [intel, arm, win]) {
    assert.equal(config.buildVersion, app.version);
    assert.equal(config.buildNumber, '0');
    assert.equal(config.forceCodeSigning, true);
    assert.equal(config.electronFuses.enableEmbeddedAsarIntegrityValidation, true);
    assert.equal(config.electronFuses.onlyLoadAppFromAsar, true);
    assert.equal(config.electronFuses.runAsNode, false);
    assert.equal(config.asar, true);
    assert.equal(await config.beforeBuild(), false);
    assert.deepEqual(config.files, ['main.js', 'windowPolicy.js', 'package.json']);
    assert.equal(publish, 'never');
    assert.doesNotMatch(JSON.stringify(config), /Zml4dHVyZQ==|example@example.invalid/);
  }
  for (const [build, arch] of [[intel, 'x64'], [arm, 'arm64']] as const) {
    assert.equal(build.target, 'dmg');
    assert.equal(build.artifact, 'Pitcht-' + app.version + '-' + arch + '.dmg');
    assert.ok('mac' in build.config);
    assert.equal(build.config.mac?.hardenedRuntime, true);
    assert.equal(build.config.mac?.notarize, true);
    assert.equal(build.config.dmg?.sign, true);
  }
  assert.equal(win.target, 'nsis');
  assert.equal(win.artifact, 'Pitcht-Setup-' + app.version + '-x64.exe');
  assert.ok('win' in win.config);
  assert.equal(win.config.win?.azureSignOptions.publisherName, azure.SIGNING_PUBLISHER);
  assert.equal(win.config.win?.azureSignOptions.timestampDigest, 'SHA256');
});
