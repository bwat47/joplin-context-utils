import { markdown } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { GFM } from '@lezer/markdown';

import type { EditorContext } from '../../types';
import { detectContextAtPosition, resolveViewerTasks } from './contextDetection';

const createStateWithSelection = (doc: string, from: number, to: number) => {
    return EditorState.create({
        doc,
        selection: EditorSelection.single(from, to),
        extensions: [
            EditorState.allowMultipleSelections.of(true),
            markdown({
                extensions: [GFM],
            }),
        ],
    });
};

const createStateWithRanges = (doc: string, ranges: Array<[number, number]>, mainIndex = 0) => {
    return EditorState.create({
        doc,
        selection: EditorSelection.create(
            ranges.map(([anchor, head]) => EditorSelection.range(anchor, head)),
            mainIndex
        ),
        extensions: [
            EditorState.allowMultipleSelections.of(true),
            markdown({
                extensions: [GFM],
            }),
        ],
    });
};

const getLinkSelection = (contexts: ReturnType<typeof detectContextAtPosition>) => {
    return contexts.find((context) => context.contextType === 'linkSelection');
};

const getContext = <T extends EditorContext['contextType']>(
    contexts: ReturnType<typeof detectContextAtPosition>,
    contextType: T
) => {
    return contexts.find((context) => context.contextType === contextType) as
        | Extract<EditorContext, { contextType: T }>
        | undefined;
};

const createStateWithCursor = (doc: string, pos: number) => {
    return createStateWithSelection(doc, pos, pos);
};

