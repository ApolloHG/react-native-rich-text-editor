import { useCallback, useEffect, useRef, type RefCallback } from 'react';
import { TextInput, type HostInstance } from 'react-native';

export function useTextInputStateFocus(isFocused: boolean): RefCallback<HostInstance> {
    const focusHostRef = useRef<HostInstance | null>(null);

    useEffect(() => {
        const focusHost = focusHostRef.current;

        if (!focusHost) {
            return;
        }

        if (isFocused) {
            TextInput.State.focusTextInput(focusHost);
        } else if (TextInput.State.currentlyFocusedInput() === focusHost) {
            TextInput.State.blurTextInput(focusHost);
        }
    }, [ isFocused ]);

    return useCallback((focusHost: HostInstance | null) => {
        const previous = focusHostRef.current;

        if (previous && previous !== focusHost && TextInput.State.currentlyFocusedInput() === previous) {
            TextInput.State.blurTextInput(previous);
        }

        focusHostRef.current = focusHost;
    }, []);
}
