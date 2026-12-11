/**
 * Joplin settings registration for Context Utils plugin.
 *
 * Integrates plugin configuration into Joplin's preferences UI, allowing
 * users to customize plugin behavior through `Settings > Context Utils`.
 *
 * Settings are read fresh from Joplin at each entry point (no cache), so they are never stale.
 */

import joplin from 'api';
import { SettingItemType, type SettingItem } from 'api/types';

const SECTION_ID = 'contextUtils';
type SettingConfigEntry<T extends string | boolean> = {
    key: string;
    defaultValue: T;
    type: SettingItemType;
    label: string;
    description: string;
    secure?: boolean;
    isEnum?: boolean;
    options?: Record<string, string>;
};

const SETTINGS_CONFIG = {
    showToastMessages: {
        key: `${SECTION_ID}.showToastMessages`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show toast notifications',
        description: 'Display brief notification messages for plugin actions (e.g., "Copied to clipboard")',
    },
    showOpenLink: {
        key: `${SECTION_ID}.showOpenLink`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Open Link" in context menu',
        description: 'Display option to open external URLs in browser or open email links in your default mail app',
    },
    showFetchLinkTitle: {
        key: `${SECTION_ID}.showFetchLinkTitle`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Fetch Link Title" in context menu',
        description: 'Display option to fetch and insert the title of HTTP(S) links',
    },
    linkPreviewApiKey: {
        key: `${SECTION_ID}.linkPreviewApiKey`,
        defaultValue: '',
        type: SettingItemType.String,
        secure: true,
        label: 'linkpreview.net API key',
        description: 'Optional. If set, linkpreview.net is tried first when fetching link titles.',
    },
    linkTitleRules: {
        key: `${SECTION_ID}.linkTitleRules`,
        defaultValue:
            '[{"pattern":"^https?://(?:[a-z0-9-]+\\\\.)*atlassian\\\\.net/(?:jira/)?(?:browse|issues)/([A-Z][A-Z0-9]+-\\\\d+)","title":"$1","flags":"i"},{"pattern":"^https?://(?:[a-z0-9-]+\\\\.)*atlassian\\\\.net/.*[?&]selectedIssue=([A-Za-z][A-Za-z0-9]+-\\\\d+)","title":"$1","flags":"i"}]',
        type: SettingItemType.String,
        label: 'Custom link title rules (JSON)',
        description:
            'JSON array of {pattern, title, flags?} rules. When a rule\'s regex matches a link URL, "Fetch Link Title" uses its title template ($1..$9 capture groups, $& whole match) instead of fetching the page. The default rule handles Jira issue links. See the README for details.',
    },
    showOpenAllLinksInSelection: {
        key: `${SECTION_ID}.showOpenAllLinksInSelection`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Open All Links" in context menu',
        description: 'Display option to open all HTTP(S) links found in the current selection',
    },
    showAddExternalLink: {
        key: `${SECTION_ID}.showAddExternalLink`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Add External Link" in context menu',
        description: 'Display option to insert a hyperlink at the cursor',
    },
    showAddLinkToNote: {
        key: `${SECTION_ID}.showAddLinkToNote`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Add Link to Note" in context menu',
        description: 'Display option to link to another note at the cursor',
    },
    showCopyPath: {
        key: `${SECTION_ID}.showCopyPath`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Copy URL/Email" in context menu',
        description: 'Display option to copy URL or email address to clipboard',
    },
    showCopyCode: {
        key: `${SECTION_ID}.showCopyCode`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Copy Code" in context menu',
        description: 'Display option to copy code from inline code or code blocks to clipboard',
    },
    showCopyHeadingLink: {
        key: `${SECTION_ID}.showCopyHeadingLink`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Copy Heading Link" in context menu',
        description:
            'Display options to copy a markdown link to the heading at the cursor (internal anchor or external note link)',
    },
    showCopyQuote: {
        key: `${SECTION_ID}.showCopyQuote`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Copy Quote" in context menu',
        description: 'Display option to copy block quote contents without quote markers',
    },
    defaultHeadingCopyMode: {
        key: `${SECTION_ID}.defaultHeadingCopyMode`,
        defaultValue: 'internal',
        type: SettingItemType.String,
        label: 'Default heading copy mode',
        description: 'Choose which heading link format Contextual Copy uses when the cursor is on a heading',
        isEnum: true,
        options: {
            internal: 'Internal anchor link',
            external: 'External note link',
        },
    },
    showToggleTask: {
        key: `${SECTION_ID}.showToggleTask`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show task toggle options in context menu',
        description: 'Display options to check/uncheck task list checkboxes ([ ] ↔ [x])',
    },
    showGoToFootnote: {
        key: `${SECTION_ID}.showGoToFootnote`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Go to Footnote" in context menu',
        description: 'Display option to navigate to footnote definitions',
    },
    showGoToHeading: {
        key: `${SECTION_ID}.showGoToHeading`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Go to Heading" in context menu',
        description: 'Display option to navigate to headings via internal anchor links (#heading)',
    },
    showPinToTabs: {
        key: `${SECTION_ID}.showPinToTabs`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Open Note as Pinned Tab" in context menu',
        description: 'Display option to open notes as a pinned tab (requires Note Tabs plugin)',
    },
    showResourceProperties: {
        key: `${SECTION_ID}.showResourceProperties`,
        defaultValue: true,
        type: SettingItemType.Bool,
        label: 'Show "Resource Properties" in context menu',
        description:
            "Display option to view a resource's (attachment's) properties and rename it, optionally updating the link text in the current note",
    },
    cleanUpListPaste: {
        key: `${SECTION_ID}.cleanUpListPaste`,
        defaultValue: false,
        type: SettingItemType.Bool,
        label: 'Clean up pasted list items',
        description:
            'When pasting onto a line that already starts with a list marker (e.g. "- " or "- [ ] "), remove the list marker from the start of the pasted text, re-indent the remaining pasted lines to match that line, and convert pasted items to its list type (bullet or numbered; bulleted task items are not numbered). When pasting an ordered list onto an ordered list item, renumber the items that follow',
    },
} as const satisfies Record<string, SettingConfigEntry<string | boolean>>;

