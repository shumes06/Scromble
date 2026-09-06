import { useState } from 'react'
import type { Channel, SessionUser } from '@scromble/shared'
import { channelLabel, hasUnread } from '@scromble/shared'
import { ApiError } from '../../lib/api.js'
import { channelPath, navigate } from '../../lib/route.js'
import { useConnection } from '../../lib/socket.js'
import { NewDm } from '../dms/NewDm.js'
import { PresenceDot } from '../presence/PresenceDot.js'
import { useChannels, useCreateChannel } from './useChannels.js'

function ConnectionDot() {
  const connected = useConnection((s) => s.connected)
  return (
    <span
      data-testid="connection"
      data-connected={connected}
      title={connected ? 'Live' : 'Reconnecting…'}
      className={`inline-block size-2 rounded-full ${connected ? 'bg-green-500' : 'bg-amber-500'}`}
    />
  )
}

/**
 * The badge is where the unread rules become visible.
 *
 * A mention count always shows, because a mute means "I am not reading this room" rather
 * than "do not contact me" — that distinction is the phase's acceptance criterion, and
 * this is the half of it a person actually sees.
 */
function ChannelLink({
  channel,
  active,
  viewer,
}: {
  channel: Channel
  active: boolean
  viewer: SessionUser
}) {
  const bold = hasUnread(channel)
  const other = channel.dmMembers?.filter((m) => m.userId !== viewer.id)[0]

  return (
    <li>
      <a
        href={channelPath(channel.slug)}
        data-testid={`channel-${channel.slug}`}
        data-unread={channel.unreadCount}
        data-mentions={channel.mentionCount}
        data-muted={channel.muted}
        aria-current={active ? 'page' : undefined}
        onClick={(e) => {
          e.preventDefault()
          navigate(channelPath(channel.slug))
        }}
        className={`flex items-center gap-1 rounded px-2 py-1 text-sm ${
          active ? 'bg-neutral-200' : 'hover:bg-neutral-100'
        } ${bold ? 'font-semibold' : ''} ${channel.muted ? 'text-neutral-500' : ''}`}
      >
        {other ? (
          <PresenceDot userId={other.userId} />
        ) : (
          <span className="text-neutral-400">{channel.kind === 'private' ? '🔒' : '#'}</span>
        )}
        <span className="truncate">{channelLabel(channel, viewer.id)}</span>
        {channel.archivedAt && <span className="text-xs text-neutral-400">archived</span>}

        {channel.mentionCount > 0 && (
          <span
            data-testid="mention-badge"
            className="ml-auto rounded-full bg-red-600 px-1.5 text-xs font-medium text-white"
          >
            {channel.mentionCount}
          </span>
        )}
        {channel.mentionCount === 0 && bold && (
          <span
            data-testid="unread-badge"
            className="ml-auto rounded-full bg-neutral-700 px-1.5 text-xs font-medium text-white"
          >
            {channel.unreadCount}
          </span>
        )}
      </a>
    </li>
  )
}

function NewChannelForm() {
  const [name, setName] = useState('')
  const [priv, setPriv] = useState(false)
  const create = useCreateChannel()

  const slugify = (value: string) =>
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)

  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault()
        const slug = slugify(name)
        if (!slug) return
        create.mutate(
          { slug, name: name.trim(), kind: priv ? 'private' : 'public' },
          {
            onSuccess: (channel) => {
              setName('')
              navigate(channelPath(channel.slug))
            },
          },
        )
      }}
    >
      <input
        aria-label="New channel name"
        placeholder="New channel"
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="rounded border border-neutral-300 px-2 py-1 text-sm"
      />
      <label className="flex items-center gap-1 text-xs text-neutral-600">
        <input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} />
        Private
      </label>
      <button
        type="submit"
        disabled={create.isPending || !name.trim()}
        className="rounded bg-neutral-900 px-2 py-1 text-xs text-white disabled:opacity-50"
      >
        Create channel
      </button>
      {create.error && (
        <p role="alert" data-testid="create-channel-error" className="text-xs text-red-600">
          {create.error instanceof ApiError ? create.error.message : 'Could not create channel'}
        </p>
      )}
    </form>
  )
}

export function ChannelSidebar({
  activeSlug,
  viewer,
}: {
  activeSlug: string | null
  viewer: SessionUser
}) {
  const channels = useChannels()

  const all = channels.data ?? []
  const dms = all.filter((c) => c.dmMembers !== null)
  const mine = all.filter((c) => c.joined && c.dmMembers === null)
  const others = all.filter((c) => !c.joined && c.dmMembers === null)

  return (
    <nav className="flex w-56 shrink-0 flex-col gap-4 border-r border-neutral-200 p-3">
      <div className="flex items-center gap-2 text-sm font-semibold">
        Scromble <ConnectionDot />
      </div>

      <div>
        <h2 className="px-2 pb-1 text-xs uppercase tracking-wide text-neutral-500">Channels</h2>
        <ul data-testid="joined-channels">
          {mine.map((channel) => (
            <ChannelLink
              key={channel.id}
              channel={channel}
              active={channel.slug === activeSlug}
              viewer={viewer}
            />
          ))}
        </ul>
      </div>

      {others.length > 0 && (
        <div>
          <h2 className="px-2 pb-1 text-xs uppercase tracking-wide text-neutral-500">Browse</h2>
          <ul data-testid="other-channels">
            {others.map((channel) => (
              <ChannelLink
                key={channel.id}
                channel={channel}
                active={channel.slug === activeSlug}
                viewer={viewer}
              />
            ))}
          </ul>
        </div>
      )}

      <div>
        <h2 className="px-2 pb-1 text-xs uppercase tracking-wide text-neutral-500">
          Direct messages
        </h2>
        <ul data-testid="dm-channels">
          {dms.map((channel) => (
            <ChannelLink
              key={channel.id}
              channel={channel}
              active={channel.slug === activeSlug}
              viewer={viewer}
            />
          ))}
        </ul>
        <details className="px-2 pt-1">
          <summary data-testid="new-dm-toggle" className="cursor-pointer text-xs text-neutral-600">
            New message
          </summary>
          <div className="pt-2">
            <NewDm viewer={viewer} />
          </div>
        </details>
      </div>

      <NewChannelForm />
    </nav>
  )
}
