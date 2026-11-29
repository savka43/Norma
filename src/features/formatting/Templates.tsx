import { useForm } from '@tanstack/react-form'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ApiError, send } from '../../shared/api/client'
import { invalidatePaths, useApi } from '../../shared/api/queries'
import type {
  Page,
  Template,
  TemplateCreated,
  TemplateParameters,
  TemplateVersion,
} from '../../shared/api/types'
import {
  Button,
  ErrorNotice,
  Field,
  Notice,
  Pager,
  Panel,
} from '../../shared/ui/Ui'
import w from '../../shared/ui/Workspace.module.css'
import styles from './Formatting.module.css'
import { TemplateFields } from './TemplateFields'

const limit = 25
const templatesPath = '/formatting-templates'

function TemplateForm({
  template,
  initialParameters,
  initialVersion,
  onPublished,
  onReload,
}: {
  template: Template | null
  initialParameters: TemplateParameters
  initialVersion: number
  onPublished: (published: TemplateCreated) => void
  onReload: () => void
}) {
  const client = useQueryClient()
  const [base, setBase] = useState(initialVersion)
  const [defaults] = useState(() => ({
    name: template?.name ?? 'ГОСТ 7.32-2017',
    parameters: initialParameters,
  }))
  const publish = useMutation({
    mutationFn: async ({
      name,
      parameters,
    }: {
      name: string
      parameters: TemplateParameters
    }) => {
      if (!template)
        return send<TemplateCreated>(templatesPath, {
          method: 'POST',
          json: { name: name.trim(), parameters },
        })
      const version = await send<TemplateVersion>(
        `${templatesPath}/${template.id}/versions`,
        {
          method: 'POST',
          json: { expected_version: base, parameters },
        },
      )
      return {
        template: { ...template, latest_version: version.number },
        version,
      }
    },
    onSuccess: (published) => {
      const { template: saved, version } = published
      client.setQueryData([`${templatesPath}/${saved.id}/versions?limit=1`], {
        items: [version],
        limit: 1,
        offset: 0,
      })
      setBase(version.number)
      onPublished(published)
      void invalidatePaths(client, templatesPath)
    },
  })
  const form = useForm({
    defaultValues: defaults,
    onSubmit: async ({ value }) => {
      try {
        const result = await publish.mutateAsync(value)
        form.reset({
          name: result.template.name,
          parameters: result.version.parameters,
        })
      } catch {
        // Keep the draft and show the error beneath the form.
      }
    },
  })
  return (
    <form
      className={w.stack}
      onInvalidCapture={(event) => {
        const section =
          event.target instanceof HTMLElement && event.target.closest('details')
        if (section) section.open = true
      }}
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <fieldset
        className={styles.fields}
        disabled={publish.isPending}
        aria-label="Параметры шаблона"
      >
        {template ? (
          <p className={w.muted}>
            Вы редактируете копию версии №{base}. При сохранении появится новая
            версия шаблона.
          </p>
        ) : (
          <form.Field name="name">
            {(field) => (
              <Field
                label="Название шаблона"
                required
                maxLength={255}
                pattern={'.*\\S.*'}
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
              />
            )}
          </form.Field>
        )}
        <form.Field name="parameters">
          {(field) => (
            <TemplateFields
              parameters={field.state.value}
              onChange={field.handleChange}
            />
          )}
        </form.Field>
      </fieldset>
      <ErrorNotice error={publish.error} />
      <div className={w.actions}>
        <Button type="submit" disabled={publish.isPending}>
          {template ? 'Сохранить новую версию' : 'Добавить шаблон'}
        </Button>
        {publish.error instanceof ApiError && publish.error.status === 409 && (
          <Button variant="secondary" onClick={onReload}>
            Заменить правки последней версией
          </Button>
        )}
      </div>
    </form>
  )
}

export function Templates() {
  const [offset, setOffset] = useState(0)
  const [selection, setSelection] = useState<Template | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [published, setPublished] = useState<TemplateVersion | null>(null)
  const templates = useApi<Page<Template>>(
    `${templatesPath}?limit=${limit}&offset=${offset}`,
  )
  const preset = useApi<TemplateParameters>(
    '/formatting-presets/gost-7-32-2017',
    !selection,
  )
  const latest = useApi<Page<TemplateVersion>>(
    `${templatesPath}/${selection?.id}/versions?limit=1`,
    !!selection,
  )
  const version = selection ? latest.data?.items[0] : undefined
  const parameters = selection ? version?.parameters : preset.data

  function select(template: Template | null) {
    setSelection(template)
    setPublished(null)
  }

  return (
    <div className={w.page}>
      <header className={w.heading}>
        <h1>Шаблоны</h1>
      </header>
      <div className={styles.library}>
        <Panel title="Доступные студентам">
          <div className={w.stack}>
            <Button variant="secondary" onClick={() => select(null)}>
              Новый шаблон
            </Button>
            <ErrorNotice error={templates.error} />
            {templates.isPending && <Notice>Загружаем шаблоны…</Notice>}
            {templates.data && (
              <>
                {!templates.data.items.length && (
                  <p>
                    {offset
                      ? 'На этой странице нет шаблонов.'
                      : 'Создайте шаблон, чтобы студенты могли выбрать его для своей ВКР.'}
                  </p>
                )}
                <ul className={w.list}>
                  {templates.data.items.map((template) => (
                    <li key={template.id} className={w.row}>
                      <Button
                        className={styles.templateName}
                        variant={
                          selection?.id === template.id ? 'secondary' : 'quiet'
                        }
                        aria-pressed={selection?.id === template.id}
                        onClick={() => select(template)}
                      >
                        {template.name}
                      </Button>
                      <small className={w.muted}>
                        Версия №{template.latest_version}
                      </small>
                    </li>
                  ))}
                </ul>
                <Pager
                  offset={offset}
                  limit={limit}
                  size={templates.data.items.length}
                  onChange={setOffset}
                />
              </>
            )}
          </div>
        </Panel>
        <Panel
          title={selection?.name ?? 'Новый шаблон на основе ГОСТ 7.32-2017'}
        >
          {published && published.template_id === selection?.id && (
            <Notice>
              Версия №{published.number} доступна студентам вашей группы.
            </Notice>
          )}
          <ErrorNotice error={selection ? latest.error : preset.error} />
          {(selection ? latest.isPending : preset.isPending) && (
            <Notice>Загружаем параметры…</Notice>
          )}
          {parameters && (
            <TemplateForm
              key={`${selection?.id ?? 'new'}:${refresh}`}
              template={selection}
              initialParameters={parameters}
              initialVersion={version?.number ?? 0}
              onPublished={({ template, version: saved }) => {
                if (!selection) {
                  setSelection((current) => current ?? template)
                  setOffset(0)
                }
                setPublished(saved)
              }}
              onReload={() =>
                void latest.refetch().then((result) => {
                  if (result.isSuccess) setRefresh((value) => value + 1)
                })
              }
            />
          )}
        </Panel>
      </div>
    </div>
  )
}
