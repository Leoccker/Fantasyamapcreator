// A styled <select>: Firefox can't style the native list, so the list is a popover of our own.
// Takes the same <option>/<optgroup> children and onChange shape as the native element.
import { Children, isValidElement, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react'

interface Props {
  value: string | number
  onChange(e: { target: { value: string } }): void
  children: ReactNode
  ref?: Ref<HTMLButtonElement>
}

type Item = { value: string; label: ReactNode; group?: string }

function readOptions(children: ReactNode, group?: string): Item[] {
  return Children.toArray(children).flatMap((c) => {
    if (!isValidElement<{ value?: string | number; label?: string; children?: ReactNode }>(c)) return []
    if (c.type === 'option') return [{ value: String(c.props.value), label: c.props.children, group }]
    return readOptions(c.props.children, c.type === 'optgroup' ? c.props.label : group)
  })
}

function onListKey(e: KeyboardEvent<HTMLDivElement>) {
  // Closing first hands focus back to the trigger, so Tab then moves on from there.
  if (e.key === 'Tab') return e.currentTarget.hidePopover()
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')]
  const i = all.indexOf(document.activeElement as HTMLElement)
  let next: HTMLElement | undefined
  if (e.key === 'ArrowDown') next = all[Math.min(i + 1, all.length - 1)]
  else if (e.key === 'ArrowUp') next = all[Math.max(i - 1, 0)]
  else if (e.key === 'Home') next = all[0]
  else if (e.key === 'End') next = all[all.length - 1]
  else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey) {
    const letter = e.key.toLocaleLowerCase()
    next = [...all.slice(i + 1), ...all.slice(0, i + 1)].find((o) => o.textContent!.toLocaleLowerCase().startsWith(letter))
  } else return
  e.preventDefault()
  next?.focus()
}

export function Select({ value, onChange, children, ref }: Props) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const own = useRef<HTMLButtonElement | null>(null)
  // A click on the label's text (or the list inside it) must not reach the field: it would reopen the list.
  useEffect(() => {
    const label = own.current?.closest('label')
    if (!label) return
    const stop = (e: MouseEvent) => {
      if (!own.current!.contains(e.target as Node)) e.preventDefault()
    }
    label.addEventListener('click', stop)
    return () => label.removeEventListener('click', stop)
  }, [])
  const options = readOptions(children)
  const current = options.find((o) => o.value === String(value)) ?? options[0]

  const option = (o: Item) => (
    <button
      key={o.value}
      type="button"
      role="option"
      tabIndex={-1}
      aria-selected={o === current}
      onClick={(e) => {
        e.currentTarget.closest<HTMLElement>('[popover]')!.hidePopover()
        if (o !== current) onChange({ target: { value: o.value } })
      }}
    >
      {o.label}
    </button>
  )

  return (
    <>
      <button
        ref={(el) => {
          own.current = el
          if (typeof ref === 'function') ref(el)
          else if (ref) ref.current = el
        }}
        type="button"
        className="select"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        popoverTarget={id}
        style={{ anchorName: `--${id}` } as CSSProperties}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          e.currentTarget.click()
        }}
      >
        <span>{current?.label}</span>
      </button>
      <div
        id={id}
        popover="auto"
        role="listbox"
        className="select-list"
        style={{ positionAnchor: `--${id}` } as CSSProperties}
        onKeyDown={onListKey}
        onToggle={(e) => {
          const opened = e.newState === 'open'
          setOpen(opened)
          if (opened) e.currentTarget.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
        }}
      >
        {[...new Set(options.map((o) => o.group))].map((group) => {
          const members = options.filter((o) => o.group === group).map(option)
          return group ? (
            <div key={group} role="group" aria-label={group}>
              <div className="select-group" aria-hidden="true">
                {group}
              </div>
              {members}
            </div>
          ) : (
            members
          )
        })}
      </div>
    </>
  )
}
