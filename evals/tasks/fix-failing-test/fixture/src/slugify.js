/**
 * Turn an arbitrary title into a URL-friendly slug.
 * Non-alphanumeric runs collapse into a single dash.
 */
export function slugify(input) {
  if (typeof input !== 'string') throw new TypeError('slugify expects a string');
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
}

export function truncateSlug(slug, max = 40) {
  if (slug.length <= max) return slug;
  return slug.slice(0, max).replace(/-[^-]*$/, '');
}
