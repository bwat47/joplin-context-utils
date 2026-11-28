import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { vi } from 'vitest';

import type { DialogResult } from 'api/types';
import type { ResourceProperties } from './resourceData';
import {
    createResourcePropertiesDialog,
    type ResourcePropertiesDialogInput,
    type ResourcePropertiesDialogResult,
} from './resourcePropertiesDialog';

type JoplinDialogApi = NonNullable<Parameters<typeof createResourcePropertiesDialog>[0]>;

const webviewScript = readFileSync(
    resolve(process.cwd(), 'src/resourceProperties/webview/resourcePropertiesDialog.js'),
    'utf8'
);

function resource(overrides: Partial<ResourceProperties> = {}): ResourceProperties {
    return {
        id: 'a'.repeat(32),
        title: 'photo.png',
        filename: 'photo.png',
        mime: 'image/png',
        fileExtension: 'png',
        size: 2048,
        createdTime: Date.UTC(2026, 0, 2),
        updatedTime: Date.UTC(2026, 0, 3),
        ...overrides,
    };
}

function input(overrides: Partial<ResourcePropertiesDialogInput> = {}): ResourcePropertiesDialogInput {
    return {
        resource: resource(),
        referencingNotes: [{ id: 'n1', title: 'First note' }],
        canUpdateLinkLabel: true,
        updateLinkLabelByDefault: true,
        ...overrides,
    };
}

/** Serializes a form the way Joplin's webview does: one entry per `FormData` key, keyed by form name. */
function serializeForm(form: HTMLFormElement): Record<string, Record<string, FormDataEntryValue>> {
    return { [form.getAttribute('name')!]: Object.fromEntries(new FormData(form)) };
}

function field(form: HTMLFormElement, name: string): HTMLInputElement {
    return form.elements.namedItem(name) as HTMLInputElement;
}

/**
 * Fake Joplin dialog API backed by jsdom. `setHtml` mounts the dialog HTML into
 * `document.body`, and `open` serializes the rendered `<form>` (or delegates to
 * `onOpen` so tests can inspect/mutate the DOM or simulate cancel/malformed data).
 */
function createDialogApi(onOpen?: (form: HTMLFormElement) => DialogResult | Promise<DialogResult>) {
    return {
        create: vi.fn<JoplinDialogApi['create']>().mockResolvedValue('handle'),
        setButtons: vi.fn<JoplinDialogApi['setButtons']>().mockResolvedValue(undefined),
        addScript: vi.fn<JoplinDialogApi['addScript']>().mockResolvedValue(undefined),
        setHtml: vi.fn<JoplinDialogApi['setHtml']>().mockImplementation((_handle, html) => {
            document.body.innerHTML = html;
            return Promise.resolve(undefined);
        }),
        open: vi.fn<JoplinDialogApi['open']>().mockImplementation(() => {
            const form = document.querySelector('form')!;
            if (onOpen) {
                return Promise.resolve(onOpen(form));
            }
            return Promise.resolve({ id: 'ok', formData: serializeForm(form) });
        }),
    } satisfies JoplinDialogApi;
}

async function openDialog(
    overrides: Partial<ResourcePropertiesDialogInput> = {},
    onOpen?: (form: HTMLFormElement) => DialogResult | Promise<DialogResult>
): Promise<{
    result: ResourcePropertiesDialogResult | null;
    form: HTMLFormElement;
    dialogs: ReturnType<typeof createDialogApi>;
}> {
    const dialogs = createDialogApi(onOpen);
    const prompt = await createResourcePropertiesDialog(dialogs);
    const result = await prompt(input(overrides));
    return { result, form: document.querySelector('form')!, dialogs };
}

const runScript = (): void => {
    window.eval(webviewScript);
};

afterEach(() => {
    document.body.replaceChildren();
});

describe('resource properties dialog', () => {
    it('shows the resource properties and referencing notes', async () => {
        const { form, result } = await openDialog();

        expect(field(form, 'name').value).toBe('photo.png');
        expect(form.querySelector('.resource-id')?.textContent).toBe('a'.repeat(32));
        expect(form.textContent).toContain('image/png');
        expect(form.textContent).toContain('2.0 KB (2,048 bytes)');
        expect(form.textContent).toContain('Referenced by (1)');
        expect([...form.querySelectorAll('.notes li')].map((item) => item.textContent)).toEqual(['First note']);
        expect(result).toEqual({ name: 'photo.png', updateLinkLabel: true });
    });

    it('escapes resource and note values', async () => {
        const { form } = await openDialog({
            resource: resource({ title: '"><img src=x onerror=alert(1)>' }),
            referencingNotes: [
                { id: 'n1', title: '<b>bold</b>' },
                { id: 'n2', title: '' },
            ],
        });

        expect(form.querySelector('img')).toBeNull();
        expect(form.querySelector('b')).toBeNull();
        expect(field(form, 'name').value).toBe('"><img src=x onerror=alert(1)>');
        expect([...form.querySelectorAll('.notes li')].map((item) => item.textContent)).toEqual([
            '<b>bold</b>',
            '(Untitled)',
        ]);
    });

    it('falls back to the filename for an untitled resource', async () => {
        const { form } = await openDialog({ resource: resource({ title: '' }) });

        expect(field(form, 'name').value).toBe('photo.png');
    });

    it('says when no notes reference the resource', async () => {
        const { form } = await openDialog({ referencingNotes: [] });

        expect(form.querySelector('.empty')?.textContent).toBe('No notes reference this resource.');
    });

    it('omits the link text option when the link has no label', async () => {
        const { form, result } = await openDialog({ canUpdateLinkLabel: false });

        expect(form.elements.namedItem('updateLinkLabel')).toBeNull();
        expect(result?.updateLinkLabel).toBe(false);
    });

    it.each([true, false])('round-trips the link text option when checked is %s', async (checked) => {
        const { result } = await openDialog({ updateLinkLabelByDefault: checked }, (form) => {
            field(form, 'name').value = '  Renamed.png  ';
            return { id: 'ok', formData: serializeForm(form) };
        });

        expect(result).toEqual({
            name: 'Renamed.png',
            updateLinkLabel: checked,
        });
    });

    it('returns null when the form data is missing', async () => {
        const { result } = await openDialog({}, () => ({ id: 'ok' }));

        expect(result).toBeNull();
    });

    it('focuses the name without selecting any text when the webview script runs', async () => {
        let activeElement: Element | null = null;
        let selectionStart: number | null = null;
        let selectionEnd: number | null = null;

        const { form } = await openDialog({}, (renderedForm) => {
            runScript();
            const name = field(renderedForm, 'name');
            activeElement = document.activeElement;
            selectionStart = name.selectionStart;
            selectionEnd = name.selectionEnd;
            return { id: 'cancel' };
        });

        expect(activeElement).toBe(field(form, 'name'));
        expect(selectionStart).toBe(selectionEnd);
    });

    it('returns null when cancelled', async () => {
        const { result } = await openDialog({}, () => ({ id: 'cancel' }));

        expect(result).toBeNull();
    });

    it('does not open a second dialog while one is open', async () => {
        let close: ((result: DialogResult) => void) | undefined;
        const dialogs = createDialogApi(
            () =>
                new Promise((resolveOpen) => {
                    close = resolveOpen;
                })
        );
        const prompt = await createResourcePropertiesDialog(dialogs);

        const first = prompt(input());
        await expect(prompt(input())).resolves.toBeNull();
        close?.({ id: 'cancel' });
        await first;

        expect(dialogs.open).toHaveBeenCalledOnce();
    });
});
