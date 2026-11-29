import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError, send } from '../../shared/api/client'
import { invalidatePaths, useApi } from '../../shared/api/queries'
import type {
  Document,
  Stage,
  StageHistory,
  StagePlan,
  Thesis,
  User,
} from '../../shared/api/types'
import {
  Button,
  Chip,
  date,
  ErrorNotice,
  Field,
  Notice,
  Pager,
  Panel,
} from '../../shared/ui/Ui'
import w from '../../shared/ui/Workspace.module.css'
import { DocumentPanel, VersionList } from './DocumentPanel'
import { getDocument, withLease } from './documents'
import { ImportHistory } from './ImportHistory'
import { useMembers } from '../supervisor/data'
import {
  RecentRemarks,
  StageSegments,
  StudentOverview,
} from './StudentOverview'
import dashboard from './StudentOverview.module.css'
import styles from './ThesisPage.module.css'

const statuses = {
  in_progress: ['В работе', 'neutral'],
  in_review: ['На проверке', 'blue'],
  changes_requested: ['Нужны правки', 'orange'],
  completed: ['Подтверждён', 'green'],
} as const

const events: Record<string, string> = {
  created: 'Этап создан',
  updated: 'План изменён',
  submitted: 'Отправлен на проверку',
  changes_requested: 'Возвращён на доработку',
  confirmed: 'Этап подтверждён',
  resumed: 'Возвращён в работу',
}

export function useDocument(thesisId: string, enabled: boolean) {
  return useQuery({
    queryKey: [`/theses/${thesisId}/document`],
    queryFn: ({ signal }) => getDocument(thesisId, signal),
    enabled,
  })
}

function StageForm({
  thesis,
  plan,
  stage,
  onSaved,
}: {
  thesis: Thesis
  plan: StagePlan
  stage?: Stage
  onSaved?: () => void
}) {
  const client = useQueryClient()
  const max = plan.items.length + Number(!stage)
  const mutation = useMutation({
    mutationFn: (value: { name: string; position: number; due_date: string }) =>
      send<StagePlan>(
        stage ? `/stages/${stage.id}` : `/theses/${thesis.id}/stages`,
        {
          method: stage ? 'PATCH' : 'POST',
          json: { ...value, expected_revision: plan.revision },
        },
      ),
    onSuccess: (updated) => {
      client.setQueryData([`/theses/${thesis.id}/stages`], updated)
      onSaved?.()
      return invalidatePaths(client, '/theses', '/supervisor-groups', '/stages')
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409)
        void invalidatePaths(client, `/theses/${thesis.id}/stages`)
    },
  })
  const form = useForm({
    defaultValues: {
      name: stage?.name ?? '',
      position: stage?.position ?? max,
      due_date: stage?.due_date ?? thesis.due_date,
    },
    onSubmit: async ({ value, formApi }) => {
      try {
        const updated = await mutation.mutateAsync(value)
        if (!stage)
          formApi.reset({
            name: '',
            position: updated.items.length + 1,
            due_date: thesis.due_date,
          })
      } catch {
        // The failed form remains editable.
      }
    },
  })
  return (
    <form
      className={w.form}
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <fieldset className={styles.stageFields} disabled={submitting}>
            <form.Field name="name">
              {(field) => (
                <Field
                  label="Название этапа"
                  required
                  maxLength={255}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                />
              )}
            </form.Field>
            <div className={w.pair}>
              <form.Field name="due_date">
                {(field) => (
                  <Field
                    label="Срок этапа"
                    type="date"
                    required
                    min={thesis.start_date}
                    max={thesis.due_date}
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                  />
                )}
              </form.Field>
              <form.Field name="position">
                {(field) => (
                  <Field
                    label="Порядок"
                    type="number"
                    min={1}
                    max={max}
                    required
                    value={field.state.value || ''}
                    onChange={(event) =>
                      field.handleChange(Number(event.target.value))
                    }
                  />
                )}
              </form.Field>
            </div>
            <ErrorNotice error={mutation.error} />
            <Button type="submit" disabled={mutation.isPending}>
              {stage ? 'Сохранить этап' : 'Добавить этап'}
            </Button>
          </fieldset>
        )}
      </form.Subscribe>
    </form>
  )
}

function History({ stage, open }: { stage: Stage; open: boolean }) {
  const [offset, setOffset] = useState(0)
  const limit = 12
  const history = useApi<StageHistory>(
    `/stages/${stage.id}/history?limit=${limit}&offset=${offset}`,
    open,
  )
  if (!open) return null
  return (
    <div>
      <ErrorNotice error={history.error} />
      {history.isPending && <Notice>Загружаем историю…</Notice>}
      {history.data && (
        <>
          <ul className={w.list}>
            {history.data.items.map((event) => (
              <li key={event.id}>
                <div>
                  {events[event.kind] ?? event.kind} ·{' '}
                  <small>{date(event.created_at)}</small>
                </div>
                {event.reason && <p>{event.reason}</p>}
                {event.version_id && (
                  <Link
                    to={`/works/${stage.thesis_id}/versions/${event.version_id}?stage=${stage.id}`}
                  >
                    Версия события
                  </Link>
                )}
              </li>
            ))}
          </ul>
          <Pager
            offset={offset}
            limit={limit}
            size={history.data.items.length}
            onChange={setOffset}
          />
        </>
      )}
    </div>
  )
}

