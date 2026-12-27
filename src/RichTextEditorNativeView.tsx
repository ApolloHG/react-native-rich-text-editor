import { requireNativeViewManager } from 'expo-modules-core';
import type { RefAttributes } from 'react';
import type { NativeEditorViewHandle, NativeEditorViewProps } from './RichTextEditorNativeTypes';

import { StyleSheet } from 'react-native';

export const NativeEditorView = requireNativeViewManager<
    NativeEditorViewProps & RefAttributes<NativeEditorViewHandle>
>('NativeEditor');

export const styles = StyleSheet.create({
    container: {
        position: 'relative',
    },
    placedTableToolbar: {
        position: 'absolute',
    },
    measuringTableToolbar: {
        position: 'absolute',
        left: 0,
        top: 0,
        opacity: 0,
    },
});
