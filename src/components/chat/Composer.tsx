import { useRef, useState } from 'react'
import { ArrowUp, Square } from 'lucide-react'
import { MAX_MESSAGE_CHARS } from '../../../convex/shared/chat'

export function Composer({
  onSend,
  onStop,
  busy = false,
  disabled = false,
  autoFocus = false,
  placeholder = 'Describe the property you want…',
}: {
  onSend: (text: string) => void | Promise<void>
  onStop?: () => void
  busy?: boolean
  disabled?: boolean
  autoFocus?: boolean
  placeholder?: string
}) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const canSend = !busy && !disabled && text.trim().length > 0

  const submit = async () => {
    if (!canSend) return
    const value = text.trim()
    setText('')
    if (ref.current) ref.current.style.height = ''
    await onSend(value)
  }

  return (
    <form
      className="glass flex items-end gap-2 p-2 focus-within:border-[var(--line-strong)]"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <label className="sr-only" htmlFor="composer">
        Message
      </label>
      <textarea
        id="composer"
        ref={ref}
        rows={1}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the composer is the page's main control
        autoFocus={autoFocus}
        value={text}
        maxLength={MAX_MESSAGE_CHARS}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value)
          e.target.style.height = ''
          e.target.style.height = `${Math.min(e.target.scrollHeight, 200)}px`
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          }
        }}
        className="max-h-[200px] min-h-[40px] flex-1 resize-none border-0 bg-transparent px-2 py-2 text-[15px] text-[var(--ink)] outline-none placeholder:text-[var(--ink-faint)]"
      />
      {busy && onStop ? (
        <button
          type="button"
          className="btn btn-icon size-9"
          onClick={onStop}
          aria-label="Stop the reply"
        >
          <Square size={14} />
        </button>
      ) : (
        <button
          type="submit"
          className="btn btn-primary btn-icon size-9"
          disabled={!canSend}
          aria-label="Send"
        >
          <ArrowUp size={16} />
        </button>
      )}
    </form>
  )
}
