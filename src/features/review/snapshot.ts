import type { CommentAnchor, Version } from '../../shared/api/types'

type SnapshotNode = {
  type: string
  children?: SnapshotNode[]
  text?: string
  kind?: string
  value?: number
  tag?: string
}

export type TextBlock = { id: string; text: string; type: string }

function inlineText(node: SnapshotNode): string {
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'linebreak') return '\n'
  if (node.type === 'norma-image') return '\ufffc'
  return (node.children ?? [])
    .filter((child) => child.type !== 'list')
    .map(inlineText)
    .join('')
}

/** Matches the snapshot paths and UTF-16 offsets accepted by the comments API. */
export function textBlocks(content: Version['content']): TextBlock[] {
  const blocks: TextBlock[] = []
  function visit(node: SnapshotNode, id: string) {
    if (
      ['paragraph', 'heading', 'quote', 'norma-caption', 'listitem'].includes(
        node.type,
      )
    ) {
      const text = inlineText(node)
      if (text.trim()) blocks.push({ id, text, type: node.type })
    }
    node.children?.forEach((child, index) =>
      visit(child, id ? `${id}/${index}` : String(index)),
    )
  }
  visit(content.root, '')
  return blocks
}

export type ReviewQuote = { anchor: CommentAnchor; text: string }

function fragmentText(range: Range) {
  const content = range.cloneContents()
  content
    .querySelectorAll('ul, ol, [data-lexical-managed-linebreak]')
    .forEach((node) => node.remove())
  content
    .querySelectorAll('br,img')
    .forEach((node) =>
      node.replaceWith(node.tagName === 'BR' ? '\n' : '\ufffc'),
    )
  return content.textContent ?? ''
}

export function quoteRange(
  element: HTMLElement,
  anchor: CommentAnchor,
  quote: string,
) {
  const walker = document.createTreeWalker(
    element,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
        const el = node as Element
        if (el.matches('ol,ul,[data-lexical-managed-linebreak]'))
          return NodeFilter.FILTER_REJECT
        return el.matches('br,img')
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP
      },
    },
  )
  const range = document.createRange()
  let offset = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const isText = node.nodeType === Node.TEXT_NODE
    const next = offset + (isText ? (node.textContent ?? '').length : 1)
    if (offset <= anchor.offset_start && anchor.offset_start < next) {
      if (isText) range.setStart(node, anchor.offset_start - offset)
      else range.setStartBefore(node)
    }
    if (offset < anchor.offset_end && anchor.offset_end <= next) {
      if (isText) range.setEnd(node, anchor.offset_end - offset)
      else range.setEndAfter(node)
      return fragmentText(range) === quote ? range : null
    }
    offset = next
  }
  return null
}

export function selectedQuote(
  container: HTMLElement,
  blocks: TextBlock[],
): ReviewQuote | null {
  const selection = container.ownerDocument.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const parentBlock = (node: Node) => {
    const element = node instanceof HTMLElement ? node : node.parentElement
    const block = element?.closest<HTMLElement>('[data-review-block]')
    return block && container.contains(block) ? block : null
  }
  const start = parentBlock(range.startContainer)
  if (!start || start !== parentBlock(range.endContainer)) return null
  const block = blocks.find(({ id }) => id === start.dataset.reviewBlock)
  if (!block) return null
  const prefix = range.cloneRange()
  prefix.selectNodeContents(start)
  prefix.setEnd(range.startContainer, range.startOffset)
  const offset_start = fragmentText(prefix).length
  const text = fragmentText(range)
  const offset_end = offset_start + text.length
  if (
    !text.trim() ||
    text.length > 10000 ||
    block.text.slice(offset_start, offset_end) !== text
  )
    return null
  return { anchor: { block_id: block.id, offset_start, offset_end }, text }
}