function StageRow({
  thesis,
  stage,
  plan,
  canPlan,
  student,
  document,
}: {
  thesis: Thesis
  stage: Stage
  plan: StagePlan
  canPlan: boolean
  student: boolean
  document: Document | null
}) {
  const client = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const mutation = useMutation({
    mutationFn: (
      input:
        | { action: 'submit'; document: Document }
        | { action: 'resume'; version: string },
    ) => {
      if (input.action === 'resume')
        return send(`/stages/${stage.id}/resume`, {
          method: 'POST',
          json: {
            expected_revision: plan.revision,
            submitted_version_id: input.version,
          },
        })
      const doc = input.document
      return withLease(doc.id, (headers) =>
        send(`/stages/${stage.id}/submit`, {
          method: 'POST',
          headers,
          json: {
            expected_revision: plan.revision,
            expected_document_revision: doc.revision,
          },
        }),
      )
    },
    onSettled: () =>
      invalidatePaths(
        client,
        '/theses',
        '/stages',
        ...(document ? [`/documents/${document.id}/versions`] : []),
      ),
  })
  const [label, tone] = statuses[stage.status]
  const maySubmit =
    student &&
    (stage.status === 'in_progress' || stage.status === 'changes_requested')
  const ready = document && document.last_version_number > 0
  return (
    <li data-status={stage.status}>
      <span className={styles.step} aria-hidden="true">
        {stage.position}
      </span>
      <div className={styles.stageHeader}>
        <h3>{stage.name}</h3>
        <time className={styles.stageDue} dateTime={stage.due_date}>
          {date(stage.due_date)}
          {stage.is_overdue && <span>Просрочено</span>}
        </time>
        <Chip tone={tone}>{label}</Chip>
      </div>
      <div className={`${w.actions} ${styles.stageActions}`}>
        {stage.submitted_version_id && (
          <Link
            to={`/works/${thesis.id}/versions/${stage.submitted_version_id}?stage=${stage.id}`}
          >
            {stage.status === 'in_review' && !student
              ? 'Открыть проверку'
              : 'Открыть отправленную версию'}
          </Link>
        )}
        {maySubmit && (
          <Button
            variant="secondary"
            disabled={!ready || mutation.isPending}
            onClick={() => {
              if (document) mutation.mutate({ action: 'submit', document })
            }}
          >
            Отправить на проверку
          </Button>
        )}
        {student &&
          stage.status === 'changes_requested' &&
          stage.submitted_version_id && (
            <Button
              variant="quiet"
              disabled={mutation.isPending}
              onClick={() => {
                if (stage.submitted_version_id)
                  mutation.mutate({
                    action: 'resume',
                    version: stage.submitted_version_id,
                  })
              }}
            >
              Вернуть в работу
            </Button>
          )}
        {canPlan && (
          <Button
            variant="quiet"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? 'Отменить правку' : 'Изменить этап'}
          </Button>
        )}
        <Button
          variant="quiet"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen(!historyOpen)}
        >
          История
        </Button>
      </div>
      {maySubmit && !ready && (
        <small className={w.muted}>
          Сохраните версию в редакторе или загрузите DOCX, чтобы отправить этап.
        </small>
      )}
      <ErrorNotice error={mutation.error} />
      {canPlan && editing && (
        <StageForm
          key={`${stage.id}:${stage.name}:${stage.position}:${stage.due_date}`}
          thesis={thesis}
          stage={stage}
          plan={plan}
          onSaved={() => setEditing(false)}
        />
      )}
      <History stage={stage} open={historyOpen} />
    </li>
  )
}

export function ThesisPage({
  role,
  reviews = false,
}: {
  role: User['role']
  reviews?: boolean
}) {
  const { thesisId = '' } = useParams()
  return (
    <ThesisDetail
      key={thesisId}
      thesisId={thesisId}
      role={role}
      reviews={reviews}
    />
  )
}

