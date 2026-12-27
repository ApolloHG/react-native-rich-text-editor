const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

// This one-shot release build runs in a temporary, untracked directory.
module.exports = mergeConfig(getDefaultConfig(__dirname), { resolver: { useWatchman: false } });
