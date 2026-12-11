import { createServerFn } from '@tanstack/react-start'
import { db } from '@/db'
import { getCardsByCopies } from '@/gallery/queries'
import { type RankedCard, rankedCard } from '@/gallery/why-line'
import { withHttpStatus } from '@/lib/http.server'

const RESOURCES_PREVIEWS = 3

export const getResourcesShowcaseFn = createServerFn({ method: 'GET' }).handler(() =>
  withHttpStatus(
    async (): Promise<RankedCard[]> =>
      (await getCardsByCopies(db, { limit: RESOURCES_PREVIEWS })).map(rankedCard),
  ),
)
