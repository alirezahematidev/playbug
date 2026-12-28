import type { CaptureSettings, RedactionSettings } from '@playbug/core'
import { ListField } from '../components/list-field'
import { Notice } from '../components/notice'
import { Field, NumberInput, Toggle } from '../components/ui'
import { SectionForm, useSettingsSection } from './form'

export function CaptureForm() {
  const section = useSettingsSection()
  return (
    <SectionForm section={section}>
      {settings => {
        const { capture } = settings
        const change = (patch: Partial<CaptureSettings>) => section.change({ capture: { ...capture, ...patch } })
        return (
          <>
            <div className="grid divide-y divide-[var(--border)]">
              <Toggle
                checked={capture.recordDom}
                onChange={value => change({ recordDom: value })}
                label="Record the page"
                hint="The video-like replay. The heaviest part of a session: turn it off if sessions get large."
              />
              <Toggle
                checked={capture.recordNetwork}
                onChange={value => change({ recordNetwork: value })}
                label="Record requests"
                hint="Needed to reproduce a session on a dev server."
              />
              <Toggle
                checked={capture.recordConsole}
                onChange={value => change({ recordConsole: value })}
                label="Record the console"
              />
              <Toggle
                checked={capture.maskAllInputs}
                onChange={value => change({ maskAllInputs: value })}
                label="Hide what is typed"
                hint="Typed text shows as dots in the replay. On by default, because QA types real customer data."
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Keep from before Record"
                hint="So a bug can be reported after it was seen. Costs a snapshot of the page this often, on listed sites only. 0 turns it off."
              >
                <NumberInput
                  unit="seconds"
                  by={5}
                  max={300}
                  value={capture.bufferDomSeconds}
                  onChange={bufferDomSeconds => change({ bufferDomSeconds })}
                />
              </Field>
              <Field label="Largest body" hint="For each request or response. A longer one is cut.">
                <NumberInput
                  unit="KB"
                  scale={1024}
                  by={64}
                  min={1024}
                  max={4_194_304}
                  value={capture.maxBodyBytes}
                  onChange={maxBodyBytes => change({ maxBodyBytes })}
                />
              </Field>
              <Field
                label="Largest session"
                hint="Past this, bodies are dropped first and then the oldest part of the replay."
              >
                <NumberInput
                  unit="MB"
                  scale={1_048_576}
                  min={65_536}
                  max={67_108_864}
                  value={capture.maxCapsuleBytes}
                  onChange={maxCapsuleBytes => change({ maxCapsuleBytes })}
                />
              </Field>
            </div>
            <ListField
              label="Never record these addresses"
              hint="One per line, on every project: part of the address, or /a pattern/. Analytics belong here."
              value={capture.ignoreUrls}
              onChange={ignoreUrls => change({ ignoreUrls })}
              placeholder="google-analytics.com"
            />
          </>
        )
      }}
    </SectionForm>
  )
}

export function RedactionForm() {
  const section = useSettingsSection()
  return (
    <SectionForm section={section}>
      {settings => (
        <>
          <Notice>
            Passwords, tokens, cookies, card numbers, IBANs and similar are always removed in the browser, before
            anything is sent. That list cannot be shortened. Password, email and telephone fields are never recorded at
            all.
          </Notice>
          <RedactionFields
            value={settings.redaction}
            onChange={redaction => section.change({ redaction })}
            scope="on every project"
          />
        </>
      )}
    </SectionForm>
  )
}

/** Also part of a project, where it adds to the workspace's list. */
export function RedactionFields({
  value,
  onChange,
  scope,
}: {
  value: RedactionSettings
  onChange: (value: RedactionSettings) => void
  scope: string
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <ListField
        label="Also remove these fields"
        hint={`One per line, ${scope}. Matched in JSON and form bodies, in any case.`}
        value={value.extraKeys}
        onChange={extraKeys => onChange({ ...value, extraKeys })}
        placeholder="customerRef"
      />
      <ListField
        label="Also remove these headers"
        hint={`One per line, ${scope}.`}
        value={value.extraHeaders}
        onChange={extraHeaders => onChange({ ...value, extraHeaders })}
        placeholder="x-internal-trace"
      />
    </div>
  )
}
