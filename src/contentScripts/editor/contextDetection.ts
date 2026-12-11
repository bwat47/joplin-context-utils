import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNodeRef } from '@lezer/common';

import {
    LinkType,
    type CodeContext,
    type EditorContext,
    type FootnoteContext,
    type HeadingContext,
    type LinkContext,
    type LinkInfo,
    type LinkSelectionContext,
    type QuoteContext,
    type TaskContext,
    type TaskInfo,
} from '../../types';
import { TASK_CHECKBOX_PATTERN } from '../../utils/checkboxUtils';
import type { ViewerTask } from '../../viewerTasks';
import { getHeadingAtPosition } from './headingExtraction';
import {
    classifyEmailAutolink,
    classifyUrl,
    extractLinkLabel,
    extractReferenceLabel,
    extractUrl,
    findFootnoteDefinition,
    findReferenceDefinition,
    parseCodeBlock,
    parseImageTag,
    parseInlineCode,
} from './parsingUtils';
import { getQuoteAtPosition } from './quoteExtraction';

// Keep viewer context menus responsive when parsing a very large note.
const VIEWER_TASK_PARSE_TIMEOUT_MS = 200;

/**
 * Detects context at cursor position using CodeMirror 6 syntax tree
 * Can detect links, images, inline code, code blocks, or tasks
 * Returns an array of contexts to support multiple contexts at the same position
 * (e.g., inline code within a task list item)
 *
 * @param state - CodeMirror editor state
 * @param pos - Cursor position to check
 * @returns Array of EditorContext (may be empty)
 */
export function detectContextAtPosition(state: EditorState, pos: number): EditorContext[] {
    const taskContext = detectTasksInSelectionRanges(state);
    const selectionContexts = detectSelectionContexts(state, taskContext);
    if (selectionContexts) {
        return selectionContexts;
    }

    const contexts: EditorContext[] = [];

    // First, detect primary context (code, links, images) via syntax tree
    const primaryContext = detectPrimaryContext(state, pos);
    if (primaryContext) {
        contexts.push(primaryContext);
    }

    // Then, always check if we're on a task line
    // This allows showing both task AND primary context menu items
    if (taskContext) {
        contexts.push(taskContext);
    }

    // Always check if we're on a heading (secondary context)
    // This allows showing heading link options alongside e.g. inline code in a heading
    const headingContext = detectHeadingContext(state, pos);
    if (headingContext) {
        contexts.push(headingContext);
    }

    // Always check if we're in a block quote (secondary context)
    // This allows showing quote actions alongside e.g. inline code or links in a quote
    const quoteContext = detectQuoteContext(state, pos);
    if (quoteContext) {
        contexts.push(quoteContext);
    }

    return contexts;
}

/**
 * Detects batch contexts (tasks, external links) that apply across selection ranges.
 *
 * - Single cursor: returns null so normal cursor detection runs.
 * - Single non-empty selection: returns batch contexts if any were found,
 *   otherwise null so the selection's position still gets single-target
 *   contexts (e.g. Copy Code when selecting inside inline code).
 * - Multiple ranges (cursors, selections, or a mix): always returns only batch
 *   contexts, possibly empty. Single-target actions (Copy Code, Resource
 *   Properties, etc.) are ambiguous across several ranges, so they are never offered.
 *
 * @returns Batch contexts to use instead of cursor detection, or null to fall through
 */
function detectSelectionContexts(state: EditorState, taskContext: TaskContext | null): EditorContext[] | null {
    const { ranges } = state.selection;
    const hasMultipleRanges = ranges.length > 1;
    if (!hasMultipleRanges && ranges[0]?.empty !== false) {
        return null;
    }

    const linkSelection = detectLinksInSelection(state);
    if (!hasMultipleRanges && !linkSelection && !taskContext) {
        return null;
    }

    const selectionContexts: EditorContext[] = [];
    if (taskContext) {
        selectionContexts.push(taskContext);
    }
    if (linkSelection) {
        selectionContexts.push(linkSelection);
    }

    return selectionContexts;
}

/**
 * Detects heading context at the cursor position.
 * Returns a HeadingContext with the heading text and unique anchor if the
 * cursor is on a heading, null otherwise.
 *
 * @param state - CodeMirror editor state
 * @param pos - Cursor position
 */
function detectHeadingContext(state: EditorState, pos: number): HeadingContext | null {
    const heading = getHeadingAtPosition(state, pos);
    if (!heading) {
        return null;
    }

    const line = state.doc.lineAt(pos);
    return {
        contextType: 'heading',
        headingText: heading.text,
        headingAnchor: heading.anchor,
        from: line.from,
        to: line.to,
    };
}

