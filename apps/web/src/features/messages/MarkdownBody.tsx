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

/**
 * Highlighting is decided per viewer: the same message shows a plain mention of somebody
 * else and a marked one of you. That is why the message payload carries no "mentions me"
 * flag — it goes to everybody, so it cannot carry an answer that differs per person.
 */
function renderInline(nodes: Inline[], ctx: MentionContext): ReactNode {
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
      case 'mention': {
        const everyone = node.handle === 'channel' || node.handle === 'here'
        const isMe = everyone || node.handle === ctx.viewerHandle.toLowerCase()
        const known = everyone || ctx.knownHandles.has(node.handle)
        // A name nobody in the workspace has is just text somebody typed.
        if (!known) return <Fragment key={i}>@{node.handle}</Fragment>

        return (
          <span
            key={i}
            data-testid="mention"
            data-mention={node.handle}
            data-me={isMe}
            className={
              isMe
                ? 'rounded bg-amber-100 px-1 font-medium text-amber-900'
                : 'rounded px-0.5 font-medium text-blue-700'
            }
          >
            @{ctx.displayFor(node.handle)}
          </span>
        )
      }
      case 'strong':
        return <strong key={i}>{renderInline(node.children, ctx)}</strong>
      case 'em':
        return <em key={i}>{renderInline(node.children, ctx)}</em>
      case 'strike':
        return <s key={i}>{renderInline(node.children, ctx)}</s>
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
            {renderInline(node.children, ctx)}
          </a>
        )
    }
  })
}

export type MentionContext = {
  viewerHandle: string
  knownHandles: ReadonlySet<string>
  displayFor: (handle: string) => string
}

function renderBlock(block: Block, key: number, ctx: MentionContext): ReactNode {
  switch (block.kind) {
    case 'paragraph':
      return (
        <p key={key} className="whitespace-pre-wrap break-words">
          {renderInline(block.children, ctx)}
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
          {block.children.map((child, i) => renderBlock(child, i, ctx))}
        </blockquote>
      )
    case 'list': {
      const items = block.items.map((item, i) => <li key={i}>{renderInline(item, ctx)}</li>)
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

export function MarkdownBody({ source, mentions }: { source: string; mentions: MentionContext }) {
  const blocks = parseMarkdown(source)
  return (
    <div className="flex flex-col gap-1">
      {blocks.map((block, i) => renderBlock(block, i, mentions))}
    </div>
  )
}
