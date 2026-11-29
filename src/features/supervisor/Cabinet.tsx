import { useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import type { Stage } from '../../shared/api/types'
import {
  ActionLink,
  Chip,
  Button,
  date,
  ErrorNotice,
  Notice,
  Panel,
} from '../../shared/ui/Ui'
import w from '../../shared/ui/Workspace.module.css'
import { StageSegments } from '../theses/StudentOverview'
import {
  reviewTabs,
  useMembers,
  useReviewRows,
  type Member,
  type Tab,
} from './data'
import s from './Cabinet.module.css'

const statusLabels = {
  in_progress: 'В работе',
  in_review: 'На проверке',
  changes_requested: 'Нужны правки',
  completed: 'Подтверждён',
}
const statusTone = {
  in_progress: 'neutral',
  in_review: 'blue',
  changes_requested: 'orange',
  completed: 'green',
} as const
function current(member: Member) {
  return (
    member.stages.find((stage) => stage.status !== 'completed') ??
    member.stages.at(-1)
  )
}
function yearLabel(year: number) {
  return `${year}–${year + 1}`
}
function academicYear() {
  const now = new Date()
  return (
    yearLabel(now.getFullYear() - (now.getMonth() < 8 ? 1 : 0)) + ' учебный год'
  )
}
function Filter({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: string[][]
  value: string
  onChange: (v: string) => void
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{label}</option>
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  )
}
function options(values: string[]) {
  return [...new Set(values)]
    .sort((a, b) => a.localeCompare(b, 'ru'))
    .map((v) => [v, v])
}
function StudentTable({ members }: { members: Member[] }) {
  if (!members.length) return <p>Студентов в списке нет.</p>
  return (
    <div className={s.scroll}>
      <table>
        <thead>
          <tr>
            {['Студент / группа', 'Тема ВКР', 'Этап', 'Состояние этапа'].map(
              (h) => (
                <th key={h}>{h}</th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {members.map((member) => {
            const { student, thesis, group, stages } = member
            const stage = current(member)
            return (
              <tr className={s.studentRow} key={student.id}>
                <td>
                  <Link
                    to={thesis ? '/works/' + thesis.id : '/groups/' + group.id}
                  >
                    {student.full_name}
                  </Link>
                  <small>{student.academic_group}</small>
                </td>
                <td>{thesis?.title ?? 'ВКР ещё не назначена'}</td>
                <td>
                  {stage ? (
                    <>
                      <StageSegments stages={stages} compact />
                      {stage.name}
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  {stage ? (
                    <Chip tone={statusTone[stage.status]}>
                      {statusLabels[stage.status]}
                    </Chip>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
export function Students() {
  const members = useMembers()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [stage, setStage] = useState('')
  const [year, setYear] = useState('')
  const all = members.data ?? []
  const rows = all.filter(
    (m) =>
      [
        m.student.full_name,
        m.student.academic_group,
        m.group.name,
        m.thesis?.title,
      ]
        .join(' ')
        .toLocaleLowerCase('ru')
        .includes(search.trim().toLocaleLowerCase('ru')) &&
      (!status || current(m)?.status === status) &&
      (!stage || current(m)?.name === stage) &&
      (!year || String(m.group.academic_year) === year),
  )
  return (
    <div className={w.page}>
      <header className={w.heading}>
        <div>
          <h1>Мои студенты</h1>
          <p>
            {academicYear()}
            {members.data && ' · Студентов: ' + all.length}
          </p>
        </div>
        <ActionLink to="/groups">Добавить студента</ActionLink>
      </header>
      <div className={s.filters}>
        <input
          type="search"
          aria-label="Поиск студентов"
          placeholder="ФИО, группа или тема ВКР"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Filter
          label="Все этапы"
          options={options(all.flatMap((m) => current(m)?.name ?? []))}
          value={stage}
          onChange={setStage}
        />
        <Filter
          label="Все состояния"
          options={Object.entries(statusLabels)}
          value={status}
          onChange={setStatus}
        />
        <Filter
          label="Все учебные годы"
          options={options(all.map((m) => String(m.group.academic_year))).map(
            ([v]) => [v, yearLabel(Number(v))],
          )}
          value={year}
          onChange={setYear}
        />
      </div>
      <ErrorNotice error={members.error} />
      {members.error && (
        <Button variant="secondary" onClick={() => void members.refetch()}>
          Повторить
        </Button>
      )}
      {members.isPending ? (
        <Notice>Загружаем студентов…</Notice>
      ) : (
        members.data &&
        (!rows.length && all.length ? (
          <p>По заданным условиям студенты не найдены.</p>
        ) : (
          <StudentTable members={rows} />
        ))
      )}
    </div>
  )
}

function ReviewTable({
  members,
  tab,
  compact = false,
}: {
  members: Member[]
  tab: Tab
  compact?: boolean
}) {
  const { rows, pending, error, retry } = useReviewRows(members, tab)
  const location = useLocation()
  const [search, setSearch] = useState('')
  const [student, setStudent] = useState('')
  const [section, setSection] = useState('')
  const [result, setResult] = useState('')
  const [sort, setSort] = useState('desc')
  const filtered = rows.filter(
    ({ member, stageName, event }) =>
      (!student || member.student.id === student) &&
      (!section || stageName === section) &&
      (!result || event.kind === result) &&
      [member.student.full_name, stageName]
        .join(' ')
        .toLocaleLowerCase('ru')
        .includes(search.trim().toLocaleLowerCase('ru')),
  )
  if (sort === 'asc') filtered.reverse()
  const visible = compact ? filtered.slice(0, 5) : filtered
  return (
    <>
      {!compact && (
        <div className={s.filters}>
          <input
            type="search"
            aria-label="Поиск по студенту или разделу"
            placeholder="Студент или раздел"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Filter
            label="Все студенты"
            options={members.map((m) => [m.student.id, m.student.full_name])}
            value={student}
            onChange={setStudent}
          />
          {tab === 'history' ? (
            <Filter
              label="Все результаты"
              options={[
                ['confirmed', 'Зачтено'],
                ['changes_requested', 'Требуются правки'],
              ]}
              value={result}
              onChange={setResult}
            />
          ) : (
            <Filter
              label="Все разделы"
              options={options(rows.map((r) => r.stageName))}
              value={section}
              onChange={setSection}
            />
          )}
          <select
            aria-label="Порядок по дате"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="desc">Сначала новые</option>
            <option value="asc">Сначала ранние</option>
          </select>
        </div>
      )}
      <ErrorNotice error={error} />
      {error && (
        <Button variant="secondary" onClick={() => void retry()}>
          Повторить
        </Button>
      )}
      {pending ? (
        <Notice>Загружаем проверки…</Notice>
      ) : (
        !error &&
        (visible.length ? (
          <div className={s.scroll}>
            <table>
              <thead>
                <tr>
                  <th>Студент{!compact && ' / группа'}</th>
                  <th>Раздел ВКР</th>
                  <th>
                    {tab === 'history'
                      ? 'Дата решения'
                      : tab === 'queue'
                        ? 'Отправлен'
                        : 'Возвращён'}
                  </th>
                  {tab === 'revisions' && <th>Открытые замечания</th>}
                  {tab === 'history' && <th>Результат</th>}
                  {!compact && <th>Версия</th>}
                  <th aria-label="Действие" />
                </tr>
              </thead>
              <tbody>
                {visible.map(
                  ({ event, member, stageName, number, url, openComments }) => (
                    <tr key={event.id}>
                      <td>
                        {member.student.full_name}
                        {!compact && (
                          <small>{member.student.academic_group}</small>
                        )}
                      </td>
                      <td>{stageName}</td>
                      <td>
                        {new Date(event.created_at).toLocaleString('ru-RU', {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        })}
                      </td>
                      {tab === 'revisions' && <td>{openComments}</td>}
                      {tab === 'history' && (
                        <td>
                          <Chip
                            tone={
                              event.kind === 'confirmed' ? 'green' : 'orange'
                            }
                          >
                            {event.kind === 'confirmed'
                              ? 'Зачтено'
                              : 'Требуются правки'}
                          </Chip>
                        </td>
                      )}
                      {!compact && <td>{number ? '№' + number : '—'}</td>}
                      <td>
                        <Link
                          state={{ back: location.pathname + location.search }}
                          to={url}
                        >
                          {tab === 'queue' ? 'Проверить' : 'Посмотреть'}
                        </Link>
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <p>
            {rows.length
              ? 'По заданным условиям ничего не найдено.'
              : tab === 'queue'
                ? 'Нет разделов, ожидающих проверки.'
                : tab === 'history'
                  ? 'Завершённых проверок пока нет.'
                  : 'Нет разделов на доработке.'}
          </p>
        ))
      )}
    </>
  )
}
export function Checks() {
  const members = useMembers()
  const [params] = useSearchParams()
  const requested = params.get('tab')
  const tab =
    requested === 'history' || requested === 'revisions' ? requested : 'queue'
  return (
    <div className={w.page}>
      <header className={w.heading}>
        <h1>Проверки</h1>
      </header>
      <nav className={s.tabs} aria-label="Разделы проверок">
        {Object.entries(reviewTabs).map(([key, label]) => (
          <Link
            key={key}
            aria-current={key === tab ? 'page' : undefined}
            to={'/checks?tab=' + key}
          >
            {label}
          </Link>
        ))}
      </nav>
      <ErrorNotice error={members.error} />
      {members.error && (
        <Button variant="secondary" onClick={() => void members.refetch()}>
          Повторить
        </Button>
      )}
      {members.data ? (
        <ReviewTable key={tab} members={members.data} tab={tab} />
      ) : (
        members.isPending && <Notice>Загружаем проверки…</Notice>
      )}
    </div>
  )
}
export function SupervisorHome() {
  const members = useMembers()
  const stages = members.data?.flatMap((m) =>
    m.stages.map((stage) => ({ stage, student: m.student })),
  )
  const amount = (status: Stage['status']) =>
    stages?.filter(({ stage }) => stage.status === status).length
  const today = new Date().toLocaleDateString('sv-SE')
  const deadlines = stages
    ?.filter(
      ({ stage }) => stage.status !== 'completed' && stage.due_date >= today,
    )
    .sort((a, b) => a.stage.due_date.localeCompare(b.stage.due_date))
    .slice(0, 5)
  return (
    <div className={w.page}>
      <header className={w.heading}>
        <div>
          <h1>Кабинет научного руководителя</h1>
          <p>{academicYear()}</p>
        </div>
      </header>
      <ErrorNotice error={members.error} />
      {members.error && (
        <Button variant="secondary" onClick={() => void members.refetch()}>
          Повторить
        </Button>
      )}
      {members.isPending && <Notice>Загружаем кабинет…</Notice>}
      {members.data && (
        <>
          <div className={s.stats}>
            {[
              {
                label: 'Закреплённые студенты',
                value: members.data.length,
                to: '/works',
              },
              {
                label: 'Ожидают проверки',
                value: amount('in_review'),
                to: '/checks',
              },
              {
                label: 'На доработке',
                value: amount('changes_requested'),
                to: '/checks?tab=revisions',
              },
            ].map((item) => (
              <Link key={item.to} to={item.to}>
                <span>{item.label}</span>
                <strong>{item.value}</strong>
              </Link>
            ))}
          </div>
          <div className={s.dashboard}>
            <div className={w.stack}>
              <Panel
                title="Очередь на проверку"
                action={<Link to="/checks">Все проверки</Link>}
              >
                <ReviewTable members={members.data} tab="queue" compact />
              </Panel>
              <Panel
                title="Мои студенты"
                action={<Link to="/works">Все студенты</Link>}
              >
                <StudentTable members={members.data.slice(0, 5)} />
              </Panel>
            </div>
            <Panel title="Ближайшие сроки">
              {deadlines?.length ? (
                <ul className={w.list}>
                  {deadlines.map(({ stage, student }) => (
                    <li key={stage.id}>
                      <small>{date(stage.due_date)}</small>
                      <div>
                        <Link to={'/works/' + stage.thesis_id}>
                          {stage.name}
                        </Link>
                      </div>
                      {student.full_name}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>Предстоящих сроков пока нет.</p>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  )
}
