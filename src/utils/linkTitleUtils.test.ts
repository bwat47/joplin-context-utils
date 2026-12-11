import { vi } from 'vitest';

import { getDefaultSettings } from '../settings';
import { LinkType } from '../types';
import {
    buildTitleAttributeToken,
    escapeMarkdownLinkText,
    fetchLinkTitle,
    getFetchLinkTitlesMenuLabel,
    isFetchableLink,
} from './linkTitleUtils';

const mockFetch = vi.fn();
const DEFAULT_JIRA_RULES = getDefaultSettings().linkTitleRules;

function createJsonResponse(ok: boolean, data: unknown): Response {
    return {
        ok,
        json: vi.fn().mockResolvedValue(data),
    } as unknown as Response;
}

function createTextResponse(ok: boolean, html: string): Response {
    return {
        ok,
        text: vi.fn().mockResolvedValue(html),
    } as unknown as Response;
}

describe('linkTitleUtils', () => {
    beforeEach(() => {
        mockFetch.mockReset();
        global.fetch = mockFetch;
    });

    describe('escapeMarkdownLinkText', () => {
        it('escapes pipes used in markdown tables', () => {
            expect(escapeMarkdownLinkText('Docs | API')).toBe('Docs \\| API');
        });

        it('escapes backslashes so literal backslashes survive markdown parsing', () => {
            expect(escapeMarkdownLinkText('Path\\To\\Docs')).toBe('Path\\\\To\\\\Docs');
        });
    });

    describe('buildTitleAttributeToken', () => {
        it('preserves double-quoted delimiter and escapes quotes', () => {
            expect(buildTitleAttributeToken('"Old"', 'New "Title"')).toBe('"New \\"Title\\""');
        });

        it('escapes backslashes for double-quoted titles', () => {
            expect(buildTitleAttributeToken('"Old"', 'Path\\To\\File')).toBe('"Path\\\\To\\\\File"');
        });

        it('preserves single-quoted delimiter and escapes single quotes', () => {
            expect(buildTitleAttributeToken("'Old'", "O'Hara")).toBe("'O\\'Hara'");
        });

        it('escapes backslashes for single-quoted titles', () => {
            expect(buildTitleAttributeToken("'Old'", 'Path\\To\\File')).toBe("'Path\\\\To\\\\File'");
        });

        it('preserves parenthesized delimiter and escapes closing parentheses', () => {
            expect(buildTitleAttributeToken('(Old)', 'Title)Here')).toBe('(Title\\)Here)');
        });

        it('escapes backslashes for parenthesized titles', () => {
            expect(buildTitleAttributeToken('(Old)', 'Path\\To\\File')).toBe('(Path\\\\To\\\\File)');
        });
    });

    describe('fetchLinkTitle', () => {
        it('uses linkpreview.net when an API key is present and sanitizes the title', async () => {
            mockFetch.mockResolvedValueOnce(createJsonResponse(true, { title: 'Docs [API]\nGuide\r\n  Home' }));

            const result = await fetchLinkTitle('https://example.com/docs', {
                linkPreviewApiKey: 'test-key',
            });

            expect(result).toEqual({ title: 'Docs API Guide Home', isFallback: false });
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch).toHaveBeenCalledWith(
                'https://api.linkpreview.net/?q=https%3A%2F%2Fexample.com%2Fdocs',
                expect.objectContaining({
                    headers: {
                        'X-Linkpreview-Api-Key': 'test-key',
                    },
                })
            );
        });

        it('falls back to direct HTML fetch when linkpreview.net returns an HTTP error', async () => {
            mockFetch
                .mockResolvedValueOnce(createJsonResponse(false, { error: 'bad key' }))
                .mockResolvedValueOnce(
                    createTextResponse(true, '<html><head><title>Example Title</title></head></html>')
                );

            const result = await fetchLinkTitle('https://example.com/docs', {
                linkPreviewApiKey: 'test-key',
            });

            expect(result).toEqual({ title: 'Example Title', isFallback: false });
            expect(mockFetch).toHaveBeenCalledTimes(2);
            expect(mockFetch).toHaveBeenNthCalledWith(
                2,
                'https://example.com/docs',
                expect.objectContaining({
                    headers: { 'User-Agent': 'Mozilla/5.0' },
                    redirect: 'follow',
                })
            );
        });

        it('falls back to direct HTML fetch when linkpreview.net returns a blank title', async () => {
            mockFetch
                .mockResolvedValueOnce(createJsonResponse(true, { title: '   ' }))
                .mockResolvedValueOnce(
                    createTextResponse(true, '<html><head><title>Fallback Title</title></head><body></body></html>')
                );

            const result = await fetchLinkTitle('https://example.com/docs', {
                linkPreviewApiKey: 'test-key',
            });

            expect(result).toEqual({ title: 'Fallback Title', isFallback: false });
            expect(mockFetch).toHaveBeenCalledTimes(2);
        });

        it('falls back to the domain without www when both provider and direct fetch fail', async () => {
            mockFetch
                .mockRejectedValueOnce(new Error('provider failed'))
                .mockRejectedValueOnce(new Error('direct failed'));

            const result = await fetchLinkTitle('https://www.example.com/docs', {
                linkPreviewApiKey: 'test-key',
            });

            expect(result).toEqual({ title: 'example.com', isFallback: true });
            expect(mockFetch).toHaveBeenCalledTimes(2);
        });

        it('skips linkpreview.net when the API key is blank', async () => {
            mockFetch.mockResolvedValueOnce(
                createTextResponse(true, '<html><head><title>Direct Title</title></head><body></body></html>')
            );

            const result = await fetchLinkTitle('https://example.com/docs', {
                linkPreviewApiKey: '   ',
            });

            expect(result).toEqual({ title: 'Direct Title', isFallback: false });
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch).toHaveBeenCalledWith(
                'https://example.com/docs',
                expect.objectContaining({
                    headers: { 'User-Agent': 'Mozilla/5.0' },
                    redirect: 'follow',
                })
            );
        });

        it.each([
            'https://team.atlassian.net/browse/PROJ-123',
            'https://team.atlassian.net/jira/browse/PROJ-123',
            'https://team.atlassian.net/issues/PROJ-123',
            'https://team.atlassian.net/jira/issues/PROJ-123',
            'https://team.atlassian.net/issues?selectedIssue=PROJ-123',
            'https://team.atlassian.net/jira/software/projects/PROJ/boards/1?selectedIssue=PROJ-123',
        ])('applies the seeded Jira rule ahead of provider lookup for %s', async (url) => {
            const result = await fetchLinkTitle(url, {
                linkPreviewApiKey: 'test-key',
                linkTitleRules: DEFAULT_JIRA_RULES,
            });

            expect(result).toEqual({ title: 'PROJ-123', isFallback: false });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('does not apply the Jira rule when atlassian.net only appears in a query param of another host', async () => {
            mockFetch.mockResolvedValueOnce(
                createTextResponse(true, '<html><head><title>Direct Title</title></head><body></body></html>')
            );

            const result = await fetchLinkTitle('https://example.com/?redirect=team.atlassian.net/browse/PROJ-123', {
                linkTitleRules: DEFAULT_JIRA_RULES,
            });

            expect(result).toEqual({ title: 'Direct Title', isFallback: false });
            expect(mockFetch).toHaveBeenCalledTimes(1);
        });

        it('applies a custom query-param rule ahead of any fetch', async () => {
            const rules = JSON.stringify([
                { pattern: '^https?://helpdesk\\.example\\.com/.*[?&]track=([^&#]+)', title: '$1', flags: 'i' },
            ]);

            const result = await fetchLinkTitle('https://helpdesk.example.com/ticket.php?track=7QF-MZP-9KD2', {
                linkTitleRules: rules,
            });

            expect(result).toEqual({ title: '7QF-MZP-9KD2', isFallback: false });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('substitutes numbered capture groups and the whole match in custom rules', async () => {
            const groupRules = JSON.stringify([{ pattern: 'id=(\\d+)-(\\w+)', title: '$2 ($1)' }]);
            await expect(fetchLinkTitle('https://x.com/?id=42-abc', { linkTitleRules: groupRules })).resolves.toEqual({
                title: 'abc (42)',
                isFallback: false,
            });

            const wholeMatchRules = JSON.stringify([{ pattern: 'PROJ-\\d+', title: '$&' }]);
            await expect(fetchLinkTitle('https://x.com/PROJ-7', { linkTitleRules: wholeMatchRules })).resolves.toEqual({
                title: 'PROJ-7',
                isFallback: false,
            });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('uses the first matching rule in declaration order', async () => {
            const rules = JSON.stringify([
                { pattern: 'example\\.com', title: 'first' },
                { pattern: 'example', title: 'second' },
            ]);

            await expect(fetchLinkTitle('https://example.com', { linkTitleRules: rules })).resolves.toEqual({
                title: 'first',
                isFallback: false,
            });
        });

        it('skips a rule whose template resolves to an empty title', async () => {
            const rules = JSON.stringify([
                { pattern: 'example\\.com(/empty)?', title: '$1' },
                { pattern: 'example', title: 'fallback' },
            ]);

            await expect(fetchLinkTitle('https://example.com', { linkTitleRules: rules })).resolves.toEqual({
                title: 'fallback',
                isFallback: false,
            });
        });

        it('matches consistently across URLs for a cached rule with the g flag', async () => {
            const rules = JSON.stringify([{ pattern: 'id=(\\d+)', title: '$1', flags: 'g' }]);

            await expect(fetchLinkTitle('https://x.com/?id=1', { linkTitleRules: rules })).resolves.toEqual({
                title: '1',
                isFallback: false,
            });
            await expect(fetchLinkTitle('https://x.com/?id=2', { linkTitleRules: rules })).resolves.toEqual({
                title: '2',
                isFallback: false,
            });
            await expect(fetchLinkTitle('https://x.com/?id=3', { linkTitleRules: rules })).resolves.toEqual({
                title: '3',
                isFallback: false,
            });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('skips malformed rule entries and invalid regexes while keeping valid ones', async () => {
            const rules = JSON.stringify([
                { pattern: 123, title: 'bad pattern type' },
                { title: 'missing pattern' },
                { pattern: '(', title: 'broken regex' },
                { pattern: 'example', title: 'ok' },
            ]);

            await expect(fetchLinkTitle('https://example.com', { linkTitleRules: rules })).resolves.toEqual({
                title: 'ok',
                isFallback: false,
            });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('falls through to fetching when no rule matches', async () => {
            mockFetch.mockResolvedValueOnce(
                createTextResponse(true, '<html><head><title>Direct Title</title></head><body></body></html>')
            );

            const result = await fetchLinkTitle('https://example.com/docs', {
                linkTitleRules: DEFAULT_JIRA_RULES,
            });

            expect(result).toEqual({ title: 'Direct Title', isFallback: false });
            expect(mockFetch).toHaveBeenCalledTimes(1);
        });

        it.each(['', '   ', 'not json', '{"pattern":"x","title":"y"}'])(
            'ignores invalid or blank rule config %j and proceeds with fetching',
            async (linkTitleRules) => {
                mockFetch.mockResolvedValueOnce(
                    createTextResponse(true, '<html><head><title>Direct Title</title></head><body></body></html>')
                );

                const result = await fetchLinkTitle('https://example.com/docs', { linkTitleRules });

                expect(result).toEqual({ title: 'Direct Title', isFallback: false });
                expect(mockFetch).toHaveBeenCalledTimes(1);
            }
        );
    });

    describe('isFetchableLink', () => {
        const fetchable = {
            type: LinkType.ExternalUrl,
            expectedText: 'https://example.com',
        };

        it('accepts an external URL with expectedText', () => {
            expect(isFetchableLink(fetchable)).toBe(true);
        });

        it('rejects image embeds', () => {
            expect(isFetchableLink({ ...fetchable, isImage: true })).toBe(false);
        });

        it('rejects reference-style links', () => {
            expect(isFetchableLink({ ...fetchable, isReferenceLink: true })).toBe(false);
        });

        it('rejects non-external link types', () => {
            expect(isFetchableLink({ ...fetchable, type: LinkType.JoplinResource })).toBe(false);
        });

        it('rejects links without expectedText (cannot be replaced in place)', () => {
            expect(isFetchableLink({ type: LinkType.ExternalUrl })).toBe(false);
            expect(isFetchableLink({ type: LinkType.ExternalUrl, expectedText: '' })).toBe(false);
        });
    });

    describe('getFetchLinkTitlesMenuLabel', () => {
        it('uses the singular label for one link', () => {
            expect(getFetchLinkTitlesMenuLabel(1)).toBe('Fetch Link Title');
        });

        it('uses the counted plural label otherwise', () => {
            expect(getFetchLinkTitlesMenuLabel(0)).toBe('Fetch Link Titles (0)');
            expect(getFetchLinkTitlesMenuLabel(3)).toBe('Fetch Link Titles (3)');
        });
    });
});