describe('contextDetection', () => {
    it('deduplicates autolink URL nodes in selection', () => {
        const doc = '<https://joplinapp.org>';
        const state = createStateWithSelection(doc, 0, doc.length);
        const contexts = detectContextAtPosition(state, 0);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeDefined();
        expect(linkSelection?.links).toHaveLength(1);
        expect(linkSelection?.links[0]?.expectedText).toBe(doc);
    });

    it('returns one link for a bare URL selection', () => {
        const doc = 'https://joplinapp.org';
        const state = createStateWithSelection(doc, 0, doc.length);
        const contexts = detectContextAtPosition(state, 0);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeDefined();
        expect(linkSelection?.links).toHaveLength(1);
        expect(linkSelection?.links[0]?.expectedText).toBe(doc);
    });

    it('preserves title attributes for markdown links in selection', () => {
        const doc = '[Joplin](https://joplinapp.org "Docs Title")';
        const state = createStateWithSelection(doc, 0, doc.length);
        const contexts = detectContextAtPosition(state, 0);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeDefined();
        expect(linkSelection?.links).toHaveLength(1);
        expect(linkSelection?.links[0]?.linkTitleToken).toBe('"Docs Title"');
        expect(linkSelection?.links[0]?.expectedText).toBe(doc);
    });

    it('does not count a URL-shaped markdown link label as a second selection link', () => {
        const doc = '[https://google.com](https://google.com)';
        const state = createStateWithSelection(doc, 0, doc.length);
        const contexts = detectContextAtPosition(state, 0);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeDefined();
        expect(linkSelection?.links).toHaveLength(1);
        expect(linkSelection?.links[0]?.url).toBe('https://google.com');
        expect(linkSelection?.links[0]?.expectedText).toBe(doc);
    });

    it('excludes reference-style links from selection', () => {
        const doc = '[Ref][r]\n\n[r]: https://joplinapp.org';
        const state = createStateWithSelection(doc, 0, '[Ref][r]'.length);
        const contexts = detectContextAtPosition(state, 0);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeUndefined();
    });

    it('does not count a URL-shaped reference link label as a selection link', () => {
        const doc = '[https://google.com][ref]\n\n[ref]: https://google.com';
        const selectedText = '[https://google.com][ref]';
        const state = createStateWithSelection(doc, 0, selectedText.length);
        const contexts = detectContextAtPosition(state, 0);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeUndefined();
    });

    it('excludes markdown images from selection', () => {
        const doc = '![Alt](https://joplinapp.org/logo.png "Logo")';
        const state = createStateWithSelection(doc, 0, doc.length);
        const contexts = detectContextAtPosition(state, 0);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeUndefined();
    });

    it('excludes html img tags from selection', () => {
        const doc = '<img src="https://joplinapp.org/logo.png" alt="Logo" />';
        const state = createStateWithSelection(doc, 0, doc.length);
        const contexts = detectContextAtPosition(state, 0);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeUndefined();
    });

    it('aggregates links from multiple selected ranges', () => {
        const doc = 'See https://a.example.com here\nand https://b.example.com there';
        const firstUrl = 'https://a.example.com';
        const secondUrl = 'https://b.example.com';
        const firstFrom = doc.indexOf(firstUrl);
        const secondFrom = doc.indexOf(secondUrl);
        const state = createStateWithRanges(doc, [
            [firstFrom, firstFrom + firstUrl.length],
            [secondFrom, secondFrom + secondUrl.length],
        ]);
        const contexts = detectContextAtPosition(state, firstFrom);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeDefined();
        expect(linkSelection?.links.map((link) => link.url)).toEqual([firstUrl, secondUrl]);
    });

    it('orders aggregated links by document position regardless of range order', () => {
        const doc = 'first https://a.example.com\nsecond https://b.example.com';
        const firstUrl = 'https://a.example.com';
        const secondUrl = 'https://b.example.com';
        const firstFrom = doc.indexOf(firstUrl);
        const secondFrom = doc.indexOf(secondUrl);
        // Provide the later range first to confirm sorting by position.
        const state = createStateWithRanges(doc, [
            [secondFrom, secondFrom + secondUrl.length],
            [firstFrom, firstFrom + firstUrl.length],
        ]);
        const contexts = detectContextAtPosition(state, secondFrom);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection?.links.map((link) => link.url)).toEqual([firstUrl, secondUrl]);
    });

    it('deduplicates a link touched by disjoint selection ranges', () => {
        const doc = 'See https://a.example.com here';
        const url = 'https://a.example.com';
        const from = doc.indexOf(url);
        const state = createStateWithRanges(doc, [
            [from, from + 5],
            [from + 6, from + url.length],
        ]);

        expect(state.selection.ranges).toHaveLength(2);

        const contexts = detectContextAtPosition(state, from);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection?.links).toHaveLength(1);
        expect(linkSelection?.links[0]?.url).toBe(url);
    });

    it('aggregates links from mixed cursor and selection ranges', () => {
        const doc = 'cursor https://a.example.com\nselected https://b.example.com';
        const firstUrl = 'https://a.example.com';
        const secondUrl = 'https://b.example.com';
        const cursorPos = doc.indexOf(firstUrl) + 2; // bare cursor inside the first link
        const secondFrom = doc.indexOf(secondUrl);
        const state = createStateWithRanges(doc, [
            [cursorPos, cursorPos],
            [secondFrom, secondFrom + secondUrl.length],
        ]);
        const contexts = detectContextAtPosition(state, cursorPos);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection?.links.map((link) => link.url)).toEqual([firstUrl, secondUrl]);
    });

    it('aggregates links from multiple cursors on different links', () => {
        const doc = 'First https://a.example.com\nSecond [B](https://b.example.com)\nThird <https://c.example.com>';
        const firstUrl = 'https://a.example.com';
        const secondUrl = 'https://b.example.com';
        const thirdUrl = 'https://c.example.com';
        const firstCursor = doc.indexOf(firstUrl) + 3;
        const secondCursor = doc.indexOf('[B]') + 1;
        const thirdCursor = doc.indexOf(thirdUrl) + 3;
        const state = createStateWithRanges(doc, [
            [thirdCursor, thirdCursor],
            [firstCursor, firstCursor],
            [secondCursor, secondCursor],
        ]);
        const contexts = detectContextAtPosition(state, thirdCursor);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection).toBeDefined();
        expect(linkSelection?.links.map((link) => link.url)).toEqual([firstUrl, secondUrl, thirdUrl]);
        expect(linkSelection?.links[1]?.expectedText).toBe('[B](https://b.example.com)');
        expect(linkSelection?.links[2]?.expectedText).toBe('<https://c.example.com>');
    });

    it('deduplicates multiple cursors placed on the same link', () => {
        const doc = 'See https://a.example.com here';
        const url = 'https://a.example.com';
        const from = doc.indexOf(url);
        const state = createStateWithRanges(doc, [
            [from + 2, from + 2],
            [from + 10, from + 10],
        ]);
        const contexts = detectContextAtPosition(state, from + 2);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection?.links).toHaveLength(1);
        expect(linkSelection?.links[0]?.url).toBe(url);
    });

    it('detects external link when another cursor is on plain text or a non-fetchable link', () => {
        const doc = 'Plain text\n[Ref][r]\nhttps://b.example.com\n\n[r]: https://a.example.com';
        const plainCursor = 2;
        const refCursor = doc.indexOf('[Ref]') + 2;
        const urlCursor = doc.indexOf('https://b.example.com') + 4;
        const state = createStateWithRanges(doc, [
            [plainCursor, plainCursor],
            [refCursor, refCursor],
            [urlCursor, urlCursor],
        ]);
        const contexts = detectContextAtPosition(state, plainCursor);
        const linkSelection = getLinkSelection(contexts);

        expect(linkSelection?.links.map((link) => link.url)).toEqual(['https://b.example.com']);
    });

    it('returns both task and linkSelection contexts for multiple cursors on links in tasks', () => {
        const doc = '- [ ] https://a.example.com\n- [x] https://b.example.com';
        const firstCursor = doc.indexOf('https://a.example.com') + 4;
        const secondCursor = doc.indexOf('https://b.example.com') + 4;
        const state = createStateWithRanges(doc, [
            [firstCursor, firstCursor],
            [secondCursor, secondCursor],
        ]);
        const contexts = detectContextAtPosition(state, firstCursor);
        const taskContext = getContext(contexts, 'task');
        const linkSelection = getLinkSelection(contexts);

        expect(taskContext?.tasks).toHaveLength(2);
        expect(linkSelection?.links.map((link) => link.url)).toEqual([
            'https://a.example.com',
            'https://b.example.com',
        ]);
    });

    it('keeps single cursor on a link as a LinkContext rather than LinkSelectionContext', () => {
        const doc = 'See https://a.example.com here';
        const cursorPos = doc.indexOf('https://a.example.com') + 4;
        const state = createStateWithCursor(doc, cursorPos);
        const contexts = detectContextAtPosition(state, cursorPos);

        expect(getLinkSelection(contexts)).toBeUndefined();
        expect(getContext(contexts, 'link')?.url).toBe('https://a.example.com');
    });

    it('detects task context on an unchecked task line', () => {
        const doc = '- [ ] Task item';
        const state = createStateWithCursor(doc, doc.indexOf('['));
        const contexts = detectContextAtPosition(state, doc.indexOf('['));
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(1);
        expect(taskContext?.checkedCount).toBe(0);
        expect(taskContext?.uncheckedCount).toBe(1);
        expect(taskContext?.tasks[0]?.checked).toBe(false);
        expect(taskContext?.tasks[0]?.lineText).toBe(doc);
    });

    it('detects task context on a checked task line', () => {
        const doc = '- [x] Task item';
        const state = createStateWithCursor(doc, doc.indexOf('['));
        const contexts = detectContextAtPosition(state, doc.indexOf('['));
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(1);
        expect(taskContext?.checkedCount).toBe(1);
        expect(taskContext?.uncheckedCount).toBe(0);
        expect(taskContext?.tasks[0]?.checked).toBe(true);
        expect(taskContext?.tasks[0]?.lineText).toBe(doc);
    });

    it('detects task context for a selection with counts', () => {
        const doc = '- [ ] Task one\n- [x] Task two';
        const state = createStateWithSelection(doc, 0, doc.length);
        const contexts = detectContextAtPosition(state, 0);
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(2);
        expect(taskContext?.checkedCount).toBe(1);
        expect(taskContext?.uncheckedCount).toBe(1);
    });

    it('aggregates task context from multiple cursors on task lines', () => {
        const doc = '- [ ] Task one\n- [x] Task two\nPlain text';
        const firstTaskPos = doc.indexOf('Task one');
        const secondTaskPos = doc.indexOf('Task two');
        const state = createStateWithRanges(doc, [
            [firstTaskPos, firstTaskPos],
            [secondTaskPos, secondTaskPos],
        ]);
        const contexts = detectContextAtPosition(state, firstTaskPos);
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(2);
        expect(taskContext?.checkedCount).toBe(1);
        expect(taskContext?.uncheckedCount).toBe(1);
        expect(taskContext?.tasks.map((task) => task.lineText)).toEqual(['- [ ] Task one', '- [x] Task two']);
    });

    it('aggregates task context from multiple selected ranges', () => {
        const doc = '- [ ] First\nPlain text\n- [x] Second';
        const firstFrom = 0;
        const firstTo = '- [ ] First'.length;
        const secondFrom = doc.indexOf('- [x]');
        const secondTo = doc.length;
        const state = createStateWithRanges(doc, [
            [firstFrom, firstTo],
            [secondFrom, secondTo],
        ]);
        const contexts = detectContextAtPosition(state, firstFrom);
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(2);
        expect(taskContext?.checkedCount).toBe(1);
        expect(taskContext?.uncheckedCount).toBe(1);
    });

    it('aggregates task context from mixed cursor and selection ranges', () => {
        const doc = '- [ ] Cursor task\nPlain text\n- [x] Selected task';
        const cursorPos = doc.indexOf('Cursor');
        const selectionFrom = doc.indexOf('- [x]');
        const selectionTo = doc.length;
        const state = createStateWithRanges(doc, [
            [cursorPos, cursorPos],
            [selectionFrom, selectionTo],
        ]);
        const contexts = detectContextAtPosition(state, cursorPos);
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(2);
        expect(taskContext?.checkedCount).toBe(1);
        expect(taskContext?.uncheckedCount).toBe(1);
    });

    it('deduplicates multiple cursors on the same task line', () => {
        const doc = '- [ ] Same task';
        const firstCursor = doc.indexOf('[');
        const secondCursor = doc.indexOf('task');
        const state = createStateWithRanges(doc, [
            [firstCursor, firstCursor],
            [secondCursor, secondCursor],
        ]);
        const contexts = detectContextAtPosition(state, firstCursor);
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(1);
        expect(taskContext?.uncheckedCount).toBe(1);
        expect(taskContext?.tasks[0]?.lineText).toBe(doc);
    });

    it('omits main cursor code context when another cursor is on a task', () => {
        const doc = 'Use `render` here\n- [ ] Task item';
        const codePos = doc.indexOf('render');
        const taskPos = doc.indexOf('Task item');
        const state = createStateWithRanges(doc, [
            [codePos, codePos],
            [taskPos, taskPos],
        ]);
        const contexts = detectContextAtPosition(state, codePos);

        expect(contexts.map((context) => context.contextType)).toEqual(['task']);
        const taskContext = getContext(contexts, 'task');
        expect(taskContext?.tasks).toHaveLength(1);
        expect(taskContext?.uncheckedCount).toBe(1);
    });

    it('omits main cursor link context when another cursor is on an external link', () => {
        const doc = '[Doc](:/0123456789abcdef0123456789abcdef)\nhttps://a.example.com';
        const resourcePos = doc.indexOf('Doc');
        const urlPos = doc.indexOf('https://a.example.com') + 4;
        const state = createStateWithRanges(doc, [
            [resourcePos, resourcePos],
            [urlPos, urlPos],
        ]);
        const contexts = detectContextAtPosition(state, resourcePos);

        expect(contexts.map((context) => context.contextType)).toEqual(['linkSelection']);
    });

    it('returns no contexts for multiple cursors without tasks or external links', () => {
        const doc = '# Heading with `code`\n> Quote text';
        const codePos = doc.indexOf('code');
        const quotePos = doc.indexOf('Quote');
        const state = createStateWithRanges(doc, [
            [codePos, codePos],
            [quotePos, quotePos],
        ]);

        expect(detectContextAtPosition(state, codePos)).toEqual([]);
    });

    it('returns no contexts for multiple selections without tasks or external links', () => {
        const doc = 'Use `render` here\nPlain text';
        const codeFrom = doc.indexOf('render');
        const plainFrom = doc.indexOf('Plain');
        const state = createStateWithRanges(doc, [
            [codeFrom, codeFrom + 'render'.length],
            [plainFrom, plainFrom + 'Plain'.length],
        ]);

        expect(detectContextAtPosition(state, codeFrom + 'render'.length)).toEqual([]);
    });

    it('falls through to cursor detection for a single selection without tasks or links', () => {
        const doc = 'Use `render` here';
        const from = doc.indexOf('render');
        const to = from + 'render'.length;
        const state = createStateWithSelection(doc, from, to);
        const contexts = detectContextAtPosition(state, to);

        expect(getContext(contexts, 'code')?.code).toBe('render');
    });

    it('detects inline code context', () => {
        const doc = 'Use `code` here';
        const pos = doc.indexOf('code');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const codeContext = getContext(contexts, 'code');

        expect(codeContext).toBeDefined();
        expect(codeContext?.code).toBe('code');
    });

    it('detects fenced code block context', () => {
        const doc = '```\nconst x = 1;\n```';
        const pos = doc.indexOf('const');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const codeContext = getContext(contexts, 'code');

        expect(codeContext).toBeDefined();
        expect(codeContext?.code).toContain('const x = 1;');
    });

    it('detects footnote context at cursor', () => {
        const doc = 'Note[^1]\n\n[^1]: Footnote text';
        const pos = doc.indexOf('^1');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const footnoteContext = getContext(contexts, 'footnote');

        expect(footnoteContext).toBeDefined();
        expect(footnoteContext?.label).toBe('1');
        expect(footnoteContext?.targetPos).toBe(doc.indexOf('[^1]:'));
    });

    it.each([0, '<bobo@nowhere.com>'.indexOf('bobo'), '<bobo@nowhere.com>'.length - 1])(
        'detects email autolink context at cursor position %i',
        (pos) => {
            const doc = '<bobo@nowhere.com>';
            const state = createStateWithCursor(doc, pos);
            const contexts = detectContextAtPosition(state, pos);
            const linkContext = getContext(contexts, 'link');

            expect(linkContext).toBeDefined();
            expect(linkContext?.type).toBe('email');
            expect(linkContext?.url).toBe('mailto:bobo@nowhere.com');
            expect(linkContext?.emailAddress).toBe('bobo@nowhere.com');
            expect(linkContext?.from).toBe(0);
            expect(linkContext?.to).toBe(doc.length);
            expect(linkContext?.expectedText).toBe(doc);
        }
    );

    it('keeps reserved characters in a copyable email address while escaping its mailto URL', () => {
        const doc = '<a#b?c%d+e@example.com>';
        const pos = doc.indexOf('@');
        const state = createStateWithCursor(doc, pos);
        const linkContext = getContext(detectContextAtPosition(state, pos), 'link');

        expect(linkContext?.url).toBe('mailto:a%23b%3Fc%25d%2Be@example.com');
        expect(linkContext?.emailAddress).toBe('a#b?c%d+e@example.com');
    });

    it('detects URL autolinks as external links', () => {
        const doc = '<https://google.com>';
        const pos = doc.indexOf('google');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const linkContext = getContext(contexts, 'link');

        expect(linkContext).toBeDefined();
        expect(linkContext?.type).toBe('external-url');
        expect(linkContext?.url).toBe('https://google.com');
        expect(linkContext?.expectedText).toBe(doc);
    });

    it('does not detect a plain email address', () => {
        const doc = 'Contact bobo@nowhere.com today';
        const pos = doc.indexOf('@');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);

        expect(getContext(contexts, 'link')).toBeUndefined();
    });

    it('detects markdown link context at cursor', () => {
        const doc = '[Joplin](https://joplinapp.org)';
        const pos = doc.indexOf('Joplin');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const linkContext = getContext(contexts, 'link');

        expect(linkContext).toBeDefined();
        expect(linkContext?.type).toBe('external-url');
        expect(linkContext?.url).toBe('https://joplinapp.org');
        expect(linkContext?.markdownLinkFrom).toBe(0);
        expect(linkContext?.markdownLinkTo).toBe(doc.length);
    });

    it('marks markdown image links as image contexts', () => {
        const doc = '![Alt](https://joplinapp.org/logo.png "Logo")';
        const pos = doc.indexOf('Alt');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const linkContext = getContext(contexts, 'link');

        expect(linkContext).toBeDefined();
        expect(linkContext?.type).toBe('external-url');
        expect(linkContext?.isImage).toBe(true);
    });

    describe('link labels', () => {
        const resourceUrl = `:/${'a'.repeat(32)}`;

        it.each([
            { name: 'markdown image', doc: `Text ![photo.png](${resourceUrl})`, label: 'photo.png' },
            { name: 'markdown link', doc: `Text [report *v2*.pdf](${resourceUrl} "Title")`, label: 'report *v2*.pdf' },
            { name: 'empty label', doc: `Text [](${resourceUrl})`, label: '' },
        ])('records the label range of a $name', ({ doc, label }) => {
            const pos = doc.indexOf(resourceUrl) + 3;
            const contexts = detectContextAtPosition(createStateWithCursor(doc, pos), pos);
            const linkLabel = getContext(contexts, 'link')?.linkLabel;

            expect(linkLabel?.text).toBe(label);
            expect(linkLabel && doc.slice(linkLabel.from, linkLabel.to)).toBe(label);
        });

        it('spans a nested image when finding the closing bracket of a link label', () => {
            const image = `![inner.png](${resourceUrl})`;
            const doc = `[${image}](https://example.com)`;
            const pos = doc.indexOf('inner');
            const contexts = detectContextAtPosition(createStateWithCursor(doc, pos), pos);

            expect(getContext(contexts, 'link')?.linkLabel?.text).toBe(image);
        });

        it('records HTML alt attributes but omits labels for reference links', () => {
            const htmlDoc = `<img src="${resourceUrl}" alt="photo">`;
            const htmlPos = htmlDoc.indexOf(resourceUrl);
            const refDoc = `[photo][ref]\n\n[ref]: ${resourceUrl}`;

            const htmlContext = getContext(
                detectContextAtPosition(createStateWithCursor(htmlDoc, htmlPos), htmlPos),
                'link'
            );
            const refContext = getContext(detectContextAtPosition(createStateWithCursor(refDoc, 2), 2), 'link');

            expect(htmlContext?.type).toBe('joplin-resource');
            expect(htmlContext?.linkLabel).toMatchObject({
                text: 'alt="photo"',
                format: 'htmlAttribute',
                plainText: 'photo',
            });
            expect(htmlContext?.htmlImageRange).toEqual({ from: 0, to: htmlDoc.length });
            expect(htmlContext?.expectedText).toBe(htmlDoc);
            expect(refContext?.isReferenceLink).toBe(true);
            expect(refContext?.linkLabel).toBeUndefined();
        });

        it('targets the clicked image in an HTML block with multiple images', () => {
            const first = `<img src=":/${'b'.repeat(32)}" alt="First">`;
            const second = `<img src="${resourceUrl}" width="250" alt='photo.png'>`;
            const doc = `Text above\n\n<div>\n${first}\n${second}\n</div>`;
            const pos = doc.indexOf(resourceUrl);
            const context = getContext(detectContextAtPosition(createStateWithCursor(doc, pos), pos), 'link');
            const from = doc.indexOf(second);
            expect(context?.url).toBe(resourceUrl);
            expect(context?.htmlImageRange).toEqual({ from, to: from + second.length });
            expect(context?.expectedText).toBe(second);
            const label = context!.linkLabel!;
            expect(doc.slice(label.from, label.to)).toBe("alt='photo.png'");
        });
    });

    it('detects heading context on a heading line', () => {
        const doc = '# My Heading';
        const pos = doc.indexOf('Heading');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const headingContext = getContext(contexts, 'heading');

        expect(headingContext).toBeDefined();
        expect(headingContext?.headingText).toBe('My Heading');
        expect(headingContext?.headingAnchor).toBe('my-heading');
        expect(contexts).toHaveLength(1);
    });

    it('detects both code AND heading for inline code inside a heading', () => {
        const doc = '# Use `render` here';
        const pos = doc.indexOf('render');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);

        const codeContext = getContext(contexts, 'code');
        const headingContext = getContext(contexts, 'heading');

        expect(codeContext).toBeDefined();
        expect(codeContext?.code).toBe('render');
        expect(headingContext).toBeDefined();
        expect(headingContext?.headingAnchor).toBe('use-render-here');
    });

    it('does not detect a heading context on a non-heading line', () => {
        const doc = '# Heading\n\nA plain paragraph';
        const pos = doc.indexOf('plain');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);

        expect(getContext(contexts, 'heading')).toBeUndefined();
    });

    it('detects quote context on a quote line', () => {
        const doc = '> Quoted text';
        const pos = doc.indexOf('Quoted');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const quoteContext = getContext(contexts, 'quote');

        expect(quoteContext).toBeDefined();
        expect(quoteContext?.quoteText).toBe('Quoted text');
        expect(contexts).toHaveLength(1);
    });

    it('detects both code AND quote for inline code inside a quote', () => {
        const doc = '> Use `render` here';
        const pos = doc.indexOf('render');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);

        const codeContext = getContext(contexts, 'code');
        const quoteContext = getContext(contexts, 'quote');

        expect(codeContext).toBeDefined();
        expect(codeContext?.code).toBe('render');
        expect(quoteContext).toBeDefined();
        expect(quoteContext?.quoteText).toBe('Use `render` here');
    });

    it('detects both link AND quote for a link inside a quote', () => {
        const doc = '> Visit [Joplin](https://joplinapp.org)';
        const pos = doc.indexOf('Joplin');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);

        const linkContext = getContext(contexts, 'link');
        const quoteContext = getContext(contexts, 'quote');

        expect(linkContext).toBeDefined();
        expect(linkContext?.url).toBe('https://joplinapp.org');
        expect(quoteContext).toBeDefined();
        expect(quoteContext?.quoteText).toBe('Visit [Joplin](https://joplinapp.org)');
    });

    it('detects a task on a task line inside a quote', () => {
        const doc = '> - [ ] task in quote';
        const pos = doc.indexOf('task');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(1);
        expect(taskContext?.uncheckedCount).toBe(1);
        expect(taskContext?.tasks[0]?.checked).toBe(false);
        expect(taskContext?.tasks[0]?.lineText).toBe('> - [ ] task in quote');
    });

    it('detects a checked task inside a nested quote', () => {
        const doc = '> > - [x] done in nested quote';
        const pos = doc.indexOf('done');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(1);
        expect(taskContext?.checkedCount).toBe(1);
        expect(taskContext?.tasks[0]?.checked).toBe(true);
    });

    it('detects task context for selected task lines inside a quote', () => {
        const doc = '> - [ ] first\n> - [x] second';
        const state = createStateWithSelection(doc, 0, doc.length);
        const contexts = detectContextAtPosition(state, 0);
        const taskContext = getContext(contexts, 'task');

        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(2);
        expect(taskContext?.checkedCount).toBe(1);
        expect(taskContext?.uncheckedCount).toBe(1);
    });

    it('detects both code AND task for inline code inside a task', () => {
        const doc = '- [ ] Use `render` here';
        const pos = doc.indexOf('render');
        const state = createStateWithCursor(doc, pos);
        const contexts = detectContextAtPosition(state, pos);

        const codeContext = getContext(contexts, 'code');
        const taskContext = getContext(contexts, 'task');

        expect(codeContext).toBeDefined();
        expect(codeContext?.code).toBe('render');
        expect(taskContext).toBeDefined();
        expect(taskContext?.tasks).toHaveLength(1);
        expect(taskContext?.uncheckedCount).toBe(1);
    });

    describe('resolveViewerTasks', () => {
        const doc = ['### Heading', '', '- [x] first', '- [ ] second', '    - [x] nested', '- plain item'].join('\n');

        it('resolves viewer source lines to tasks without changing the selection', () => {
            const state = createStateWithCursor(doc, 0);

            const taskContext = resolveViewerTasks(state, [
                { line: 4, checked: true },
                { line: 2, checked: true },
                { line: 3, checked: false },
                { line: 2, checked: true },
            ]);

            expect(taskContext?.tasks.map((task) => task.lineText)).toEqual([
                '- [x] first',
                '- [ ] second',
                '    - [x] nested',
            ]);
            expect(taskContext?.checkedCount).toBe(2);
            expect(taskContext?.uncheckedCount).toBe(1);
            expect(state.selection.main.head).toBe(0);
        });

        it('returns null when a line is not a task', () => {
            const state = createStateWithCursor(doc, 0);

            expect(resolveViewerTasks(state, [{ line: 5, checked: false }])).toBeNull();
            expect(resolveViewerTasks(state, [{ line: 0, checked: false }])).toBeNull();
        });

        it('returns null when the viewer checkbox state no longer matches the source', () => {
            const state = createStateWithCursor(doc, 0);

            expect(
                resolveViewerTasks(state, [
                    { line: 2, checked: true },
                    { line: 3, checked: true },
                ])
            ).toBeNull();
        });

        it('returns null when a line is outside the document', () => {
            const state = createStateWithCursor(doc, 0);

            expect(resolveViewerTasks(state, [{ line: 6, checked: false }])).toBeNull();
        });

        it('does not treat task syntax inside a code block as a task', () => {
            const state = createStateWithCursor('```\n- [ ] not a task\n```', 0);

            expect(resolveViewerTasks(state, [{ line: 1, checked: false }])).toBeNull();
        });
    });
});