/**
 * Detects block quote context at the cursor position.
 * Returns a QuoteContext with quote markers removed if the cursor is inside a
 * block quote, null otherwise.
 *
 * @param state - CodeMirror editor state
 * @param pos - Cursor position
 */
function detectQuoteContext(state: EditorState, pos: number): QuoteContext | null {
    const quote = getQuoteAtPosition(state, pos);
    if (!quote) {
        return null;
    }

    return {
        contextType: 'quote',
        quoteText: quote.text,
        from: quote.from,
        to: quote.to,
    };
}

/**
 * Detects primary context (code, links, images) via syntax tree traversal
 * Does NOT include task detection (that's handled separately)
 *
 * @param state - CodeMirror editor state
 * @param pos - Cursor position to check
 * @returns Primary context if found, null otherwise
 */
function detectPrimaryContext(state: EditorState, pos: number): LinkContext | CodeContext | FootnoteContext | null {
    const tree = syntaxTree(state);
    // Cast prevents narrowing to `null`; TS does not track the assignment inside the iterate callback
    let context = null as LinkContext | CodeContext | null;

    // Traverse syntax tree to find nodes at position
    tree.iterate({
        from: pos,
        to: pos,
        enter: (node) => {
            const detectedContext = detectContextForNode(state, node, pos);
            if (detectedContext) {
                context = detectedContext;
                return false;
            }
            return true;
        },
    });

    return context ?? detectFootnoteContext(state, pos);
}

/**
 * Maps supported syntax node types to their specialized context detectors.
 *
 * @param state - CodeMirror editor state
 * @param node - Syntax node at the cursor position
 * @returns Detected link or code context, null for unsupported nodes
 */
function detectContextForNode(state: EditorState, node: SyntaxNodeRef, pos: number): LinkContext | CodeContext | null {
    switch (node.type.name) {
        case 'InlineCode':
        case 'CodeText':
            return detectInlineCodeContext(state, node);
        case 'FencedCode':
        case 'CodeBlock':
            return detectCodeBlockContext(state, node);
        case 'Link':
            return detectLinkContext(state, node);
        case 'Image':
            return detectMarkdownImageContext(state, node);
        case 'URL':
        case 'Autolink':
            return detectUrlContext(state, node);
        case 'HTMLTag':
        case 'HTMLBlock':
            return detectHtmlImageContext(state, node, pos);
        default:
            return null;
    }
}

function detectInlineCodeContext(state: EditorState, node: SyntaxNodeRef): CodeContext | null {
    const codeText = state.doc.sliceString(node.from, node.to);
    const parsedCode = parseInlineCode(codeText);
    if (!parsedCode) {
        return null;
    }

    return {
        contextType: 'code',
        ...parsedCode,
        from: node.from,
        to: node.to,
    };
}

function detectCodeBlockContext(state: EditorState, node: SyntaxNodeRef): CodeContext | null {
    const parsedCode = parseCodeBlock(node.node, state);
    if (!parsedCode) {
        return null;
    }

    return {
        contextType: 'code',
        ...parsedCode,
        from: node.from,
        to: node.to,
    };
}

/**
 * Detects a direct or reference-style Markdown link from a Link syntax node.
 * Direct links retain both the URL range and full Markdown range so callers can
 * replace the complete link while preserving its optional title attribute.
 *
 * @param state - CodeMirror editor state
 * @param node - Link syntax node to inspect
 * @returns Link context if the URL can be classified, null otherwise
 */
function detectLinkContext(state: EditorState, node: SyntaxNodeRef): LinkContext | null {
    const extracted = extractUrl(node.node, state);
    if (extracted) {
        const classified = classifyUrl(extracted.url);
        if (classified) {
            const fullLinkText = state.doc.sliceString(node.from, node.to);
            return {
                contextType: 'link',
                ...classified,
                from: extracted.from,
                to: extracted.to,
                // Track full Markdown link range for replacement.
                markdownLinkFrom: node.from,
                markdownLinkTo: node.to,
                // Preserve optional title attribute.
                linkTitleToken: extracted.linkTitleToken,
                expectedText: fullLinkText,
                linkLabel: extractLinkLabel(node.node, state) ?? undefined,
            };
        }
    }

    let label = extractReferenceLabel(node.node, state);
    // Shortcut links have no LinkLabel child; collapsed links have a LinkLabel
    // whose literal value is "[]", so both forms fall back to the full node text.
    if (!label || label === '[]') {
        label = state.doc.sliceString(node.from, node.to).replace(/\[\]$/, '');
    }

    const refUrl = label ? findReferenceDefinition(state, label) : null;
    const classified = refUrl ? classifyUrl(refUrl) : null;
    if (!classified) {
        return null;
    }

    return {
        contextType: 'link',
        ...classified,
        from: node.from,
        to: node.to,
        isReferenceLink: true,
    };
}

