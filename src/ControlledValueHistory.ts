// Legacy echoes lack a source revision. Match them exactly within a bounded window.
const MAX_ECHO_CHARACTERS = 64 * 1024;
const MAX_ECHO_COUNT = 64;

type Source = 'untagged' | 'revision' | 'authoritative';

export class ControlledValueHistory {
    private readonly pending: string[] = [];

    private hasNewerEdit = false;

    private previous: string | null = null;

    private restoring = false;

    clear(): void {
        this.pending.length = 0;
        this.hasNewerEdit = false;
        this.previous = null;
        this.restoring = false;
    }

    remember(key: string): void {
        this.hasNewerEdit = true;
        this.pending.push(key);
        let remaining = MAX_ECHO_CHARACTERS;

        for (let index = this.pending.length - 1; index >= 0; index--) {
            remaining -= this.pending[index].length;

            if (remaining < 0 || this.pending.length - index > MAX_ECHO_COUNT) {
                this.pending.splice(0, index + 1);
                break;
            }
        }
    }

    shouldCompare(key: string, source: Source): boolean {
        const restore = source === 'authoritative' && !this.restoring;

        if (source !== 'authoritative') {
            this.restoring = false;
        }

        return key !== this.previous || restore || source === 'revision' || !this.hasNewerEdit;
    }

    private recordValue(key: string, source: Source, hasNewerEdit: boolean): void {
        this.previous = key;
        this.restoring = source === 'authoritative';
        this.hasNewerEdit = hasNewerEdit;
    }

    /** Consume only the acknowledged edit so out-of-order echoes still match. */
    acknowledge(key: string, source: Source, matchesDocument: boolean): boolean {
        const index = this.pending.indexOf(key);

        if (!matchesDocument && (source !== 'untagged' || index < 0)) {
            return false;
        }

        if (index >= 0) {
            this.pending.splice(index, 1);
        }

        this.recordValue(key, source, !matchesDocument);

        return true;
    }

    replace(key: string, source: Source): void {
        this.pending.length = 0;
        this.recordValue(key, source, false);
    }
}
