const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');
const sharedSrcRoot = path.normalize(path.resolve(monorepoRoot, 'packages/shared/src'));

const config = getDefaultConfig(projectRoot);

// Ensure Metro watches and resolves workspace packages (e.g. @civicpulse/shared) in pnpm monorepo.
config.watchFolders = [monorepoRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

const nativeWindConfig = withNativeWind(config, { input: './global.css' });
const prevResolveRequest = nativeWindConfig.resolver.resolveRequest;

// Map ESM TypeScript relative `.js` specifiers inside `packages/shared/src` to `.ts` for Metro.
nativeWindConfig.resolver.resolveRequest = (context, moduleName, platform) => {
  const origin = path.normalize(context.originModulePath);
  if (
    moduleName.startsWith('.') &&
    moduleName.endsWith('.js') &&
    origin.startsWith(sharedSrcRoot)
  ) {
    const tsModuleName = `${moduleName.slice(0, -3)}.ts`;
    try {
      return prevResolveRequest
        ? prevResolveRequest(context, tsModuleName, platform)
        : context.resolveRequest(context, tsModuleName, platform);
    } catch {
      // Fall back to default resolution if an actual .js file exists.
    }
  }
  return prevResolveRequest
    ? prevResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};

module.exports = nativeWindConfig;
