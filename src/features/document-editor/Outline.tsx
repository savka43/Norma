import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { $isHeadingNode } from '@lexical/rich-text'
import { $getRoot, type EditorState, type NodeKey } from 'lexical'
import { useEffect, useState } from 'react'
import styles from './DocumentEditor.module.css'

type Heading = {
  key: NodeKey
  label: string
  level: number
}

export function Outline({
  id,
  initialIndex,
}: {
  id: string
  initialIndex?: number
}) {
  const [editor] = useLexicalComposerContext()
  const [headings, setHeadings] = useState<Heading[]>([])
  const [current, setCurrent] = useState<NodeKey | null>(null)

  useEffect(() => {
    function refresh(state: EditorState) {
      const next = state.read(() =>
        $getRoot()
          .getChildren()
          .flatMap((node) => {
            if (!$isHeadingNode(node)) return []
            const label = node.getTextContent().trim()
            return label
              ? [{ key: node.getKey(), label, level: Number(node.getTag()[1]) }]
              : []
          }),
      )
      setHeadings(next)
    }

    if (initialIndex !== undefined && initialIndex >= 0) {
      const nodeKey = editor
        .getEditorState()
        .read(() => $getRoot().getChildAtIndex(initialIndex)?.getKey())
      if (nodeKey) {
        setCurrent(nodeKey)
        if (!location.hash)
          editor
            .getElementByKey(nodeKey)
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    }
    refresh(editor.getEditorState())
    return editor.registerUpdateListener(
      ({ editorState, dirtyElements, dirtyLeaves }) => {
        if (dirtyElements.size || dirtyLeaves.size) refresh(editorState)
      },
    )
  }, [editor, initialIndex])

  return (
    <aside id={id} className={styles.outline} aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Оглавление</h2>
      {headings.length ? (
        <ol>
          {headings.map(({ key, label, level }) => (
            <li key={key}>
              <button
                type="button"
                aria-current={current === key ? 'location' : undefined}
                style={{
                  paddingInlineStart: `${0.45 + (level - 1) * 0.35}rem`,
                }}
                onClick={() => {
                  const element = editor.getElementByKey(key)
                  if (!element) return
                  setCurrent(key)
                  element.scrollIntoView({ block: 'nearest', inline: 'center' })
                }}
              >
                {label}
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p>Здесь появятся блоки со стилем заголовка.</p>
      )}
    </aside>
  )
}