function detectMarkdownImageContext(state: EditorState, node: SyntaxNodeRef): LinkContext | null {
    const extracted = extractUrl(node.node, state);
    const classified = extracted ? classifyUrl(extracted.url) : null;
    if (!classified) {
        return null;
    }

    return {
        contextType: 'link',
        ...classified,
        from: node.from,
        to: node.to,
        isImage: true,
        markdownLinkFrom: node.from,
        markdownLinkTo: node.to,
        expectedText: state.doc.sliceString(node.from, node.to),
        linkLabel: extractLinkLabel(node.node, state) ?? undefined,
    };
}

function detectUrlContext(state: EditorState, node: SyntaxNodeRef): LinkContext | null {
    // The URL child of an Autolink is handled by the parent so angle brackets stay in range.
    if (node.type.name === 'URL' && node.node.parent?.type.name === 'Autolink') {
        return null;
    }

    const urlText = state.doc.sliceString(node.from, node.to);
    const url = urlText.replace(/^<|>$/g, '');
    // Email autolinks (`<user@example.com>`) have no scheme. Bare addresses are URL
    // nodes under GFM and stay unclassified so they do not show email options.
    const classified = classifyUrl(url) ?? (node.type.name === 'Autolink' ? classifyEmailAutolink(url) : null);
    if (!classified) {
        return null;
    }

    return {
        contextType: 'link',
        ...classified,
        from: node.from,
        to: node.to,
        expectedText: urlText,
    };
}

function detectHtmlImageContext(state: EditorState, node: SyntaxNodeRef, pos: number): LinkContext | null {
    const htmlText = state.doc.sliceString(node.from, node.to);
    const parsedImage = parseImageTag(htmlText, pos - node.from);
    if (!parsedImage?.htmlImageRange || !parsedImage.linkLabel) {
        return null;
    }

    return {
        contextType: 'link',
        ...parsedImage,
        from: node.from + parsedImage.htmlImageRange.from,
        to: node.from + parsedImage.htmlImageRange.to,
        htmlImageRange: {
            from: node.from + parsedImage.htmlImageRange.from,
            to: node.from + parsedImage.htmlImageRange.to,
        },
        linkLabel: {
            ...parsedImage.linkLabel,
            from: node.from + parsedImage.linkLabel.from,
            to: node.from + parsedImage.linkLabel.to,
        },
        isImage: true,
    };
}

/**
 * Detects a footnote reference at the cursor using a current-line text scan.
 * CodeMirror's Markdown parser does not recognize footnote syntax, so this runs
 * only after syntax-tree detection and returns a context only for a defined label.
 *
 * @param state - CodeMirror editor state
 * @param pos - Cursor position to inspect
 * @returns Footnote context if a matching definition exists, null otherwise
 */
