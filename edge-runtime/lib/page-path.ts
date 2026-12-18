// Shared by the edge runtime and `src`, so keep it free of Deno- or Node-only APIs

const DYNAMIC_ROUTE = /\/\[[^/]+?\](?=\/|$)/

const isIndexedPage = (page: string) => /^\/index(\/|$)/.test(page) && !DYNAMIC_ROUTE.test(page)

// Like Next.js' `normalizePagePath`, but adds a missing leading slash before the `/index` check
export const normalizePagePath = (page: string) => {
  const path = page.startsWith('/') ? page : `/${page}`
  if (isIndexedPage(path)) {
    return `/index${path}`
  }
  return path === '/' ? '/index' : path
}

export const denormalizePagePath = (page: string) => {
  if (page.startsWith('/index/') && !DYNAMIC_ROUTE.test(page)) {
    return page.slice(6)
  }
  return page === '/index' ? '/' : page
}
