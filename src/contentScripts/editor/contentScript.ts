import { EditorSelection, type FacetReader } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

import type { CodeMirrorControl, ContentScriptContext, MarkdownEditorContentScriptModule } from 'api/types';
import { logger } from '../../logger';
import {
    GET_CONTENT_SCRIPT_SETTINGS_MESSAGE,
    type ContentScriptMessage,
    type ContentScriptSettings,
    type TextReplacement,
    type TextReplacementGuard,
} from '../../types';
import { isViewerTaskList } from '../../viewerTasks';
import { detectContextAtPosition, resolveViewerTasks } from './contextDetection';
import { createPasteCleanupExtension } from './pasteCleanup';

/**
 * Command name for getting context at cursor
 */
export const GET_CONTEXT_AT_CURSOR_COMMAND = 'contextUtils-getContextAtCursor';
export const IS_EDITOR_CONTEXT_MENU_ORIGIN_COMMAND = 'contextUtils-isEditorContextMenuOrigin';

/**
 * Command name for resolving tasks selected in the markdown viewer to a task context
 */
export const RESOLVE_VIEWER_TASKS_COMMAND = 'contextUtils-resolveViewerTasks';

// Time window to consider context menu events as originating from the editor, in milliseconds
const EDITOR_CONTEXT_MENU_EVENT_GRACE_MS = 400;
/**
 * Command name for atomically replacing one or more ranges of text in the editor
 */
export const BATCH_REPLACE_COMMAND = 'contextUtils-batchReplace';

/**
 * Command name for scrolling editor to specified position
 */
export const SCROLL_TO_POSITION_COMMAND = 'contextUtils-scrollToPosition';

/**
 * Validates that a range has valid finite numbers with `from <= to`
 * @returns true if valid, false otherwise (logs error on failure)
 */
function validateRange(from: number, to: number, context: string): boolean {
    if (typeof from !== 'number' || typeof to !== 'number' || !Number.isFinite(from) || !Number.isFinite(to)) {
        logger.error(`${context}: from and to must be finite numbers`);
        return false;
    }
    if (from > to) {
        logger.error(`${context}: from must be <= to`);
        return false;
    }
    return true;
}

/**
 * Maps a document position through a set of replacements so it lands in the
 * equivalent spot after the changes are applied.
 *
 * Unlike CodeMirror's default change mapping (which collapses any position that
 * falls inside a replaced range to the range boundary), this preserves the
 * position's relative offset within its replaced range by default. Replacements
 * can opt into expanding selection endpoints at their right boundary, which
 * keeps selected links fully selected when title fetching makes them longer.
 *
 * @param pos - Position in the original document
 * @param sorted - Replacements sorted ascending by `from` (must not overlap)
 */
export function mapPositionThroughReplacements(pos: number, sorted: TextReplacement[]): number {
    let delta = 0;
    for (const r of sorted) {
        if (pos < r.from) {
            // Position precedes this (and every subsequent) replacement.
            break;
        }
        if (pos <= r.to) {
            if (pos === r.to && r.selectionBehavior === 'expand') {
                return r.from + delta + r.text.length;
            }

            // Position is inside this replaced range: keep its relative offset,
            // clamped to the new text length.
            const offset = Math.min(pos - r.from, r.text.length);
            return r.from + delta + offset;
        }
        // Position is past this replacement: accumulate its net length change.
        delta += r.text.length - (r.to - r.from);
    }
    return pos + delta;
}

/**
 * Content script entry point
 */
