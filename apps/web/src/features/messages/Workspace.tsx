import type { SessionUser } from '@scromble/shared'
import { channelPath, navigate, usePath, channelSlugFrom } from '../../lib/route.js'
import { useChannels } from '../channels/useChannels.js'
import { ChannelSidebar } from '../channels/ChannelSidebar.js'
import { useRealtime } from '../realtime/useRealtime.js'
import { ChannelView } from './ChannelView.js'

/**
 * The signed-in app. The socket is opened here and nowhere else, and everything it
 * feeds has a REST route behind it — so a cold load renders the same workspace whether
 * or not the socket ever connects.
 */
export function Workspace({ viewer }: { viewer: SessionUser }) {
  useRealtime()

  const path = usePath()
  const slug = channelSlugFrom(path)
  const channels = useChannels()

  const active = slug ? channels.data?.find((c) => c.slug === slug) : undefined

  return (
    <div className="flex h-screen">
      <ChannelSidebar activeSlug={slug} viewer={viewer} />

      {active ? (
        <ChannelView key={active.id} channel={active} viewer={viewer} />
      ) : (
        <section className="flex flex-1 items-center justify-center p-8">
          {channels.isPending ? (
            <p className="text-sm text-neutral-500">Loading channels…</p>
          ) : slug ? (
            <p data-testid="no-such-channel" className="text-sm text-neutral-500">
              No channel called “{slug}”, or you cannot see it.
            </p>
          ) : (
            <div className="text-center text-sm text-neutral-500">
              <p>Pick a channel to start.</p>
              {channels.data?.[0] && (
                <button
                  type="button"
                  className="mt-2 underline"
                  onClick={() => navigate(channelPath(channels.data[0]!.slug))}
                >
                  Go to #{channels.data[0].name}
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
