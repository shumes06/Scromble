import { Fragment, type ReactNode } from 'react'
import type { Block, Inline } from './markdown.js'
import { parseMarkdown } from './markdown.js'

/**
 * Renders the parse tree as React elements.
 *
 * Note what is absent: `dangerouslySetInnerHTML`. Every node becomes an element or a
 * text child, so a message body cannot introduce markup at all and there is nothing to
 * sanitise. The parser already refused any href that is not http, https or mailto.
 */

function renderInline(nodes: Inline[]): ReactNode {
  return nodes.map((node, i) => {
    switch (node.kind) {
      case 'text':
        return <Fragment key={i}>{node.text}</Fragment>
      case 'code':
        return (
          <code key={i} className="rounded bg-neutral-100 px-1 py-0.5 font-mono text-[0.9em]">
            {node.text}
          </code>
        )
      case 'strong':
        return <strong key={i}>{renderInline(node.children)}</strong>
      case 'em':
        return <em key={i}>{renderInline(node.children)}</em>
      case 'strike':
        return <s key={i}>{renderInline(node.children)}</s>
      case 'link':
        return (
          <a
            key={i}
            href={node.href}
            target="_blank"
            // noopener stops the new tab reaching back through window.opener.
            rel="noopener noreferrer"
            className="text-blue-600 underline"
          >
            {renderInline(node.children)}
          </a>
        )
    }
  })
}

function renderBlock(block: Block, key: number): ReactNode {
  switch (block.kind) {
    case 'paragraph':
      return (
        <p key={key} className="whitespace-pre-wrap break-words">
          {renderInline(block.children)}
        </p>
      )
    case 'code':
      return (
        <pre
          key={key}
          data-lang={block.lang ?? undefined}
          className="overflow-x-auto rounded bg-neutral-100 p-2 font-mono text-xs"
        >
          <code>{block.text}</code>
        </pre>
      )
    case 'quote':
      return (
        <blockquote key={key} className="border-l-2 border-neutral-300 pl-2 text-neutral-600">
          {block.children.map(renderBlock)}
        </blockquote>
      )
    case 'list': {
      const items = block.items.map((item, i) => <li key={i}>{renderInline(item)}</li>)
      return block.ordered ? (
        <ol key={key} className="list-inside list-decimal">
          {items}
        </ol>
      ) : (
        <ul key={key} className="list-inside list-disc">
          {items}
        </ul>
      )
    }
  }
}

export function MarkdownBody({ source }: { source: string }) {
  const blocks = parseMarkdown(source)
  return <div className="flex flex-col gap-1">{blocks.map(renderBlock)}</div>
}
