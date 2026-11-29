import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { $getRoot, $isElementNode, type LexicalNode } from 'lexical'
import { useEffect, useState } from 'react'
import { useApi } from '../../shared/api/queries'
import type {
  Comment,
  CommentAnchor,
  TemplateVersion,
  Version,
} from '../../shared/api/types'
import { Button, ErrorNotice, Notice } from '../../shared/ui/Ui'
import { Paper } from '../document-editor/Paper'
import { Outline } from '../document-editor/Outline'
import { nodes } from '../document-editor/editorNodes'
import { ImageDocument } from '../document-editor/nodes'
import editorStyles from '../document-editor/DocumentEditor.module.css'
import { quoteRange, type TextBlock } from './snapshot'

function Anchors({
  blocks,
  active,
  comments,
}: {
  blocks: TextBlock[]
  active?: CommentAnchor
  comments: Comment[]
}) {
  const [editor] = useLexicalComposerContext()
  useEffect(() => {
    const ids = new Set(blocks.map((b) => b.id))
    return editor.registerRootListener((root) => {
      if (!root) return
      editor.getEditorState().read(() => {
        function visit(node: LexicalNode, path: string) {
          const el = editor.getElementByKey(node.getKey())
          if (el && ids.has(path)) {
            el.dataset.reviewBlock = path
            el.id = 'block-' + path
            el.tabIndex = -1
          }
          if ($isElementNode(node))
            node
              .getChildren()
              .forEach((child, i) =>
                visit(child, path ? path + '/' + i : String(i)),
              )
        }
        visit($getRoot(), '')
      })
      const target = document.getElementById(location.hash.slice(1))
      target?.scrollIntoView({ block: 'nearest' })
    })
  }, [editor, blocks])
  useEffect(() => {
    if (!CSS.highlights) return
    const root = editor.getRootElement()
    const marks = comments.flatMap((c) => {
      const element = document.getElementById('block-' + c.anchor.block_id)
      const range = element && quoteRange(element, c.anchor, c.quote)
      return range ? [{ range, id: c.id }] : []
    })
    const ranges = marks.map((m) => m.range)
    if (active) {
      const text = blocks.find((b) => b.id === active.block_id)?.text
      const element = document.getElementById('block-' + active.block_id)
      const range =
        element &&
        quoteRange(
          element,
          active,
          text?.slice(active.offset_start, active.offset_end) ?? '',
        )
      if (range) ranges.push(range)
    }
    CSS.highlights.set('review-quotes', new Highlight(...ranges))
    function jump(event: MouseEvent) {
      if (!window.getSelection()?.isCollapsed) return
      const mark = marks.find((m) =>
        Array.from(m.range.getClientRects()).some(
          (r) =>
            event.clientX >= r.left &&
            event.clientX <= r.right &&
            event.clientY >= r.top &&
            event.clientY <= r.bottom,
        ),
      )
      if (mark) document.getElementById('remark-' + mark.id)?.focus()
    }
    root?.addEventListener('click', jump)
    return () => {
      CSS.highlights.delete('review-quotes')
      root?.removeEventListener('click', jump)
    }
  }, [editor, blocks, active, comments])
  return null
}
export default function ReviewPaper({
  version,
  stageId,
  blocks,
  active,
  comments,
}: {
  version: Version
  stageId?: string
  blocks: TextBlock[]
  active?: CommentAnchor
  comments: Comment[]
}) {
  const template = useApi<TemplateVersion>(
    '/formatting-template-versions/' + version.template_version_id,
  )
  const [open, setOpen] = useState(true)
  const [error, setError] = useState<Error>()
  if (template.error || error)
    return <ErrorNotice error={template.error ?? error} />
  if (!template.data) return <Notice>Загружаем оформление версии…</Notice>
  return (
    <ImageDocument.Provider value={version.document_id}>
      <LexicalComposer
        initialConfig={{
          namespace: 'review-' + version.id,
          editable: false,
          nodes,
          editorState: JSON.stringify(version.content),
          onError: setError,
        }}
      >
        <Button
          variant="quiet"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Скрыть оглавление' : 'Показать оглавление'}
        </Button>
        <div className={editorStyles.editorBody} data-outline={open}>
          {open && (
            <Outline
              id="review-outline"
              initialIndex={
                stageId
                  ? version.content.root.children.findIndex(
                      (b) =>
                        b.type === 'heading' && b.$?.normaStageId === stageId,
                    )
                  : undefined
              }
            />
          )}
          <Paper parameters={template.data.parameters} />
        </div>
        <Anchors comments={comments} blocks={blocks} active={active} />
      </LexicalComposer>
    </ImageDocument.Provider>
  )
}
