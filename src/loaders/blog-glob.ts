import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { glob } from 'astro/loaders';
import type { Loader } from 'astro/loaders';
import { slug } from 'github-slugger';

/** Preserve Astro's IDs and distinguish a changed file from an ID collision. */
export function blogGlob(): Loader {
  const paths = new Map<string, string>();
  const loader = glob({
    base: './src/content/blog',
    pattern: '**/*.{md,mdx}',
    generateId({ entry, base, data }) {
      const id = data.slug ? String(data.slug) : entry.replace(/\.[^.]+$/, '').split('/').map((part) => slug(part)).join('/').replace(/\/index$/, '');
      const file = fileURLToPath(new URL(encodeURI(entry), base));
      for (const [knownId, knownFile] of paths) {
        if (knownFile === file && knownId !== id) paths.delete(knownId);
      }
      const previous = paths.get(id);
      if (previous && previous !== file && existsSync(previous)) {
        throw new Error(`Duplicate blog id "${id}": ${previous} and ${file}`);
      }
      paths.set(id, file);
      return id;
    },
  });
  return {
    ...loader,
    async load(context) {
      const store = new Proxy(context.store, {
        get(target, property) {
          if (property === 'has') return (id: string) => {
            const existing = target.get(id);
            const incoming = paths.get(id);
            if (existing?.filePath && incoming && resolve(fileURLToPath(context.config.root), existing.filePath) === incoming) return false;
            return target.has(id);
          };
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      await loader.load({ ...context, store });
    },
  };
}
