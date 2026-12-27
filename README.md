# React Native Rich Text Editor [![NPM version](https://img.shields.io/npm/v/@apollohg/react-native-rich-text-editor.svg?style=flat)](https://www.npmjs.com/package/@apollohg/react-native-rich-text-editor)

A native rich text editor for React Native on iOS and Android, with a built-in formatting toolbar, HTML and ProseMirror JSON support, Markdown import and export, and Yjs collaboration.

<a href="./assets/github-demo-banner.mp4"><img src="./assets/github-demo-banner.gif" alt="Native iOS editor demo with rich text, nested lists, a code block, and image resizing" width="100%" /></a>

## Installation

Requires Expo 52+, React Native 0.76+, and React 18+. Android and the read-only viewer require the New Architecture.

Use an Expo development build or a [bare React Native app with Expo Modules](https://github.com/apollohg/react-native-rich-text-editor/wiki/Installation). Expo Go cannot load the native editor.

```sh
npm install @apollohg/react-native-rich-text-editor
```

Add the plugin to your Expo app's existing `plugins` list.

```json
{
    "expo": {
        "plugins": ["@apollohg/react-native-rich-text-editor"]
    }
}
```

Regenerate and build the native app.

```sh
npx expo prebuild
npx expo run:ios  # or npx expo run:android
```

## Basic usage

```tsx
import { RichTextEditor, useRichTextEditor } from '@apollohg/react-native-rich-text-editor';

export function EditorScreen() {
    const editor = useRichTextEditor({
        initialContent: '<p>Hello world</p>',
    });

    return (
        <RichTextEditor
            editor={editor}
            placeholder="Start typing..."
        />
    );
}
```

Call `useRichTextEditor()` to start empty. To read edits, pass `onContentChange` for HTML or `onContentChangeJSON` for ProseMirror JSON.

## Automatic links

Set `policy.autoLink` when creating the editor or document handle. It defaults to `false`.

```tsx
const editor = useRichTextEditor({ policy: { autoLink: true } });
```

The editor links explicit `https://` and `http://` URLs when you finish typing with whitespace or Enter. Pasted URLs and complete URLs committed in one edit link immediately. The displayed text stays unchanged, and one undo reverses the edit and its formatting.

Detection accepts dotted ASCII hostnames and IPv4 addresses. It skips existing links, code, bare domains, email addresses, URLs with embedded credentials, and tokens over 4,096 bytes. A custom schema needs a link mark with an `href` attribute. Detection never opens or fetches a URL. Your app still controls which destinations users can open.

## Learn more

- [Getting started](https://github.com/apollohg/react-native-rich-text-editor/wiki/Getting-Started) · [Saving content](https://github.com/apollohg/react-native-rich-text-editor/wiki/Content-and-State) · [Read-only viewer](https://github.com/apollohg/react-native-rich-text-editor/wiki/Viewer)
- [Styling](https://github.com/apollohg/react-native-rich-text-editor/wiki/Styling) · [Toolbar setup](https://github.com/apollohg/react-native-rich-text-editor/wiki/Toolbar-Setup) · [Advanced usage](https://github.com/apollohg/react-native-rich-text-editor/wiki/Advanced-Usage)
- [Full documentation](https://github.com/apollohg/react-native-rich-text-editor/wiki) · [Example app](./example) · [Development](https://github.com/apollohg/react-native-rich-text-editor/wiki/Development-Workflow) · [Changelog](./CHANGELOG.md)

## License

[Apache-2.0](./LICENSE). See [third-party notices](./THIRD_PARTY_NOTICES.md) and [Rust standard-library notices](./RUST-STANDARD-LIBRARY-NOTICES.html) for bundled dependencies.
