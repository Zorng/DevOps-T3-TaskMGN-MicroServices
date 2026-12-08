// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = __dirname;
const read = (name: string) => readFileSync(join(dir, name), 'utf8');
const tokens = read('tokens.css');

const colors = new Map<string, string>();
for (const [, name, value] of tokens.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    colors.set(name!, value!);
}

function luminance(hex: string): number {
    const channels = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function ratio(foreground: string, background: string): number {
    const a = luminance(colors.get(foreground)!);
    const b = luminance(colors.get(background)!);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// WCAG 2.x AA: 4.5:1 for normal text, 3:1 for the edges of controls and focus indicators.
const TEXT = 4.5;
const GRAPHIC = 3;
const pairs: [string, string, number][] = [
    // Text on the page surfaces
    ['color-text', 'color-bg', TEXT],
    ['color-text', 'color-surface', TEXT],
    ['color-text', 'color-surface-muted', TEXT],
    ['color-text', 'color-column-bg', TEXT],
    ['color-text', 'color-unread-bg', TEXT],
    ['color-text-muted', 'color-bg', TEXT],
    ['color-text-muted', 'color-surface', TEXT],
    ['color-text-muted', 'color-surface-muted', TEXT],
    ['color-text-muted', 'color-column-bg', TEXT],
    ['color-text-muted', 'color-unread-bg', TEXT],
    // Inputs: typed text and placeholders
    ['color-text', 'color-input-bg', TEXT],
    ['color-placeholder', 'color-input-bg', TEXT],
    ['color-placeholder', 'color-surface', TEXT],
    ['color-border-strong', 'color-input-bg', GRAPHIC],
    ['color-focus', 'color-input-bg', GRAPHIC],
    // Links
    ['color-link', 'color-bg', TEXT],
    ['color-link', 'color-surface', TEXT],
    ['color-link', 'color-surface-muted', TEXT],
    ['color-link', 'color-column-bg', TEXT],
    ['color-link', 'color-unread-bg', TEXT],
    ['color-link', 'color-primary-soft', TEXT],
    ['color-link-hover', 'color-surface', TEXT],
    // Buttons
    ['color-on-primary', 'color-primary', TEXT],
    ['color-on-primary', 'color-primary-hover', TEXT],
    ['color-on-primary-soft', 'color-primary-soft', TEXT],
    ['color-on-danger', 'color-danger', TEXT],
    ['color-on-danger', 'color-danger-hover', TEXT],
    ['color-danger', 'color-surface', TEXT],
    ['color-danger', 'color-danger-zone-bg', TEXT],
    ['color-text', 'color-danger-zone-bg', TEXT],
    ['color-disabled-text', 'color-disabled-bg', TEXT],
    // Sidebar
    ['color-text', 'color-sidebar-bg', TEXT],
    ['color-text-muted', 'color-sidebar-bg', TEXT],
    ['color-text', 'color-nav-hover-bg', TEXT],
    ['color-text-muted', 'color-nav-hover-bg', TEXT],
    ['color-nav-active-text', 'color-nav-active-bg', TEXT],
    ['color-brand-fg', 'color-brand-bg', TEXT],
    // Feedback and badges
    ['color-info-text', 'color-info-bg', TEXT],
    ['color-success-text', 'color-success-bg', TEXT],
    ['color-warning-text', 'color-warning-bg', TEXT],
    ['color-error-text', 'color-error-bg', TEXT],
    ['color-error-text', 'color-danger-zone-bg', TEXT],
    ['color-badge-text', 'color-badge-bg', TEXT],
    ['color-badge-text', 'color-column-bg', TEXT],
    ['color-badge-accent-text', 'color-badge-accent-bg', TEXT],
    ['color-on-avatar', 'color-avatar-0', TEXT],
    ['color-on-avatar', 'color-avatar-1', TEXT],
    ['color-on-avatar', 'color-avatar-2', TEXT],
    ['color-on-avatar', 'color-avatar-3', TEXT],
    ['color-on-avatar', 'color-avatar-4', TEXT],
    ['color-on-avatar', 'color-avatar-5', TEXT],
    // Edges of controls, focus rings and other graphics
    ['color-border-strong', 'color-surface', GRAPHIC],
    ['color-border-strong', 'color-bg', GRAPHIC],
    ['color-border-strong', 'color-column-bg', GRAPHIC],
    ['color-focus', 'color-surface', GRAPHIC],
    ['color-focus', 'color-bg', GRAPHIC],
    ['color-focus', 'color-surface-muted', GRAPHIC],
    ['color-focus', 'color-column-bg', GRAPHIC],
    ['color-focus', 'color-sidebar-bg', GRAPHIC],
    ['color-focus', 'color-unread-bg', GRAPHIC],
    ['color-primary', 'color-surface', GRAPHIC],
    ['color-primary', 'color-primary-soft', GRAPHIC],
    ['color-unread-edge', 'color-unread-bg', GRAPHIC],
    ['color-info-border', 'color-info-bg', GRAPHIC],
    ['color-error-border', 'color-error-bg', GRAPHIC],
    ['color-error-border', 'color-danger-zone-bg', GRAPHIC],
    ['color-warning-border', 'color-warning-bg', GRAPHIC],
    ['color-success-border', 'color-success-bg', GRAPHIC],
    ['color-avatar-0', 'color-surface', GRAPHIC],
];

describe('design tokens meet WCAG AA contrast', () => {
    it.each(pairs)('%s on %s is at least %s:1', (foreground, background, minimum) => {
        expect(colors.has(foreground), `${foreground} is not a color token`).toBe(true);
        expect(colors.has(background), `${background} is not a color token`).toBe(true);
        expect(ratio(foreground, background)).toBeGreaterThanOrEqual(minimum);
    });
});

describe('stylesheets', () => {
    it('only use tokens that exist', () => {
        const defined = new Set(
            [...(tokens + read('icons.css')).matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]),
        );
        defined.add('--icon'); // set per element by the icon rules
        const missing: string[] = [];
        for (const file of ['base.css', 'layout.css', 'components.css']) {
            for (const [, name] of read(file).matchAll(/var\((--[a-z0-9-]+)/g)) {
                if (!defined.has(name!)) missing.push(`${file}: ${name}`);
            }
        }
        expect(missing).toEqual([]);
    });

    it('keep a visible focus style and never remove outlines without replacing them', () => {
        const base = read('base.css');
        expect(base).toMatch(/:focus-visible\s*{[^}]*outline:\s*3px solid/);
        for (const file of ['base.css', 'layout.css', 'components.css']) {
            const text = read(file).replace(/main:focus\s*{[^}]*}/, '');
            expect(text, `${file} removes an outline`).not.toMatch(/outline:\s*(none|0)\b/);
        }
    });

    it('are all loaded by index.css', () => {
        const index = read('index.css');
        for (const file of ['tokens.css', 'icons.css', 'base.css', 'layout.css', 'components.css']) {
            expect(index).toContain(`'./${file}'`);
        }
    });
});
