const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

function prepareHighlighting() {
    const editor = existsSync(path.join(__dirname, 'rust', 'Cargo.toml'))
        ? path.resolve(__dirname, '../..')
        : path.dirname(require.resolve('@apollohg/react-native-rich-text-editor/package.json'));
    const script = path.join(editor, 'rust', 'expand-ios-xcframework.sh');
    const framework = 'NativeEditorHighlighting';
    execFileSync('bash', [script, __dirname, framework, 'native_editor_highlighting'], { stdio: 'inherit' });
    return { watchPaths: [script, path.join(__dirname, 'rust', 'ios', `${framework}.xcframework.tar.xz`)] };
}

module.exports = prepareHighlighting;
if (require.main === module) prepareHighlighting();