function detectFootnoteContext(state: EditorState, pos: number): FootnoteContext | null {
    const line = state.doc.lineAt(pos);
    const relativePos = pos - line.from;
    const footnoteRegex = /\[\^([^\]]+)\]/g;
    let match;

    while ((match = footnoteRegex.exec(line.text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        if (relativePos < start || relativePos > end) {
            continue;
        }

        // A successful match always includes the required label capture.
        const label = match[1]!;
        const targetPos = findFootnoteDefinition(state, label);
        if (targetPos === null) {
            continue;
        }

        return {
            contextType: 'footnote',
            label,
            targetPos,
            from: line.from + start,
            to: line.from + end,
        };
    }

    return null;
}

/**
 * Detects task context at the current line
 * This is separate from primary context detection to allow showing both
 * Uses syntax tree to verify we're in a Task node
 *
 * @param state - CodeMirror editor state
 * @param pos - Cursor position
 * @returns TaskInfo if on a task list line, null otherwise
 */
function detectTaskAtPosition(state: EditorState, pos: number): TaskInfo | null {
    const tree = syntaxTree(state);
    // Cast prevents narrowing to `false`; TS does not track the assignment inside the iterate callback
    let isInTaskList = false as boolean;

    // Check if cursor is within a Task node (GFM task list item)
    // This prevents false positives inside code blocks
    tree.iterate({
        from: pos,
        to: pos,
        enter: (node) => {
            if (node.name === 'Task') {
                isInTaskList = true;
                return false; // Stop iteration
            }
            return true;
        },
    });

    // Only check for checkbox pattern if we're in a task list item
    if (!isInTaskList) {
        return null;
    }

    const line = state.doc.lineAt(pos);
    const lineText = line.text;

    // Match task list checkbox: "  - [ ] Task" or "    * [x] Done"
    // (also matches checkboxes inside block quotes, e.g. "> - [ ] Task")
    const checkboxMatch = TASK_CHECKBOX_PATTERN.exec(lineText);
    if (!checkboxMatch) {
        return null;
    }

    const checked = checkboxMatch[2] === 'x';
    return {
        lineText,
        checked,
        from: line.from,
        to: line.to,
    };
}

/**
 * Detects task list checkboxes across all CodeMirror selection ranges.
 * Cursor ranges detect their current task line; non-empty ranges scan selected task lines.
 * Uses syntax tree to verify each line is in a Task node
 *
 * @param state - CodeMirror editor state
 * @returns TaskContext if tasks found, null otherwise
 */
function detectTasksInSelectionRanges(state: EditorState): TaskContext | null {
    const tasks = new Map<number, TaskInfo>();

    for (const range of state.selection.ranges) {
        const rangeTasks =
            range.from === range.to
                ? [detectTaskAtPosition(state, range.head)].filter((task): task is TaskInfo => task !== null)
                : collectTasksInRange(state, range.from, range.to);

        for (const task of rangeTasks) {
            tasks.set(task.from, task);
        }
    }

    const sortedTasks = [...tasks.values()].toSorted((a, b) => a.from - b.from);
    if (sortedTasks.length === 0) return null;

    return buildTaskContext(sortedTasks);
}

function collectTasksInRange(state: EditorState, from: number, to: number, tree = syntaxTree(state)): TaskInfo[] {
    const tasks: TaskInfo[] = [];
    const doc = state.doc;

    // OPTIMIZATION: Iterate the tree ONCE for this selected range
    tree.iterate({
        from: from,
        to: to,
        enter: (node) => {
            // Check for Task nodes (GFM task list items)
            if (node.name === 'Task') {
                const line = doc.lineAt(node.from);

                // Deduplicate: If multiple Task nodes appear on the same line, skip subsequent ones
                const lastTask = tasks[tasks.length - 1];
                if (lastTask && doc.lineAt(lastTask.from).number === line.number) return;

                const lineText = line.text;
                // Strict Regex: Matches "- [ ] " or "* [x] " (incl. inside block quotes)
                const checkboxMatch = TASK_CHECKBOX_PATTERN.exec(lineText);

                if (checkboxMatch) {
                    const checked = checkboxMatch[2] === 'x';
                    tasks.push({
                        lineText,
                        checked,
                        from: line.from,
                        to: line.to,
                    });
                }
                // Do NOT return false here, so we continue to traverse children (nested lists)
            }
        },
    });

    return tasks;
}

/**
 * Resolves tasks selected in the markdown viewer to tasks in the note source.
 *
 * Fails safe: returns null when any line is outside the document, is not a
 * task line, or has a different checkbox state than the viewer rendered (the
 * viewer is showing an older render of the note), or when the syntax tree
 * cannot be parsed in time.
 *
 * @param state - CodeMirror editor state
 * @param viewerTasks - Tasks reported by the viewer (0-based source lines)
 * @returns TaskContext for the viewer tasks, or null
 */
export function resolveViewerTasks(state: EditorState, viewerTasks: ViewerTask[]): TaskContext | null {
    const doc = state.doc;
    const lines = [...new Map(viewerTasks.map((task) => [task.line, task])).values()].toSorted(
        (a, b) => a.line - b.line
    );
    const lastLine = lines[lines.length - 1];
    if (!lastLine || lastLine.line >= doc.lines) return null;

    // The editor may not have parsed this part of a long note yet (e.g. viewer-only layout).
    const tree = ensureSyntaxTree(state, doc.line(lastLine.line + 1).to, VIEWER_TASK_PARSE_TIMEOUT_MS);
    if (!tree) return null;

    const tasks: TaskInfo[] = [];
    for (const viewerTask of lines) {
        const line = doc.line(viewerTask.line + 1);
        const task = collectTasksInRange(state, line.from, line.to, tree).find((found) => found.from === line.from);
        if (!task || task.checked !== viewerTask.checked) return null;
        tasks.push(task);
    }

    return buildTaskContext(tasks);
}

function buildTaskContext(tasks: TaskInfo[]): TaskContext {
    const checkedCount = tasks.filter((task) => task.checked).length;
    const uncheckedCount = tasks.length - checkedCount;

    return {
        contextType: 'task',
        tasks,
        checkedCount,
        uncheckedCount,
    };
}

/**
 * Detects external HTTP(S) links across all CodeMirror selection ranges
 * (both non-empty selections and cursor positions).
 * Only includes external URLs (not Joplin resources, emails, or anchors).
 * Excludes reference-style links since they can't be updated in place.
 *
 * @param state - CodeMirror editor state
 * @returns LinkSelectionContext if external links found, null otherwise
 */
function detectLinksInSelection(state: EditorState): LinkSelectionContext | null {
    const links: LinkInfo[] = [];
    const seenRanges = new Set<string>(); // Deduplicate by position across ranges

    for (const range of state.selection.ranges) {
        collectLinksInRange(state, range.from, range.to, links, seenRanges);
    }

    if (links.length === 0) return null;

    // Order links by document position (selection ranges may be out of order)
    const sortedLinks = links.toSorted((a, b) => a.from - b.from);

    return {
        contextType: 'linkSelection',
        links: sortedLinks,
        from: sortedLinks[0]!.from,
        to: Math.max(...sortedLinks.map((link) => link.to)),
    };
}

/**
 * Scans a single range for external link/URL/autolink nodes, appending any
 * matches to the shared `links` array. `seenRanges` deduplicates by absolute
 * position when multiple ranges touch the same link node.
 */
function collectLinksInRange(
    state: EditorState,
    from: number,
    to: number,
    links: LinkInfo[],
    seenRanges: Set<string>
): void {
    const tree = syntaxTree(state);

    tree.iterate({
        from: from,
        to: to,
        enter: (node) => {
            switch (node.type.name) {
                case 'Link': {
                    const link = buildMarkdownLink(state, node);
                    if (link) {
                        appendUniqueLink(link, links, seenRanges);
                    }
                    // Skip child URL nodes and reference-link labels.
                    return false;
                }
                case 'URL':
                case 'Autolink': {
                    const link = buildBareUrlLink(state, node);
                    if (link) {
                        appendUniqueLink(link, links, seenRanges);
                    }
                    // Continue traversal; nested autolink URL nodes are filtered by buildBareUrlLink.
                    return true;
                }
            }
            return true;
        },
    });
}

function buildMarkdownLink(state: EditorState, node: SyntaxNodeRef): LinkInfo | null {
    const extracted = extractUrl(node.node, state);
    if (!extracted) {
        return null;
    }

    const classified = classifyUrl(extracted.url);
    if (!classified || classified.type !== LinkType.ExternalUrl) {
        return null;
    }

    const fullLinkText = state.doc.sliceString(node.from, node.to);
    return {
        url: classified.url,
        type: classified.type,
        from: extracted.from,
        to: extracted.to,
        markdownLinkFrom: node.from,
        markdownLinkTo: node.to,
        linkTitleToken: extracted.linkTitleToken,
        expectedText: fullLinkText,
    };
}

function buildBareUrlLink(state: EditorState, node: SyntaxNodeRef): LinkInfo | null {
    const parentType = node.node.parent?.type.name;
    const isEmbedded = parentType === 'Image' || parentType === 'HTMLTag' || parentType === 'HTMLBlock';
    const isNestedAutolinkUrl = node.type.name === 'URL' && parentType === 'Autolink';
    if (isEmbedded || isNestedAutolinkUrl) {
        return null;
    }

    const urlText = state.doc.sliceString(node.from, node.to);
    const url = urlText.replace(/^<|>$/g, '');
    const classified = classifyUrl(url);
    if (!classified || classified.type !== LinkType.ExternalUrl) {
        return null;
    }

    return {
        url: classified.url,
        type: classified.type,
        from: node.from,
        to: node.to,
        expectedText: urlText,
    };
}

function appendUniqueLink(link: LinkInfo, links: LinkInfo[], seenRanges: Set<string>): void {
    const key = `${link.from}-${link.to}`;
    if (seenRanges.has(key)) {
        return;
    }

    seenRanges.add(key);
    links.push(link);
}
