import { type ReactNode, useState } from 'react'
import { Field, Textarea } from './ui'

const parse = (text: string): string[] =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)

/**
 * A list, typed one per line. The text is this field's own: rebuilt from the parsed list
 * on every keystroke, the empty line somebody has just started would vanish under them.
 */
export function ListField({
  label,
  hint,
  value,
  onChange,
  placeholder,
}: {
  label: string
  hint?: ReactNode
  value: string[]
  onChange: (value: string[]) => void
  placeholder?: string
}) {
  const [text, setText] = useState(value.join('\n'))
  // Changed from outside, such as by a save that tidied it up: what is typed no longer says it.
  const shown = parse(text).join('\n') === value.join('\n') ? text : value.join('\n')
  return (
    <Field label={label} hint={hint}>
      <Textarea
        value={shown}
        onChange={event => {
          setText(event.target.value)
          onChange(parse(event.target.value))
        }}
        placeholder={placeholder}
        spellCheck={false}
        dir="auto"
      />
    </Field>
  )
}