export default (context: ContentScriptContext): MarkdownEditorContentScriptModule => {
    return {
        plugin: (editorControl: CodeMirrorControl) => {
            // Check CM6 availability
            if (!editorControl.cm6) {
                logger.warn('CodeMirror 6 not available');
                return;
            }

            const view: EditorView = editorControl.editor as EditorView;
            const noteIdFacet = editorControl.joplinExtensions.noteIdFacet as FacetReader<string>;
            let lastEditorContextMenuAt = 0;
            let editorContextMenuOriginPending = false;

            // Track right-clicks in the editor so menu construction can ignore viewer-origin events.
            view.dom.addEventListener(
                'contextmenu',
                () => {
                    lastEditorContextMenuAt = Date.now();
                    editorContextMenuOriginPending = true;
                },
                true
            );

            // Settings are fetched once on load. Joplin reloads the editor (and this content script)
            // after the Options screen closes, so changed settings are picked up then.
            let cleanUpListPaste = false;
            const loadSettings = async (): Promise<void> => {
                try {
                    const message: ContentScriptMessage = { type: GET_CONTENT_SCRIPT_SETTINGS_MESSAGE };
                    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Joplin's content script API, not window.postMessage
                    const settings = (await context.postMessage(message)) as ContentScriptSettings | undefined;
                    cleanUpListPaste = settings?.cleanUpListPaste === true;
                } catch (error) {
                    logger.warn('Failed to fetch content script settings:', error);
                }
            };
            void loadSettings();

            editorControl.addExtension(createPasteCleanupExtension(() => cleanUpListPaste));

            // Register command to get context at cursor (pull architecture)
            // This is called on-demand when the context menu opens
            editorControl.registerCommand(GET_CONTEXT_AT_CURSOR_COMMAND, () => {
                const pos = view.state.selection.main.head;
                const contexts = detectContextAtPosition(view.state, pos);
                const noteId = view.state.facet(noteIdFacet);
                for (const item of contexts) {
                    if (item.contextType === 'link') item.noteId = noteId;
                }
                logger.debug('Context detected at cursor:', contexts);
                return contexts;
            });

            editorControl.registerCommand(IS_EDITOR_CONTEXT_MENU_ORIGIN_COMMAND, () => {
                const isEditorOrigin =
                    editorContextMenuOriginPending &&
                    Date.now() - lastEditorContextMenuAt <= EDITOR_CONTEXT_MENU_EVENT_GRACE_MS;

                // Consume origin marker so each editor contextmenu event can only authorize one menu invocation.
                if (editorContextMenuOriginPending) {
                    editorContextMenuOriginPending = false;
                }

                return isEditorOrigin;
            });

            // Resolve viewer-selected task lines without changing the editor selection
            editorControl.registerCommand(RESOLVE_VIEWER_TASKS_COMMAND, (viewerTasks: unknown) => {
                if (!isViewerTaskList(viewerTasks)) {
                    logger.warn('resolveViewerTasks: invalid viewer tasks', viewerTasks);
                    return null;
                }
                const taskContext = resolveViewerTasks(view.state, viewerTasks);
                logger.debug('Viewer tasks resolved:', taskContext);
                return taskContext;
            });

            // Register command to batch replace multiple ranges
            // Used for atomic multi-range text replacement operations
            editorControl.registerCommand(
                BATCH_REPLACE_COMMAND,
                (replacements: TextReplacement[], guard?: TextReplacementGuard) => {
                    // Check the note and complete link in the same synchronous call as the edit.
                    if (
                        guard &&
                        (!guard.noteId ||
                            view.state.facet(noteIdFacet) !== guard.noteId ||
                            !validateRange(guard.from, guard.to, 'batchReplace guard') ||
                            view.state.doc.sliceString(guard.from, guard.to) !== guard.expectedText)
                    ) {
                        logger.warn('Batch replace aborted: note or surrounding text changed');
                        return false;
                    }
                    // Validate all ranges before proceeding
                    for (const r of replacements) {
                        if (!validateRange(r.from, r.to, 'batchReplace')) {
                            return false;
                        }
                    }

                    // Safety Check: Verify all texts match expectation before applying ANY changes
                    for (const r of replacements) {
                        if (r.expectedText !== undefined) {
                            const currentText = view.state.doc.sliceString(r.from, r.to);
                            if (currentText !== r.expectedText) {
                                logger.warn(
                                    `Batch replace aborted: mismatch at ${r.from}`,
                                    '\nExpected:',
                                    r.expectedText,
                                    '\nFound:',
                                    currentText
                                );
                                return false; // Abort entire transaction if document changed
                            }
                        }
                    }

                    const changes = replacements.map((r) => ({
                        from: r.from,
                        to: r.to,
                        insert: r.text,
                    }));

                    // Remap the existing selection through the replacements so a
                    // partial selection / caret on a rewritten line is preserved
                    // instead of being collapsed to the line boundary.
                    const sorted = replacements.toSorted((a, b) => a.from - b.from);
                    const previousSelection = view.state.selection;
                    const mappedSelection = EditorSelection.create(
                        previousSelection.ranges.map((range) =>
                            EditorSelection.range(
                                mapPositionThroughReplacements(range.anchor, sorted),
                                mapPositionThroughReplacements(range.head, sorted)
                            )
                        ),
                        previousSelection.mainIndex
                    );

                    try {
                        // ATOMICITY: All changes applied in one transaction
                        // CodeMirror automatically handles the offset shifting
                        view.dispatch({ changes, selection: mappedSelection });
                        logger.debug(`Batch replaced ${changes.length} ranges`);
                        return true;
                    } catch (error) {
                        logger.error('batchReplace: failed to replace text:', error);
                        return false;
                    }
                }
            );

            // Register command to scroll to a specific position
            editorControl.registerCommand(SCROLL_TO_POSITION_COMMAND, (pos: number) => {
                if (typeof pos !== 'number' || !Number.isFinite(pos)) {
                    logger.error('scrollToPosition: pos must be a finite number');
                    return;
                }

                const scrollEffect = EditorView.scrollIntoView(pos, { y: 'nearest' });

                // Initial scroll
                view.dispatch({
                    effects: scrollEffect,
                    selection: { anchor: pos, head: pos },
                });
                view.focus();

                // Retry scroll after a short delay to ensure it settles
                // This is needed because CodeMirror's scrollIntoView can be unreliable
                // especially when images are being rendered in the editor
                setTimeout(() => {
                    view.dispatch({
                        effects: scrollEffect,
                    });
                }, 100);

                logger.debug('Scrolled to position:', pos);
            });
        },
    };
};
