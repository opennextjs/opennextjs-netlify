/** The app's `images` config, as far as it restricts what the image endpoint serves. */
export type ImageRules = {
  // `images.path` and the default endpoint, which works next to it
  paths: string[]
  widths: number[]
  qualities?: number[]
  // `pathname` is the source of the pattern's regular expression
  localPatterns?: { pathname: string; search?: string }[]
}

/**
 * Why Next's image optimizer would refuse the request (`ImageOptimizerCache.validateParams`), if it
 * would. The Image CDN doesn't know these rules. It does know which remote images are allowed
 * (`remote_images`), so those aren't checked here.
 */
export function getImageRequestError(url: URL, rules: ImageRules): string | undefined {
  for (const name of ['url', 'w', 'q']) {
    const count = url.searchParams.getAll(name).length
    if (count === 0) {
      return `"${name}" parameter is required`
    }
    if (count > 1) {
      return `"${name}" parameter cannot be an array`
    }
  }

  const width = url.searchParams.get('w') ?? ''
  if (!/^\d+$/.test(width) || !rules.widths.includes(Number(width))) {
    return `"w" parameter (width) of ${width} is not allowed`
  }
  const quality = url.searchParams.get('q') ?? ''
  if (!/^\d+$/.test(quality) || Number(quality) < 1 || Number(quality) > 100) {
    return '"q" parameter (quality) must be an integer between 1 and 100'
  }
  if (rules.qualities && !rules.qualities.includes(Number(quality))) {
    return `"q" parameter (quality) of ${quality} is not allowed`
  }

  const source = url.searchParams.get('url') ?? ''
  if (source.startsWith('//')) {
    return '"url" parameter cannot be a protocol-relative URL (//)'
  }
  if (source.startsWith('/') && rules.localPatterns) {
    const { pathname, search } = new URL(source, 'http://n')
    const isAllowed = rules.localPatterns.some(
      (pattern) =>
        (pattern.search === undefined || pattern.search === search) &&
        new RegExp(pattern.pathname).test(pathname),
    )
    if (!isAllowed) {
      return '"url" parameter is not allowed'
    }
  }
}
