import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom'
import { download, send } from '../../shared/api/client'
import { invalidatePaths, useApi } from '../../shared/api/queries'
import type {
  Comment,
  CommentAnchor,
  Document,
  Stage,
  StagePlan,
  StageHistory,
  Thesis,
  User,
  Version,
} from '../../shared/api/types'
import {
  Button,
  Chip,
  date,
  ErrorNotice,
  Notice,
  Panel,
} from '../../shared/ui/Ui'
import w from '../../shared/ui/Workspace.module.css'
import { pages, useMembers } from '../supervisor/data'
import { FormatReport } from '../formatting/FormatReport'
import { useDocument } from '../theses/ThesisPage'
import { withLease } from '../theses/documents'
import { Comments } from './Comments'
import { Plagiarism } from './Plagiarism'
import styles from './Review.module.css'
import { selectedQuote, textBlocks, type ReviewQuote } from './snapshot'
import { VersionComparison } from './VersionComparison'

const ReviewPaper = lazy(() => import('./ReviewPaper'))

function snapshotText(value: string) {
  return value.split('\ufffc').map((part, index) => (
    <span key={index}>
      {index > 0 && (
        <span className={styles.inlineObject} aria-label="Изображение">
          {'\ufffc'}
        </span>
      )}
      {part}
    </span>
  ))
}

function SnapshotText({
  value,
  highlight,
}: {
  value: string
  highlight?: CommentAnchor
}) {
  if (!highlight) return snapshotText(value)
  const { offset_start: start, offset_end: end } = highlight
  return (
    <>
      {snapshotText(value.slice(0, start))}
      <mark className={styles.quoteMark}>
        {snapshotText(value.slice(start, end))}
      </mark>
      {snapshotText(value.slice(end))}
    </>
  )
}

function Decision({
  stage,
  revision,
  versionId,
  studentName,
  versionNumber,
  back,
}: {
  stage: Stage
  revision: number
  versionId: string
  studentName: string
  versionNumber: number
  back: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const client = useQueryClient()
  const navigate = useNavigate()
  const mutation = useMutation({
    mutationFn: ({
      action,
      comment,
    }: {
      action: 'confirm' | 'request-changes'
      comment: string
    }) =>
      send(`/stages/${stage.id}/${action}`, {
        method: 'POST',
        json: {
          expected_revision: revision,
          submitted_version_id: versionId,
          comment: comment.trim() || null,
        },
      }),
    onSuccess: async () => {
      await invalidatePaths(client, '/stages', '/theses', '/supervisor-groups')
      void navigate(back)
    },
    onError: () => invalidatePaths(client, `/theses/${stage.thesis_id}/stages`),
  })
  const form = useForm({ defaultValues: { comment: '' } })
  return (
    <>
      <Button onClick={() => dialog.current?.showModal()}>
        Завершить проверку
      </Button>
      <dialog
        ref={dialog}
        onCancel={(e) => {
          if (mutation.isPending) e.preventDefault()
        }}
        aria-labelledby="decision-title"
        className={styles.decision}
      >
        <h2 id="decision-title">Завершить проверку</h2>
        <p>
          {studentName} · {stage.name} · Версия №{versionNumber}
        </p>
        <div className={w.form}>
          <form.Field name="comment">
            {(field) => (
              <label className={w.label}>
                Пояснение к решению
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                />
              </label>
            )}
          </form.Field>
          <ErrorNotice error={mutation.error} />
          <div className={w.actions}>
            <Button
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate({
                  action: 'confirm',
                  comment: form.getFieldValue('comment'),
                })
              }
            >
              Зачесть раздел
            </Button>
            <Button
              variant="secondary"
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate({
                  action: 'request-changes',
                  comment: form.getFieldValue('comment'),
                })
              }
            >
              Отправить на доработку
            </Button>
          </div>
        </div>
        <Button
          variant="quiet"
          disabled={mutation.isPending}
          onClick={() => dialog.current?.close()}
        >
          Отмена
        </Button>
      </dialog>
    </>
  )
}

