import { Swell } from '../../api';
import { SwellTheme } from '../../theme';

import type { SwellThemeConfig } from 'types/swell';

const serverHeaders = {
  'swell-store-id': 'test',
  'swell-public-key': 'pk_test_key',
};

function themeWithFiles(
  files: Record<string, string>,
  { isEditor = false, shopify = false } = {},
): SwellTheme {
  const swell = new Swell({
    url: 'http://localhost',
    serverHeaders,
    isEditor,
  });

  const theme = new SwellTheme(swell);

  theme.themeConfigs = new Map(
    Object.entries(files).map(([filePath, fileData]) => [
      filePath,
      {
        name: filePath.split('/').pop(),
        file_path: filePath,
        file_data: fileData,
      } as SwellThemeConfig,
    ]),
  );

  if (shopify) {
    theme.shopifyCompatibility = new theme.shopifyCompatibilityClass(theme);
  }

  theme.globals = {
    request: { is_editor: isEditor },
    settings: {},
  } as unknown as typeof theme.globals;

  return theme;
}

// An older Sunrise install: the layout renders a snippet the theme lacks
const LAYOUT = `<html><body>
<header>{% render 'header-logo' %}</header>
{% render 'cart-drawer' %}
<main>{{ content_for_layout }}</main>
<footer>{% include 'footer-note' %}</footer>
</body></html>`;

describe('Liquid tag: render, a theme file that is missing', () => {
  it('renders the rest of the layout around it', async () => {
    const theme = themeWithFiles(
      {
        'theme/layout/theme.liquid': LAYOUT,
        'theme/snippets/header-logo.liquid': '<b>Logo</b>',
        'theme/snippets/footer-note.liquid': '<i>Footer</i>',
      },
      { shopify: true },
    );

    const html = await theme.renderLayout('theme', {}, '<p>Page</p>');

    expect(html).toContain('<b>Logo</b>');
    expect(html).toContain('<main><p>Page</p></main>');
    expect(html).toContain('<i>Footer</i>');
    expect(html).not.toContain('template render error');
    // Live storefronts get a comment, not text for shoppers
    expect(html).toContain(
      '<!-- Liquid error: theme file not found: snippets/cart-drawer.liquid -->',
    );
  });

  it('shows the error in place in the editor', async () => {
    const theme = themeWithFiles(
      {
        'theme/layout/theme.liquid': LAYOUT,
        'theme/snippets/header-logo.liquid': '<b>Logo</b>',
        'theme/snippets/footer-note.liquid': '<i>Footer</i>',
      },
      { shopify: true, isEditor: true },
    );

    const html = await theme.renderLayout('theme', {}, '<p>Page</p>');

    expect(html).toContain('<main><p>Page</p></main>');
    expect(html).toMatch(
      /<div class="swell-liquid-error"[^>]*>Liquid error: theme file not found: snippets\/cart-drawer\.liquid<\/div>/,
    );
  });

  it('names the components path for a theme without Shopify compatibility', async () => {
    const theme = themeWithFiles({
      'theme/layouts/theme.liquid': `<main>{% render 'missing' %}{{ content_for_layout }}</main>`,
    });

    const html = await theme.renderLayout('theme', {}, 'Page');

    expect(html).toBe(
      '<main><!-- Liquid error: theme file not found: components/missing.liquid -->Page</main>',
    );
  });

  it('flags a missing file in {% include %} too', async () => {
    const theme = themeWithFiles(
      {
        'theme/layout/theme.liquid': `<main>{% include 'gone' %}{{ content_for_layout }}</main>`,
      },
      { shopify: true },
    );

    const html = await theme.renderLayout('theme', {}, 'Page');

    expect(html).toBe(
      '<main><!-- Liquid error: theme file not found: snippets/gone.liquid -->Page</main>',
    );
  });

  it('still renders a snippet that is there, for each item', async () => {
    const theme = themeWithFiles(
      {
        'theme/layout/theme.liquid': `{% render 'item' for items as item %}`,
        'theme/snippets/item.liquid': '[{{ item }}]',
      },
      { shopify: true },
    );

    const html = await theme.renderLayout('theme', { items: [1, 2] }, '');

    expect(html).toBe('[1][2]');
  });
});
