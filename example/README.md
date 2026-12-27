# Example App

A local Expo app showing `@apollohg/react-native-rich-text-editor` as a full-screen document editor with a keyboard toolbar.

See [Run the example app](https://ahg.dev/docs/react-native-rich-text-editor/project/example/) for the complete build steps, including the local syntax highlighting package. The development dependencies are in [package.json](./package.json).

## What it shows

The editor fills the space below the title bar. Formatting controls sit above the keyboard.

| Feature        | Where                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| Marks          | Bold, italic, underline, strikethrough buttons                                                            |
| Headings       | A `menu` group offering levels 1 through 6                                                                |
| Links          | Open the `onRequestLink` sheet. Save an empty URL to remove the link.                                     |
| Images         | The image button opens the photo library through `onRequestImage`. Picks are downscaled before insertion. |
| Lists          | A menu group with bullet, numbered, and task lists, indent and outdent                                    |
| Task lists     | Tap a checkbox to toggle a task added by `withTaskListSchema`, or use the list menu.                      |
| Blocks         | Blockquote button, plus divider and line break in the insert menu                                         |
| History        | Undo and redo at the end of the toolbar                                                                   |
| Mentions       | Type `@` to see suggestions filtered by the query through `onQueryChange`                                 |
| Custom atoms   | The counter card is a React component inside the document. The insert menu adds another.                  |
| Image resizing | `allowImageResizing` is on, so a selected image shows native resize handles                               |

The example runs locally. For a shared room, see [Collaborate over Yjs](https://ahg.dev/docs/react-native-rich-text-editor/advanced/collaboration/).

## Layout

```
App.tsx                      Screen composition, editor wiring, image picking
content.ts                   Initial document (JSON), mention suggestions, toolbar items
theme.ts                     Palette, spacing scale, editor and mention themes
documentNodes.ts             Status values and transitions
statusExtension.ts           Inline status schema, styles and press handling
tableContent.ts              Table fixtures
components/CounterCard.tsx   Counter atom, component and insertion command
components/LinkEditorModal.tsx  URL sheet driven by onRequestLink
```

## Development

Follow the [build and launch guide](https://ahg.dev/docs/react-native-rich-text-editor/project/example/#prepare-the-checkout) for the first run. The app links both packages from this checkout and requires a native build. Expo Go cannot load them.

- For JavaScript changes, run `npm run start:example` from the repository root. Rebuild the package declarations after changing public types.
- After changing native code or Rust bindings, rebuild the affected libraries and the app.
- Prebuild regenerates `example/ios/` and `example/android/`. Put native configuration in `app.config.ts` or the config plugin. Keep Android device test settings in the ignored `example/.android-device-test.env`.
- With `heightBehavior="fixed"`, the editor scrolls internally. iOS keeps the sheet at full height and adjusts the scroll inset to reveal the selection. Android resizes the activity window.
