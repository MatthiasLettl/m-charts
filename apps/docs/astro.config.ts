import { fileURLToPath } from 'node:url';
import sitemap from '@astrojs/sitemap';
import starlight from '@astrojs/starlight';
import type { AstroIntegration } from 'astro';
import { defineConfig } from 'astro/config';
import { BASE, GROUPS, SITE_URL } from './pages.ts';
import { generateDocs } from './scripts/generate.ts';

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url));

export default defineConfig({
  base: BASE,
  integrations: [
    generatedPages(),
    sitemap({
      filter: (page) => !page.includes('/examples/'),
      i18n: { defaultLocale: 'en', locales: { de: 'de', en: 'en' } },
    }),
    starlight({
      components: {
        LanguageSelect: './src/components/Nothing.astro',
        MobileMenuFooter: './src/components/Nothing.astro',
        MobileMenuToggle: './src/components/MobileMenuToggle.astro',
        PageTitle: './src/components/PageTitle.astro',
        Sidebar: './src/components/Sidebar.astro',
        SiteTitle: './src/components/SiteTitle.astro',
        SocialIcons: './src/components/HeaderActions.astro',
        ThemeProvider: './src/components/ThemeProvider.astro',
        ThemeSelect: './src/components/Nothing.astro',
      },
      credits: false,
      customCss: [
        '@fontsource-variable/geist', '@fontsource-variable/geist-mono', './src/styles/docs.css',
      ],
      // The 404 page of the site comes from the demo.
      disable404Route: true,
      expressiveCode: {
        defaultProps: { frame: 'none' },
        styleOverrides: {
          borderRadius: '0.625rem', codeBackground: 'var(--code-background)', codeFontFamily: 'var(--sl-font-mono)',
        },
        themes: ['github-dark', 'github-light'],
      },
      favicon: '/favicon.svg',
      head: [
        { tag: 'meta', attrs: { content: `${SITE_URL}/preview-explorer.jpg`, property: 'og:image' } },
        { tag: 'meta', attrs: { content: `${SITE_URL}/preview-explorer.jpg`, name: 'twitter:image' } },
      ],
      locales: { de: { label: 'Deutsch', lang: 'de' }, root: { label: 'English', lang: 'en' } },
      sidebar: GROUPS.map(({ label, pages }) => ({
        items: pages.map((slug) => ({ slug: slug === 'index' ? '' : slug })),
        label: label.en,
        translations: { de: label.de },
      })),
      title: 'm-charts',
    }),
  ],
  outDir: './dist',
  site: SITE_URL,
  vite: {
    // The examples run on the source, with the colors of the page around them.
    resolve: { alias: { '@matthiaslettl/m-charts': path('./src/exampleLibrary.ts') } },
  },
});

/** Creates the pages from `content` before Astro reads them, and again after every change. */
function generatedPages(): AstroIntegration {
  return {
    hooks: {
      'astro:config:setup': () => {
        generateDocs();
      },
      'astro:server:setup': ({ logger, server }) => {
        const folders = [path('./content'), path('./src/examples'), path('./pages.ts')];
        server.watcher.add(folders);
        server.watcher.on('all', (_event, file) => {
          if (!folders.some((folder) => file.startsWith(folder))) return;
          try {
            generateDocs();
          } catch (error) {
            logger.error(error instanceof Error ? error.message : String(error));
          }
        });
      },
    },
    name: 'm-charts-pages',
  };
}
