import { readFileSync } from 'node:fs';

export const app = JSON.parse(readFileSync(new URL('./app.json', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const modules = ['main.js', 'windowPolicy.js'];
const apple = ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
const microsoft = [
  'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'SIGNING_ENDPOINT',
  'SIGNING_ACCOUNT', 'SIGNING_PROFILE', 'SIGNING_PUBLISHER',
];

export function validateTag(tag, version = app.version) {
  if (!/^[1-9]\d{0,4}(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version) ||
      version.split('.').some(n => Number(n) > 65535) || tag !== 'v' + version) {
    throw new Error('Expected an exact vX.Y.Z tag matching desktop/app.json');
  }
  return version;
}

export function buildPlan(mode, arch, platform, env) {
  const mac = platform === 'darwin';
  const smoke = mode === 'smoke';
  if ((!mac && platform !== 'win32') || !['release', 'smoke'].includes(mode) ||
      (arch !== 'x64' && !(mac && arch === 'arm64')) || (smoke && !mac)) {
    throw new Error('Expected a native Mac arm64/x64 or Windows x64 build. Smoke builds require macOS.');
  }
  const version = validateTag(smoke ? 'v' + app.version : env.GITHUB_REF_NAME);
  if (!smoke) {
    if (env.GITHUB_REF_TYPE !== 'tag') throw new Error('Release requires a tag');
    const missing = (mac ? apple : microsoft).filter(key => !env[key]?.trim());
    if (missing.length) throw new Error('Missing signing settings: ' + missing.join(', '));
    if (mac && (!/^[A-Z0-9]{10}$/.test(env.APPLE_TEAM_ID) ||
        !/^[a-zA-Z0-9+/]+=*$/.test(env.CSC_LINK) || env.CSC_IDENTITY_AUTO_DISCOVERY === 'false')) {
      throw new Error('Expected a base64 signing certificate, Apple team ID and enabled identity discovery');
    }
    if (!mac && !/^https:\/\/[a-z0-9-]+\.codesigning\.azure\.net\/?$/.test(env.SIGNING_ENDPOINT)) {
      throw new Error('Expected a regional Microsoft Artifact Signing endpoint');
    }
  }
  const artifact = mac ? 'Pitcht-' + version + '-' + arch + '.dmg' : 'Pitcht-Setup-' + version + '-x64.exe';
  const output = smoke ? 'dist/desktop-smoke/' + arch : 'release';
  const entitlements = 'desktop/entitlements.mac.plist';
  const config = {
    appId: 'us.pitcht.app',
    productName: app.productName,
    buildVersion: version,
    buildNumber: '0',
    electronVersion: pkg.devDependencies.electron,
    directories: { app: 'dist/desktop-app', output },
    files: [...modules, 'package.json'],
    asar: true,
    // Our wrapper has no npm dependencies. Prevent fallback collection from the parent web project.
    beforeBuild: async () => false,
    forceCodeSigning: !smoke,
    electronFuses: {
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
    },
    ...(mac ? {
      mac: {
        icon: 'public/icon.icns',
        category: 'public.app-category.education',
        darkModeSupport: true,
        ...(smoke ? { identity: '-' } : { type: 'distribution' }),
        hardenedRuntime: !smoke,
        notarize: !smoke,
        entitlements, entitlementsInherit: entitlements,
        extendInfo: {
          NSCameraUsageDescription: 'Pitcht uses your camera for video interview practice.',
          NSMicrophoneUsageDescription: 'Pitcht uses your microphone to record your practice answers.',
        },
      },
      dmg: { title: 'Pitcht', artifactName: artifact, sign: !smoke },
    } : {
      win: {
        icon: 'public/icon.ico',
        azureSignOptions: {
          endpoint: env.SIGNING_ENDPOINT,
          codeSigningAccountName: env.SIGNING_ACCOUNT,
          certificateProfileName: env.SIGNING_PROFILE,
          publisherName: env.SIGNING_PUBLISHER,
          fileDigest: 'SHA256',
          timestampDigest: 'SHA256',
          timestampRfc3161: 'http://timestamp.acs.microsoft.com',
        },
      },
      nsis: { artifactName: artifact, oneClick: true, perMachine: false, deleteAppDataOnUninstall: false },
    }),
  };
  return { config, artifact, target: smoke ? 'dir' : mac ? 'dmg' : 'nsis', publish: 'never' };
}
