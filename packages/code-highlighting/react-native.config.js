// React Native discovers the SwiftPM hook only for autolinked iOS dependencies.
// Expo owns the Android project.
module.exports = {
    dependency: { platforms: { ios: {}, android: null } },
};