type WidenSettingValue<T extends string | boolean> = T extends boolean ? boolean : T extends string ? string : never;
type SettingKey = keyof typeof SETTINGS_CONFIG;

export type Settings = {
    -readonly [K in SettingKey]: WidenSettingValue<(typeof SETTINGS_CONFIG)[K]['defaultValue']>;
};

// fallow-ignore-next-line test-only-export -- Shared test fixture factory for default settings
export function getDefaultSettings(): Settings {
    return Object.fromEntries(
        Object.entries(SETTINGS_CONFIG).map(([key, config]) => [key, config.defaultValue])
    ) as Settings;
}

/**
 * Reads all plugin settings from Joplin.
 *
 * Call once at an entry point (menu filter, command) and pass the snapshot down.
 * Uses `values()` rather than repeated `value()` calls: each `value()` is a
 * separate IPC round-trip, so a single batched read is significantly faster.
 */
export async function getSettings(): Promise<Settings> {
    const settings = getDefaultSettings();
    const keys = Object.keys(SETTINGS_CONFIG) as SettingKey[];
    const values = await joplin.settings.values(keys.map((key) => SETTINGS_CONFIG[key].key));
    for (const key of keys) {
        setSettingValue(settings, key, values[SETTINGS_CONFIG[key].key]);
    }
    return settings;
}

/**
 * Reads a single plugin setting from Joplin.
 */
export async function getSetting<K extends SettingKey>(key: K): Promise<Settings[K]> {
    const value: unknown = await joplin.settings.value(SETTINGS_CONFIG[key].key);
    // Joplin returns undefined for unknown keys; fall back to the registered default.
    return (value === undefined ? SETTINGS_CONFIG[key].defaultValue : value) as Settings[K];
}

function setSettingValue(settings: Settings, key: SettingKey, value: unknown): void {
    // Joplin omits unknown keys from values(); keep the registered default in that case.
    if (value === undefined) return;
    (settings as Record<SettingKey, unknown>)[key] = value;
}

export async function registerSettings(): Promise<void> {
    await joplin.settings.registerSection(SECTION_ID, {
        label: 'Context Utils',
        iconName: 'fas fa-mouse-pointer',
    });

    const settingsSpec: Record<string, SettingItem> = {};
    for (const config of Object.values(SETTINGS_CONFIG)) {
        settingsSpec[config.key] = {
            value: config.defaultValue,
            type: config.type,
            section: SECTION_ID,
            public: true,
            label: config.label,
            description: config.description,
            secure: 'secure' in config ? config.secure : undefined,
            isEnum: 'isEnum' in config ? config.isEnum : undefined,
            options: 'options' in config ? config.options : undefined,
        };
    }

    await joplin.settings.registerSettings(settingsSpec);
}
