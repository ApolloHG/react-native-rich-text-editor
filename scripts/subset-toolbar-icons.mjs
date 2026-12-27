import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const readJson = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const defaults = readJson('../src/defaultToolbarIcons.json');
const root = '../android/src/main/';
const source = root + 'assets/editor-icons/MaterialDesignIcons';
const map = readJson(source + '.json');
const extras = process.argv.slice(2);
const names = new Set([...Object.values(defaults), ...extras]);
const subset = {};
for (const name of [...names].sort()) {
    if (!Object.hasOwn(map, name)) throw new Error('Unknown Material Design icon ' + name);
    subset[name] = map[name];
}

const variant = extras.length ? 'custom-icons' : 'default-icons';
const target = new URL(root + variant + '/editor-icons/', import.meta.url);
mkdirSync(target, { recursive: true });
const font = fileURLToPath(new URL('MaterialDesignIcons.ttf', target));
const glyphs = fileURLToPath(new URL('MaterialDesignIcons.json', target));
const temporary = '.tmp-' + process.pid;
const unicodes = Object.values(subset).map(value => value.toString(16)).join(',');
try {
    execFileSync('hb-subset', [
        fileURLToPath(new URL(source + '.ttf', import.meta.url)),
        '--unicodes=' + unicodes,
        '--output-file=' + font + temporary,
    ]);
    const shaped = JSON.parse(execFileSync('hb-shape', [
        font + temporary, '--unicodes=' + unicodes, '--output-format=json', '--no-glyph-names',
    ], { encoding: 'utf8' }));
    if (shaped.length !== names.size || shaped.some(glyph => !glyph.g)) {
        throw new Error('Missing glyphs in toolbar font');
    }
    writeFileSync(glyphs + temporary, JSON.stringify(subset) + '\n');
    renameSync(font + temporary, font);
    renameSync(glyphs + temporary, glyphs);
    console.log(variant + ' contains ' + names.size + ' toolbar icons');
} finally {
    rmSync(font + temporary, { force: true });
    rmSync(glyphs + temporary, { force: true });
}
