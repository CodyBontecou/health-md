const path = require('node:path');
const { existsSync } = require('node:fs');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const sharedPackage = path.resolve(__dirname, '../../../packages/healthmd-typescript');
const sharedSource = path.join(sharedPackage, 'src') + path.sep;

module.exports = mergeConfig(getDefaultConfig(__dirname), {
  watchFolders: [sharedPackage],
  resolver: {
    useWatchman: false,
    nodeModulesPaths: [path.join(__dirname, 'node_modules')],
    resolveRequest(context, moduleName, platform) {
      // Relative Node ESM imports in the shared TypeScript source name the emitted .js file.
      if (context.originModulePath.startsWith(sharedSource) && /^\.{1,2}\/.*\.js$/.test(moduleName)) {
        const directory = path.dirname(context.originModulePath);
        const sourceImport = moduleName.slice(0, -3) + '.ts';
        if (!existsSync(path.resolve(directory, moduleName)) && existsSync(path.resolve(directory, sourceImport))) {
          return context.resolveRequest(context, sourceImport, platform);
        }
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  },
});
