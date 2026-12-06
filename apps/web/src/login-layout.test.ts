// RF-249: layout locks that jsdom cannot prove — the CSS fallback for `safe center`,
// and the design-system Apple button's light-theme outline.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const readText = (relative: string): string =>
  readFileSync(new URL(relative, import.meta.url), 'utf8');

const indexCss = readText('./index.css');
const themeCss = readText('../../../ritmofit_design_system/mockups/theme.css');
const loginHtml = readText('../../../ritmofit_design_system/mockups/login.html');

describe('Login layout CSS (RF-249)', () => {
  it('keeps a center fallback when safe center is not supported', () => {
    const block = indexCss.match(/\.justify-safe-center\s*\{([^}]+)\}/)?.[1];
    if (!block) throw new Error('missing .justify-safe-center rule');
    const declarations = [...block.matchAll(/justify-content:\s*([^;]+);/g)].map((m) => {
      const value = m[1];
      if (value === undefined) throw new Error('missing justify-content value');
      return value.trim();
    });
    expect(declarations).toEqual(['center', 'safe center']);
  });

  it('outlines the design-system Apple button only in the light theme', () => {
    expect(loginHtml).toMatch(
      /<button class="button button-apple button-block" type="button">\s*Continue with Apple/,
    );
    const rest = themeCss.match(/\.button-apple\s*\{([^}]+)\}/)?.[1];
    expect(rest).toBeTruthy();
    expect(rest).toMatch(/background:\s*#fff;/);
    expect(rest).toMatch(/color:\s*#000;/);
    const light = themeCss.match(
      /\[data-theme=["']light["']\]\s*\.button-apple\s*\{([^}]+)\}/,
    )?.[1];
    expect(light).toBeTruthy();
    expect(light).toMatch(/box-shadow:\s*inset 0 0 0 1px #000;/);
    // The dark default must not draw the outline on .button-apple itself.
    expect(rest).not.toMatch(/box-shadow/);
  });
});
