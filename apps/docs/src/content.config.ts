import { docsLoader, i18nLoader } from '@astrojs/starlight/loaders';
import { docsSchema, i18nSchema } from '@astrojs/starlight/schema';
import { defineCollection } from 'astro:content';

export const collections = {
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
  // The texts of the search, which Starlight has in English only.
  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
};