function ThesisDetail({
  thesisId,
  role,
  reviews,
}: {
  reviews: boolean
  thesisId: string
  role: User['role']
}) {
  const thesis = useApi<Thesis>(`/theses/${thesisId}`)
  const plan = useApi<StagePlan>(`/theses/${thesisId}/stages`, !!thesis.data)
  const doc = useDocument(thesisId, !!thesis.data)
  const student = role === 'student'
  const roster = useMembers(!student)
  const member = roster.data?.find((m) => m.thesis?.id === thesisId)
  const [stageFilter, setStageFilter] = useState<Stage['status'] | ''>('')
  const stages = plan.data?.items
  const filteredStages = stages?.filter(
    ({ status }) => !stageFilter || status === stageFilter,
  )
  const locked =
    plan.data?.items.some((stage) => stage.status === 'in_review') ?? false
  const canPlan =
    !student &&
    !locked &&
    !plan.data?.items.some((stage) => stage.status === 'completed')
  return (
    <>
      <div className={w.page}>
        {reviews ? (
          <h1>Проверки</h1>
        ) : student && thesis.data ? (
          <StudentOverview thesis={thesis.data} stages={stages} />
        ) : (
          <header className={w.heading}>
            <div>
              {!student && <Link to="/works">Все студенты</Link>}
              {member && (
                <p>
                  {member.student.full_name} · {member.student.academic_group} ·{' '}
                  {member.group.academic_year}–{member.group.academic_year + 1}
                </p>
              )}
              <h1>
                {thesis.data?.title ??
                  (student ? 'Выпускная работа' : 'Работа студента')}
              </h1>
              {thesis.data && (
                <div className={styles.headingActions}>
                  <div className={styles.deadline}>
                    <span>Срок</span>
                    <time dateTime={thesis.data.due_date}>
                      {date(thesis.data.due_date)}
                    </time>
                  </div>
                  <div className={styles.deadline}>
                    <span>Начало работы</span>
                    <time dateTime={thesis.data.start_date}>
                      {date(thesis.data.start_date)}
                    </time>
                  </div>
                  {thesis.data.is_overdue && (
                    <Chip tone="orange">Просрочено</Chip>
                  )}
                </div>
              )}
            </div>
            {stages?.length ? <StageSegments stages={stages} /> : null}
          </header>
        )}
        <ErrorNotice error={thesis.error} />
        {thesis.isPending && <Notice>Загружаем ВКР…</Notice>}
        {thesis.data && (
          <div className={student ? dashboard.sections : w.columns}>
            <div id={student ? 'stages' : undefined} className={w.stack}>
              <Panel
                title="Этапы ВКР"
                action={
                  !!stages?.length && (
                    <select
                      aria-label="Статус этапов"
                      className={styles.stageFilter}
                      value={stageFilter}
                      onChange={(event) =>
                        setStageFilter(
                          event.target.value as Stage['status'] | '',
                        )
                      }
                    >
                      <option value="">Все статусы</option>
                      <option value="in_progress">В работе</option>
                      <option value="in_review">На проверке</option>
                      <option value="changes_requested">Нужны правки</option>
                      <option value="completed">Подтверждённые</option>
                    </select>
                  )
                }
              >
                <ErrorNotice error={plan.error} />
                {plan.isPending && <Notice>Загружаем этапы…</Notice>}
                {plan.data && (
                  <>
                    {!plan.data.items.length && (
                      <p>
                        {student
                          ? 'Руководитель ещё не добавил этапы.'
                          : 'Добавьте первый обязательный этап.'}
                      </p>
                    )}
                    {!!stages?.length && !filteredStages?.length && (
                      <p>Этапов с выбранным статусом пока нет.</p>
                    )}
                    {!!filteredStages?.length && (
                      <div className={styles.stageColumns} aria-hidden="true">
                        <span>Этап</span>
                        <span>Срок</span>
                        <span>Статус</span>
                      </div>
                    )}
                    <ol className={styles.stages} role="list">
                      {filteredStages?.map((stage) => (
                        <StageRow
                          key={stage.id}
                          stage={stage}
                          thesis={thesis.data}
                          plan={plan.data}
                          canPlan={canPlan}
                          student={student}
                          document={doc.data ?? null}
                        />
                      ))}
                    </ol>
                    {!student && !canPlan && (
                      <p className={w.muted}>
                        План закреплён, пока есть этапы на проверке или
                        завершённые этапы.
                      </p>
                    )}
                  </>
                )}
              </Panel>
              {canPlan && plan.data && (
                <Panel title="Новый этап">
                  <StageForm thesis={thesis.data} plan={plan.data} />
                </Panel>
              )}
            </div>
            {!reviews && (
              <div id={student ? 'document' : undefined} className={w.stack}>
                {!student && stages && (
                  <RecentRemarks stages={stages} thesisId={thesisId} />
                )}
                <ErrorNotice error={doc.error} />
                {doc.isPending && <Notice>Загружаем документ…</Notice>}
                {doc.data !== undefined && (
                  <DocumentPanel
                    thesisId={thesisId}
                    document={doc.data}
                    canEdit={student}
                    locked={locked || !plan.data}
                  />
                )}
                {student && doc.data && (
                  <ImportHistory documentId={doc.data.id} thesisId={thesisId} />
                )}
              </div>
            )}
            {student && doc.data && (
              <div id="versions">
                <VersionList document={doc.data} />
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
