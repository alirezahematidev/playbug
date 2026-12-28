import type { Project } from '../lib/api'
import { Select } from './ui'

/** Which project a screen is about. Not drawn when there is only one: that is not a choice. */
export function ProjectSelect({
  projects,
  value,
  onChange,
  all = true,
  className,
}: {
  projects: Project[]
  value: string | undefined
  onChange: (id: string | undefined) => void
  /** Whether "all of them" is an answer here. */
  all?: boolean
  className?: string
}) {
  if (projects.length < 2) return null
  return (
    <Select
      value={value ?? 'any'}
      onChange={next => onChange(next === 'any' ? undefined : next)}
      aria-label="Project"
      className={className}
      options={[
        ...(all ? [{ value: 'any', label: 'Every project' }] : []),
        ...projects.map(project => ({ value: project.id, label: project.name })),
      ]}
    />
  )
}
