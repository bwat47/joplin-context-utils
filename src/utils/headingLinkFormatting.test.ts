import { formatExternalHeadingLink, formatInternalHeadingLink } from './headingLinkFormatting';

describe('headingLinkFormatting', () => {
    describe('formatInternalHeadingLink', () => {
        it('formats an internal anchor link', () => {
            expect(formatInternalHeadingLink('Introduction', 'introduction')).toBe('[Introduction](#introduction)');
        });

        it('escapes markdown and HTML-sensitive characters in the link text', () => {
            expect(formatInternalHeadingLink('a [b] <c> & d \\e', 'anchor')).toBe(
                '[a \\[b\\] \\<c\\> \\& d \\\\e](#anchor)'
            );
        });
    });

    describe('formatExternalHeadingLink', () => {
        it('formats an external Joplin note link with heading anchor', () => {
            expect(formatExternalHeadingLink('Introduction', 'My Note', 'abc123', 'introduction')).toBe(
                '[Introduction @ My Note](:/abc123#introduction)'
            );
        });

        it('escapes both heading text and note title', () => {
            expect(formatExternalHeadingLink('A [x] & \\y', 'Note <b>', 'id1', 'a-x')).toBe(
                '[A \\[x\\] \\& \\\\y @ Note \\<b\\>](:/id1#a-x)'
            );
        });
    });
});
