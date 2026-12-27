import { blogGlob } from './loaders/blog-glob';
import { defineCollection, z } from 'astro:content';

const blog = defineCollection({
  // Load markdown/mdx from src/content/blog/
  loader: blogGlob(),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    pubDate: z.coerce.date(),
    updatedDate: z.coerce.date().optional(),
    tags: z.array(z.string()).default([]),
    draft: z.boolean().default(false),
    type: z.enum(['Log', 'Article', 'Note']).default('Article'),
  }),
});

export const collections = { blog };
