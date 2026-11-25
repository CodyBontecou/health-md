const path = require('node:path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

module.exports = mergeConfig(getDefaultConfig(__dirname), {
  watchFolders: [path.resolve(__dirname, '../../../packages/healthmd-typescript')],
  resolver: {
    useWatchman: false,
    nodeModulesPaths: [path.join(__dirname, 'node_modules')],
  },
});
