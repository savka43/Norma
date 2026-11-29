import { useState } from 'react'
import { useApi } from '../../shared/api/queries'
import type {
  Page,
  Version,
  VersionDiff,
  VersionSummary,
} from '../../shared/api/types'
import { ErrorNotice, Notice, Pager } from '../../shared/ui/Ui'
import w from '../../shared/ui/Workspace.module.css'
import { versionListPath, versionPageSize } from '../theses/documents'
import styles from './Review.module.css'

const changeLabels = {
  added: 'Добавлено',
  removed: 'Удалено',
  changed: 'Изменено',
} as const

type BlockChange = VersionDiff['changes'][number]

function displayText(text: string) {
  return text.replaceAll('\ufffc', '[Изображение]')
}

function ChangeText({
  change,
  side,
}: {
  change: BlockChange
  side: 'before' | 'after'
}) {
  const block = change[side]
  if (!block) return null
  const Highlight = side === 'before' ? 'del' : 'ins'
  return (
    <div className={side === 'before' ? styles.diffBefore : styles.diffAfter}>
      <span>{side === 'before' ? 'Было' : 'Стало'}</span>
      <p>
        {change.text_changes.length
          ? change.text_changes.map(
              (part, index) =>
                part[side] &&
                (part.kind === 'equal' ? (
                  displayText(part[side])
                ) : (
                  <Highlight key={index}>{displayText(part[side])}</Highlight>
                )),
            )
          : displayText(block.text) || 'Блок без текста'}
      </p>
    </div>
  )
}

function ComparisonResult({
  version,
  base,
}: {
  version: Version
  base: VersionSummary
}) {
  const [offset, setOffset] = useState(0)
  const limit = 40
  const diff = useApi<VersionDiff>(
    `/documents/${version.document_id}/diff?base=${base.id}&target=${version.id}`,
  )
  const changes = diff.data?.changes.filter((change) => change.kind !== 'equal')
  const page = changes?.slice(offset, offset + limit)
  const metadata = [
    diff.data?.template_changed && 'Шаблон оформления',
    diff.data?.schema_changed && 'Формат документа',
    diff.data?.root_changed && 'Общие параметры документа',
  ]
    .filter(Boolean)
    .join(', ')
  return (
    <div className={w.stack}>
      <ErrorNotice error={diff.error} />
      {diff.isPending && <Notice>Сравниваем версии…</Notice>}
      {changes && page && (
        <>
          <div className={styles.diffCount} role="status">
            <strong>
              №{base.number} → №{version.number}
            </strong>
            <span>Изменённых блоков: {changes.length}</span>
            {metadata && <span>Изменены параметры: {metadata}</span>}
          </div>
          {changes.length ? (
            <ol
              className={styles.diffList}
              role="list"
              aria-label="Изменения текста по блокам"
            >
              {page.map((change, index) => (
                <li key={index + offset} data-change={change.kind}>
                  <strong>
                    {change.kind === 'equal' ? '' : changeLabels[change.kind]}
                  </strong>
                  {change.kind === 'changed' &&
                  change.before?.text === change.after?.text ? (
                    <div className={styles.structuralChange}>
                      <p>
                        {displayText(change.after?.text ?? '') ||
                          'Блок без текста'}
                      </p>
                      <small>Изменились параметры или элементы блока.</small>
                    </div>
                  ) : (
                    <>
                      <ChangeText change={change} side="before" />
                      <ChangeText change={change} side="after" />
                    </>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p>Текстовых или структурных изменений в блоках нет.</p>
          )}
          <Pager
            offset={offset}
            limit={limit}
            size={page.length}
            onChange={setOffset}
          />
        </>
      )}
    </div>
  )
}

export function VersionComparison({ version }: { version: Version }) {
  const [offset, setOffset] = useState(0)
  const [base, setBase] = useState<VersionSummary | null>(null)
  const versions = useApi<Page<VersionSummary>>(
    versionListPath(version.document_id, offset),
  )
  const choices =
    versions.data?.items.filter(({ id }) => id !== version.id) ?? []
  const showBaseOption = base && !choices.some(({ id }) => id === base.id)
  return (
    <div className={w.stack}>
      <ErrorNotice error={versions.error} />
      {versions.isPending && <Notice>Загружаем версии…</Notice>}
      {versions.data && (
        <>
          <label className={w.label}>
            Исходная версия
            <select
              value={base?.id ?? ''}
              onChange={(event) =>
                setBase(
                  choices.find(({ id }) => id === event.target.value) ?? null,
                )
              }
            >
              <option value="">Выберите версию</option>
              {showBaseOption && (
                <option value={base.id}>Версия №{base.number}</option>
              )}
              {choices.map((item) => (
                <option key={item.id} value={item.id}>
                  Версия №{item.number}
                </option>
              ))}
            </select>
          </label>
          {!choices.length && !base && (
            <p>На этой странице есть только текущая версия или список пуст.</p>
          )}
          <Pager
            offset={offset}
            limit={versionPageSize}
            size={versions.data.items.length}
            onChange={setOffset}
          />
        </>
      )}
      {base && <ComparisonResult key={base.id} base={base} version={version} />}
    </div>
  )
}
