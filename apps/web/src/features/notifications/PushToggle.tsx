import { usePush } from './usePush.js'

const EXPLANATION: Record<string, string> = {
  unsupported: 'This browser cannot do push notifications.',
  unconfigured: 'This workspace has no push keys set up.',
  denied: 'Notifications are blocked in your browser settings.',
}

export function PushToggle() {
  const { status, error, enable, disable } = usePush()
  const explanation = EXPLANATION[status]

  if (explanation) {
    return (
      <p data-testid="push-status" data-state={status} className="text-xs text-neutral-500">
        {explanation}
      </p>
    )
  }

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        data-testid="push-toggle"
        data-state={status}
        onClick={() => void (status === 'on' ? disable() : enable())}
        className="rounded border border-neutral-300 px-2 py-1 text-xs"
      >
        {status === 'on' ? 'Turn off notifications' : 'Turn on notifications'}
      </button>
      {error && (
        <span role="alert" className="text-xs text-red-600">
          {error}
        </span>
      )}
    </div>
  )
}
