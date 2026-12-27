import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import ts from 'typescript';

const app = fileURLToPath(new URL('../example/', import.meta.url));
const require = createRequire(join(app, 'package.json'));
const { name: packageName } = require('../package.json');
const hermesPlatform = process.platform === 'darwin' ? 'osx-bin' : 'linux64-bin';
const compiler = join(app, 'node_modules/hermes-compiler/hermesc', hermesPlatform, 'hermesc');
const fixtures = [
    { name: 'base', symbols: [] },
    { name: 'root', symbols: ['RichTextViewer'], budgetKiB: 450 },
    { name: 'viewer', symbols: ['RichTextViewer'], budgetKiB: 155 },
    { name: 'extensions', symbols: ['defineExtension'] },
    { name: 'schemas', symbols: ['defaultSchema'], budgetKiB: 90 },
    { name: 'document', symbols: ['createNativeEditorDocumentHandle'], budgetKiB: 200 },
    { name: 'editor', symbols: ['RichTextEditor', 'useRichTextEditor'], budgetKiB: 410 },
];

function sourceFiles(map) {
    return map.sources ?? map.sections.flatMap(section => sourceFiles(section.map));
}

function checkPublicEntries(folder) {
    assert.equal(typeof require(packageName + '/extensions').defineExtension, 'function',
        'Extension definitions must load in Node without a native runtime');
    const consumer = join(folder, 'consumer.ts');
    const lines = [];
    for (const { name, symbols } of fixtures) {
        if (name === 'base' || name === 'root') continue;
        const entry = packageName + '/' + name;
        assert.ok(require.resolve(entry).endsWith('.js'), 'Missing CommonJS entry for ' + entry);
        lines.push("import { " + symbols.join(', ') + " } from '" + entry + "';");
        for (const symbol of symbols) {
            lines.push(symbol + " satisfies typeof import('" + packageName + "')." + symbol + ";");
        }
    }
    writeFileSync(consumer, lines.join('\n'));
    const program = ts.createProgram([consumer], {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ES2020,
        skipLibCheck: true,
        strict: true,
        noEmit: true,
        types: [],
    });
    const errors = ts.getPreEmitDiagnostics(program);
    assert.equal(errors.length, 0, ts.formatDiagnostics(errors, {
        getCanonicalFileName: file => file,
        getCurrentDirectory: () => app,
        getNewLine: () => '\n',
    }));
}

function writeConsumer(folder, { name, symbols }) {
    const entry = join(folder, name + '.js');
    const path = name === 'root' ? packageName : packageName + '/' + name;
    const imports = symbols.length ? 'import { ' + symbols.join(', ') + ' } from "' + path + '";' : '';
    const values = ['createElement', 'View', 'requireNativeModule', ...symbols];
    writeFileSync(entry, [
        'import { createElement } from "react";',
        'import { View } from "react-native";',
        'import { requireNativeModule } from "expo-modules-core";',
        imports,
        'global.editorProbe = [' + values.join(', ') + '];',
    ].join('\n'));
    return entry;
}

process.env.NODE_ENV = 'production';
process.chdir(app);
const metro = require('metro');
const output = require('metro/private/shared/output/bundle');
const config = require('./metro.config.js');
config.resolver.useWatchman = false;
config.maxWorkers = 3;
config.resolver.blockList = [
    ...[config.resolver.blockList].flat().filter(Boolean),
    /\/rust\/.*\/target\//,
    /\/android\/build\//,
    /\/example\/(ios|android)\//,
];

const folder = mkdtempSync(join(app, 'bundle-check-'));
let server;
try {
    checkPublicEntries(folder);
    const entries = fixtures.map(fixture => writeConsumer(folder, fixture));
    server = await metro.runMetro(config, { watch: false, waitForBundler: true });
    const results = [];
    for (const [index, entryFile] of entries.entries()) {
        const { name, budgetKiB } = fixtures[index];
        const { code, map } = await output.build(server, {
            entryFile,
            platform: 'android',
            dev: false,
            minify: true,
            unstable_transformProfile: 'hermes-stable',
            customTransformOptions: { engine: 'hermes' },
        });
        const sources = sourceFiles(JSON.parse(map));
        const modules = sources.filter(path => /\/src\/[^/]+\.tsx?$/.test(path) && !path.includes('/node_modules/'));
        assert.equal(modules.some(path => path.endsWith('/src/index.ts')), name === 'root', name + ' root import');
        if (name !== 'base') assert.ok(modules.length, name + ' failed to resolve editor sources');
        if (name !== 'root') {
            assert.ok(!modules.some(path => path.endsWith('/YjsCollaboration.ts')), name + ' imports collaboration');
        }
        if (name !== 'root' && name !== 'editor') {
            assert.ok(!modules.some(path => /\/(?:RichTextEditor|EditorToolbar\w*)\.tsx$/.test(path)),
                name + ' imports editor UI');
        }
        const js = entryFile + '.bundle';
        const hbc = js + '.hbc';
        writeFileSync(js, code);
        execFileSync(compiler, ['-O', '-emit-binary', '-out', hbc, js], { stdio: ['ignore', 'ignore', 'pipe'] });
        const bytes = { minified: Buffer.byteLength(code), gzip: gzipSync(code).length, hermes: statSync(hbc).size };
        const base = results[0];
        const delta = Object.fromEntries(Object.entries(bytes).map(([key, size]) => [key, size - (base?.[key] ?? 0)]));
        results.push({ name, modules: modules.length, ...delta });
        if (budgetKiB) {
            assert.ok(delta.hermes <= budgetKiB * 1024, name + ' adds ' + delta.hermes + ' Hermes bytes, budget ' + budgetKiB + ' KiB');
        }
    }
    console.table(results);
} finally {
    await server?.end();
    rmSync(folder, { recursive: true, force: true });
}
