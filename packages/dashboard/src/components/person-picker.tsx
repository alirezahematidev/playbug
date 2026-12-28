import { useState } from 'react'
import { useJiraPeople } from '../lib/api'
import { useDebounced } from '../lib/debounce'
import { Picker, type PickerOption } from './ui/picker'

/**
 * Somebody in Jira, found by typing. Jira will not hand over the whole directory
 * — a blank query is its first page — so the search goes to Jira.
 *
 * `pinned` is the answers that are not people ("Anyone", "Unassigned"). They stay
 * at the top while nothing is typed and match on their own label once something is.
 */
export function PersonPicker({
  project,
  value,
  onChange,
  label,
  pinned,
  className,
}: {
  /** Whose Jira project they must be assignable in. */
  project: string
  value: string
  onChange: (value: string) => void
  label: string
  pinned: PickerOption[]
  className?: string
}) {
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<PickerOption | null>(null)
  const settled = useDebounced(query.trim(), 250)
  const people = useJiraPeople(project, settled)

  const needle = query.trim().toLowerCase()
  const options: PickerOption[] = [
    ...pinned.filter(option => option.label.toLowerCase().includes(needle)),
    ...(people.data ?? []).map(person => ({ value: person.name, label: person.displayName, hint: person.name })),
  ]

  return (
    <Picker
      label={label}
      className={className}
      multiple={false}
      options={options}
      value={[value]}
      onChange={([next = '']) => {
        setChosen(options.find(option => option.value === next) ?? null)
        onChange(next)
      }}
      onSearch={setQuery}
      loading={people.isFetching || settled !== query.trim()}
      chosenLabel={chosen?.value === value ? chosen.label : undefined}
      placeholder={label}
      empty={people.error ? (people.error as Error).message : 'Nobody assignable in this project'}
    />
  )
}
