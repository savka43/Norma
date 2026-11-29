// @vitest-environment jsdom

import { describe, expect, it } from 'vitest'
import type { Version } from '../../shared/api/types'
import { quoteRange, selectedQuote, textBlocks } from './snapshot'

const format = {
  version: 1,
  direction: null,
  indent: 0,
  format: '',
  textFormat: 0,
  textStyle: '',
} as const
const span = (text: string) =>
  ({
    type: 'text',
    version: 1,
    text,
    format: 0,
    detail: 0,
    mode: 'normal',
    style: '',
  }) as const

describe('review anchors', () => {
  it('keeps nested paths and the UTF-16 offsets sent to the comments API', () => {
    const content: Version['content'] = {
      root: {
        ...format,
        type: 'root',
        children: [
          {
            ...format,
            type: 'paragraph',
            children: [
              span('А😀'),
              { type: 'linebreak', version: 1 },
              {
                type: 'norma-image',
                version: 1,
                asset_id: '00000000-0000-4000-8000-000000000001',
                alt_text: 'Рисунок',
              },
              span('Текст'),
            ],
          },
          {
            ...format,
            type: 'table',
            children: [
              {
                ...format,
                type: 'tablerow',
                children: [
                  {
                    ...format,
                    type: 'tablecell',
                    headerState: 0,
                    colSpan: 1,
                    rowSpan: 1,
                    backgroundColor: null,
                    children: [
                      {
                        ...format,
                        type: 'paragraph',
                        children: [span('Ячейка')],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    }
    const blocks = textBlocks(content)
    expect(blocks.map(({ id, text }) => [id, text])).toEqual([
      ['0', 'А😀\n\ufffcТекст'],
      ['1/0/0/0', 'Ячейка'],
    ])
    expect(blocks[0].text.slice(1, 3)).toBe('😀')
  })

  it('anchors a browser selection after a surrogate pair and rejects multiple blocks', () => {
    const container = document.createElement('div')
    const paragraph = document.createElement('p')
    paragraph.dataset.reviewBlock = '2/0'
    const token = document.createElement('span')
    token.textContent = '\ufffc'
    const text = document.createTextNode('Глава')
    paragraph.append('А😀', token, text)
    const next = document.createElement('p')
    next.dataset.reviewBlock = '3'
    next.textContent = 'Граница'
    container.append(paragraph, next)
    document.body.append(container)
    const blocks = [
      { id: '2/0', type: 'paragraph', text: 'А😀\ufffcГлава' },
      { id: '3', type: 'paragraph', text: 'Граница' },
    ]
    const selection = window.getSelection()!
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 5)
    selection.addRange(range)
    expect(selectedQuote(container, blocks)).toEqual({
      anchor: { block_id: '2/0', offset_start: 4, offset_end: 9 },
      text: 'Глава',
    })
    range.setEnd(next.firstChild!, 2)
    expect(selectedQuote(container, blocks)).toBeNull()
    selection.removeAllRanges()
    container.remove()
  })
  it('round-trips a quote across an image and a line break on the A4 sheet', () => {
    const container = document.createElement('div')
    container.innerHTML =
      '<p data-review-block="0">А😀<span><img alt="Рисунок"></span><br><b>Текст</b></p>'
    document.body.append(container)
    const element = container.firstElementChild as HTMLElement
    const anchor = { block_id: '0', offset_start: 1, offset_end: 9 }
    const quote = '😀\ufffc\nТекс'
    const range = quoteRange(element, anchor, quote)!
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(
      selectedQuote(container, [
        { id: '0', type: 'paragraph', text: 'А😀\ufffc\nТекст' },
      ]),
    ).toEqual({ anchor, text: quote })
    selection.removeAllRanges()
    container.remove()
  })
})
