import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { app, buildPlan, modules, validateTag } from './plan.mjs';

const [mode, arch] = process.argv.slice(2);
if (mode === 'version') {
  console.log(validateTag(arch));
  process.exit(0);
}
const mac = process.platform === 'darwin';
const { config, artifact, target, publish } = buildPlan(mode, arch, process.platform, process.env);
if (mode === 'smoke') {
  for (const key of Object.keys(process.env)) {
    if (/^(CSC_|APPLE_|WIN_CSC_)/.test(key)) delete process.env[key];
  }
}
const { default: builder } = await import('electron-builder');
const { listPackage, extractFile } = await import('@electron/asar');
const platform = mac ? builder.Platform.MAC : builder.Platform.WINDOWS;
const { app: staging, output } = config.directories;

// Stage a standalone, dependency-free wrapper. Neither the web project's
// package manifest nor any of its environment files are release inputs.
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.electron.json'], { stdio: 'inherit' });
mkdirSync(staging, { recursive: true });
for (const file of modules) copyFileSync(join('dist/electron', file), join(staging, file));
writeFileSync(join(staging, 'package.json'), JSON.stringify(app));
await builder.build({
  config, publish, targets: platform.createTarget([target], builder.Arch[arch]),
});

const resources = mac
  ? join(output, arch === 'arm64' ? 'mac-arm64' : 'mac', 'Pitcht.app', 'Contents', 'Resources')
  : join(output, 'win-unpacked', 'resources');
const archive = join(resources, 'app.asar');
const files = listPackage(archive, {}).map(file => file.replace(/^[/\\]/, '')).sort();
assert.deepEqual(files, [...modules, 'package.json'].sort());
for (const file of modules) assert.deepEqual(extractFile(archive, file), readFileSync(join(staging, file)));
const manifest = JSON.parse(extractFile(archive, 'package.json').toString());
assert.equal(manifest.version, app.version);
assert.equal(manifest.main, app.main);
console.log('Verified app.asar', files.join(', '));

if (mac) {
  execFileSync('bash', ['desktop/verify-mac.sh', mode, arch, app.version, output, artifact], { stdio: 'inherit' });
} else {
  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', 'desktop/verify-windows.ps1',
    '-Version', app.version, '-Publisher', process.env.SIGNING_PUBLISHER], { stdio: 'inherit' });
}
