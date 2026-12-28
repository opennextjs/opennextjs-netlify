import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag as typedRevalidateTag } from 'next/cache'

// https://github.com/vercel/next.js/pull/83822 deprecated revalidateTag with single argument, but it still is working
// types however do not allow single param usage, so typing as any to workaround type error
const revalidateTag = typedRevalidateTag as any

export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const tagToRevalidate = url.searchParams.get('tag') ?? 'collection'

  const expireParam = url.searchParams.get('expire')
  const expire = expireParam === null ? undefined : Number(expireParam)
  if (expire !== undefined && !Number.isFinite(expire)) {
    return NextResponse.json({ error: 'expire must be a number' }, { status: 400 })
  }
  const profile = expire === undefined ? url.searchParams.get('profile') : { expire }

  if (profile) {
    revalidateTag(tagToRevalidate, profile)
  } else {
    revalidateTag(tagToRevalidate)
  }
  return NextResponse.json({ revalidated: true, now: new Date().toISOString() })
}

export const dynamic = 'force-dynamic'