function Snapshot({
  version,
  stage,
  student,
  document: workingDocument,
}: {
  version: Version
  stage?: Stage
  student: boolean
  document: Document
}) {
  const active = !student && stage?.status === 'in_review'
  const client = useQueryClient()
  const navigate = useNavigate()
  const blocks = useMemo(() => textBlocks(version.content), [version.content])
  const text = useRef<HTMLDivElement>(null)
  const { hash } = useLocation()
  useEffect(() => {
    if (!hash.startsWith('#block-')) return
    const block = window.document.getElementById(hash.slice(1))
    if (block && text.current?.contains(block)) block.focus()
  }, [hash])
  const [visibleComments, setVisibleComments] = useState<Comment[]>([])
  const [selected, setSelected] = useState<CommentAnchor | null>(null)
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const view = params.get('view') === 'compare' ? 'compare' : 'text'
  function setView(next: 'text' | 'compare') {
    const updated = new URLSearchParams(params)
    if (next === 'text') updated.delete('view')
    else updated.set('view', next)
    setParams(updated, { replace: true, state: location.state })
  }
  const [selection, setSelection] = useState<ReviewQuote | null>(null)
  const [inlineQuote, setInlineQuote] = useState<ReviewQuote | null>(null)
  function captureSelection() {
    if (active && text.current)
      setSelection(selectedQuote(text.current, blocks))
  }
  useEffect(() => {
    if (!active) return
    function captureTouchSelection() {
      const root = text.current
      const range = window.getSelection()
      if (
        root &&
        range &&
        !range.isCollapsed &&
        (root.contains(range.anchorNode) || root.contains(range.focusNode))
      )
        setSelection(selectedQuote(root, blocks))
    }
    window.document.addEventListener('selectionchange', captureTouchSelection)
    return () =>
      window.document.removeEventListener(
        'selectionchange',
        captureTouchSelection,
      )
  }, [blocks, active])
  const exported = useMutation({
    mutationFn: (format: 'pdf' | 'docx') =>
      download(
        `/document-versions/${version.id}/exports`,
        { format },
        `ВКР (версия ${version.number}).${format}`,
      ),
  })
  const restore = useMutation({
    mutationFn: () =>
      withLease(workingDocument.id, (headers) =>
        send<{ document: Document; version: Version }>(
          `/documents/${workingDocument.id}/restore`,
          {
            method: 'POST',
            headers,
            json: {
              version_id: version.id,
              expected_revision: workingDocument.revision,
            },
          },
        ),
      ),
    onSuccess: async ({ document: saved }) => {
      client.setQueryData([`/theses/${saved.thesis_id}/document`], saved)
      await invalidatePaths(client, `/documents/${saved.id}/versions`)
      void navigate(`/works/${saved.thesis_id}/edit`)
    },
  })
  return (
    <div className={styles.reviewGrid}>
      <div className={w.stack}>
        <Panel
          title="Текст сохранённой версии"
          action={
            <div className={w.actions}>
              <Button
                variant="secondary"
                disabled={exported.isPending}
                onClick={() => exported.mutate('docx')}
              >
                Скачать DOCX
              </Button>
              <Button
                variant="secondary"
                disabled={exported.isPending}
                onClick={() => exported.mutate('pdf')}
              >
                Скачать PDF
              </Button>
            </div>
          }
        >
          <ErrorNotice error={exported.error} />
          {student && (
            <details>
              <summary>Восстановить версию</summary>
              <p>
                Рабочий текст будет заменён. В истории появится новая версия.
              </p>
              <ErrorNotice error={restore.error} />
              <Button
                variant="secondary"
                disabled={restore.isPending}
                onClick={() => restore.mutate()}
              >
                Подтвердить восстановление
              </Button>
            </details>
          )}
          {student && (
            <div
              className={styles.switcher}
              role="group"
              aria-label="Просмотр версии"
            >
              <Button
                variant="quiet"
                aria-pressed={view === 'text'}
                onClick={() => setView('text')}
              >
                Текст версии
              </Button>
              <Button
                variant="quiet"
                aria-pressed={view === 'compare'}
                onClick={() => setView('compare')}
              >
                Сравнить версии
              </Button>
            </div>
          )}
          {view === 'compare' ? (
            <VersionComparison version={version} />
          ) : (
            <>
              {!blocks.length && <p>В версии нет текста.</p>}
              {active && !!blocks.length && (
                <div className={styles.selectionBar}>
                  <small>
                    {selection
                      ? 'Фрагмент выделен'
                      : 'Выделите текст в одном блоке, чтобы оставить замечание.'}
                  </small>
                  {selection && (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setInlineQuote(selection)
                        setSelection(null)
                        window.getSelection()?.removeAllRanges()
                      }}
                    >
                      Замечание к выделению
                    </Button>
                  )}
                </div>
              )}
              <div
                ref={text}
                className={student ? styles.snapshot : styles.reviewPaper}
                onPointerDown={() => setSelection(null)}
                onPointerUp={captureSelection}
                onKeyUp={captureSelection}
              >
                {!student ? (
                  <Suspense fallback={<Notice>Открываем листы…</Notice>}>
                    <ReviewPaper
                      version={version}
                      stageId={stage?.id ?? params.get('stage') ?? undefined}
                      blocks={blocks}
                      comments={visibleComments}
                      active={inlineQuote?.anchor ?? selected ?? undefined}
                    />
                  </Suspense>
                ) : (
                  blocks.map((block) => (
                    <p
                      key={block.id}
                      id={`block-${block.id}`}
                      data-review-block={block.id}
                      tabIndex={-1}
                      className={`${styles[block.type === 'norma-caption' ? 'caption' : block.type] ?? ''} ${selected?.block_id === block.id ? styles.anchor : ''}`}
                    >
                      <SnapshotText
                        value={block.text}
                        highlight={
                          selected?.block_id === block.id ? selected : undefined
                        }
                      />
                    </p>
                  ))
                )}
              </div>
            </>
          )}
        </Panel>
      </div>
      <div className={w.stack}>
        <Comments
          version={version}
          onVisible={student ? undefined : setVisibleComments}
          supervisor={active}
          readOnly={!student && !active}
          blocks={blocks}
          inlineQuote={inlineQuote}
          clearQuote={() => setInlineQuote(null)}
          onJump={(anchor) => {
            setView('text')
            setSelected(anchor)
            window.requestAnimationFrame(() => {
              const target = document.getElementById(`block-${anchor.block_id}`)
              target?.focus()
              target?.scrollIntoView({ block: 'nearest' })
            })
          }}
        />
        <Panel title="Оформление версии">
          <FormatReport version={version} />
        </Panel>
        <Plagiarism versionId={version.id} student={student} />
      </div>
    </div>
  )
}

