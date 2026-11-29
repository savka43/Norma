import { useQueries, useQuery } from '@tanstack/react-query'
import { get } from '../../shared/api/client'
import type {
  Comment,
  Group,
  GroupProgress,
  Page,
  StageHistory,
  Document,
  VersionSummary,
} from '../../shared/api/types'

export async function pages<T>(path: string, signal: AbortSignal) {
  const rows: T[] = []
  for (let offset = 0; ; offset += 50) {
    const page = await get<Page<T>>(
      `${path}${path.includes('?') ? '&' : '?'}limit=50&offset=${offset}`,
      signal,
    )
    rows.push(...page.items)
    if (page.items.length < 50) return rows
  }
}

export type Member = GroupProgress['items'][number] & { group: Group }

export function useMembers(enabled = true) {
  return useQuery({
    queryKey: ['/supervisor-groups/roster'],
    staleTime: 0,
    enabled,
    queryFn: async ({ signal }) => {
      const groups = await pages<Group>('/supervisor-groups', signal)
      const members: Member[] = []
      for (const group of groups) {
        const rows = await pages<GroupProgress['items'][number]>(
          `/supervisor-groups/${group.id}/progress`,
          signal,
        )
        members.push(...rows.map((row) => ({ ...row, group })))
      }
      return members.sort((a, b) =>
        a.student.full_name.localeCompare(b.student.full_name, 'ru'),
      )
    },
  })
}

export const reviewTabs = {
  queue: 'Ожидают проверки',
  revisions: 'На доработке',
  history: 'История',
}
export type Tab = keyof typeof reviewTabs
export function useReviewRows(members: Member[], tab: Tab) {
  const stages = members.flatMap((member) =>
    member.stages
      .filter((stage) =>
        tab === 'history'
          ? !!stage.submitted_version_id
          : stage.status ===
            (tab === 'queue' ? 'in_review' : 'changes_requested'),
      )
      .map((stage) => ({ member, stage })),
  )
  const events = useQueries({
    queries: stages.map(({ stage }) => ({
      queryKey: [`/stages/${stage.id}/history?all`],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        pages<StageHistory['items'][number]>(
          `/stages/${stage.id}/history`,
          signal,
        ),
    })),
  })
  const theses = [...new Set(stages.map(({ stage }) => stage.thesis_id))]
  const versions = useQueries({
    queries: theses.map((id) => ({
      queryKey: [`/theses/${id}/version-numbers`],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const doc = await get<Document>(`/theses/${id}/document`, signal)
        return pages<VersionSummary>(`/documents/${doc.id}/versions`, signal)
      },
    })),
  })
  const counts = useQueries({
    queries: (tab === 'revisions' ? stages : []).map(({ stage }) => {
      const path =
        '/document-versions/' +
        stage.submitted_version_id +
        '/comments?include_detached=true'
      return {
        queryKey: [path + '&count'],
        queryFn: async ({ signal }: { signal: AbortSignal }) =>
          (await pages<Comment>(path, signal)).length,
      }
    }),
  })
  const numbers = new Map(
    versions.flatMap((q) =>
      (q.data ?? []).map((v) => [v.id, v.number] as const),
    ),
  )
  const rows = stages
    .flatMap(({ member, stage }, i) =>
      (events[i].data ?? []).flatMap((event) => {
        if (!event.version_id) return []
        const match =
          tab === 'history'
            ? ['changes_requested', 'confirmed'].includes(event.kind)
            : event.version_id === stage.submitted_version_id &&
              event.kind ===
                (tab === 'queue' ? 'submitted' : 'changes_requested')
        return match
          ? [
              {
                member,
                stageName:
                  tab === 'history' && typeof event.after.name === 'string'
                    ? event.after.name
                    : stage.name,
                event,
                openComments: counts[i]?.data,
                number: numbers.get(event.version_id),
                url: `/works/${stage.thesis_id}/versions/${event.version_id}?stage=${stage.id}`,
              },
            ]
          : []
      }),
    )
    .sort((a, b) => b.event.created_at.localeCompare(a.event.created_at))
  const queries = [...events, ...versions, ...counts]
  return {
    rows,
    pending: queries.some((q) => q.isPending),
    error: queries.find((q) => q.error)?.error,
    retry: () =>
      Promise.all(queries.filter((q) => q.error).map((q) => q.refetch())),
  }
}