export function VersionPage({ role }: { role: User['role'] }) {
  const { thesisId = '', versionId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const origin = location.state?.back
  const back =
    typeof origin === 'string' &&
    ['/checks', '/dashboard'].includes(origin.split('?')[0])
      ? origin
      : '/works/' + thesisId
  const members = useMembers(role === 'supervisor')
  const member = members.data?.find((m) => m.thesis?.id === thesisId)
  const thesis = useApi<Thesis>(`/theses/${thesisId}`)
  const document = useDocument(thesisId, !!thesis.data)
  const version = useApi<Version>(
    `/document-versions/${versionId}`,
    !!document.data,
  )
  const plan = useApi<StagePlan>(`/theses/${thesisId}/stages`, !!thesis.data)
  const snapshot =
    document.data && version.data?.document_id === document.data.id
      ? version.data
      : null
  const stage = plan.data?.items.find(
    (item) =>
      item.submitted_version_id === versionId &&
      (!params.has('stage') || params.get('stage') === item.id),
  )
  const reviewStage =
    stage ?? plan.data?.items.find((s) => s.id === params.get('stage'))
  const historyPath = '/stages/' + reviewStage?.id + '/history'
  const history = useQuery({
    queryKey: [historyPath + '?all'],
    enabled: role === 'supervisor' && !!reviewStage && !!snapshot,
    queryFn: ({ signal }) =>
      pages<StageHistory['items'][number]>(historyPath, signal),
  })
  const decision = history.data?.find(
    (e) =>
      e.version_id === versionId &&
      ['confirmed', 'changes_requested'].includes(e.kind),
  )
  const stageName =
    typeof decision?.after.name === 'string'
      ? decision.after.name
      : reviewStage?.name
  return (
    <div className={w.page}>
      <header className={w.heading}>
        <div>
          <Link to={back}>
            {role === 'supervisor'
              ? back.startsWith('/checks')
                ? 'К проверкам'
                : back === '/dashboard'
                  ? 'В кабинет'
                  : 'К работе'
              : (thesis.data?.title ?? 'К работе')}
          </Link>
          <h1>
            {snapshot
              ? `Версия №${snapshot.number}${role === 'supervisor' ? ' · ' + (member?.student.full_name ?? thesis.data?.title ?? '') : ''}`
              : 'Версия документа'}
          </h1>
          {snapshot && (
            <p className={w.subheading}>
              {date(snapshot.created_at)}
              {stageName ? ` · ${stageName}` : ''}
              {decision &&
                ` · ${decision.kind === 'confirmed' ? 'Зачтено' : 'Требуются правки'}`}
              {decision?.reason && ' · ' + decision.reason}
            </p>
          )}
        </div>
        {role === 'supervisor' && snapshot && (
          <div className={w.actions}>
            <Button
              variant="secondary"
              onClick={() => {
                const next = new URLSearchParams(params)
                if (next.has('view')) next.delete('view')
                else next.set('view', 'compare')
                setParams(next, { replace: true, state: location.state })
              }}
            >
              {params.get('view') === 'compare'
                ? 'К тексту версии'
                : 'Сравнить версии'}
            </Button>
            <Link to="/checks?tab=history">История</Link>
            {stage?.status === 'in_review' && plan.data && (
              <Decision
                stage={stage}
                revision={plan.data.revision}
                versionId={snapshot.id}
                studentName={
                  member?.student.full_name ?? thesis.data?.title ?? 'ВКР'
                }
                versionNumber={snapshot.number}
                back={back}
              />
            )}
          </div>
        )}
        {stage?.status === 'in_review' && <Chip tone="blue">На проверке</Chip>}
      </header>
      <ErrorNotice
        error={
          thesis.error ??
          document.error ??
          version.error ??
          plan.error ??
          history.error
        }
      />
      {(thesis.isPending ||
        (thesis.data && document.isPending) ||
        (document.data && version.isPending)) && (
        <Notice>Загружаем версию…</Notice>
      )}
      {(document.data === null || (version.data && !snapshot)) && (
        <Notice error>Версия этой работы не найдена.</Notice>
      )}
      {snapshot && document.data && (
        <Snapshot
          key={snapshot.id}
          version={snapshot}
          stage={stage}
          student={role === 'student'}
          document={document.data}
        />
      )}
    </div>
  )
}
