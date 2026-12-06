import { useQueryClient } from '@tanstack/react-query'
import { LocaleSwitch } from '#/features/auth/locale-switch'
import { m, type Locale } from '#/shared/i18n'
import { CodeCombobox } from '#/shared/ui/code-combobox'
import { Field, FieldDescription, FieldError, FieldLabel } from '#/shared/ui/field'
import { Eyebrow } from '#/shared/ui/page'
import { useUpdateSettings } from '../settings-api'

/** Every zone the browser knows, plus the saved one when this browser's list lacks it (UTC, often). */
const timeZoneItems = (current: string) =>
  [...new Set([...Intl.supportedValuesOf('timeZone'), current])].sort().map((zone) => ({ code: zone, label: zone }))

/** Language and timezone: the preferences that sit beside the currencies. */
export function PreferencesSection({
  timezone,
  persistLocale,
}: {
  timezone: string
  persistLocale: (locale: Locale) => Promise<unknown>
}) {
  const saveTimezone = useUpdateSettings()
  const queryClient = useQueryClient()

  return (
    <div className="grid content-start min-w-0 gap-6 lg:col-span-5">
      <h3>
        <Eyebrow>{m.settings_preferences()}</Eyebrow>
      </h3>
      <LocaleSwitch id="settings-language" persist={persistLocale} />
      <Field>
        <FieldLabel htmlFor="settings-timezone">{m.label_timezone()}</FieldLabel>
        <CodeCombobox
          id="settings-timezone"
          items={timeZoneItems(timezone)}
          value={timezone}
          onValueChange={(timezone) =>
            saveTimezone.mutate({ timezone }, {
              onSuccess: () => {
                for (const key of [
                  'transactions', 'import-preview', 'counterparties', 'recurring-expenses',
                  'budgets', 'savings-goals', 'expected-incomes', 'safe-to-spend', 'forecast',
                ]) void queryClient.invalidateQueries({ queryKey: [key] })
              },
            })
          }
        />
        <FieldDescription>{m.settings_timezone_hint()}</FieldDescription>
        <FieldError>{saveTimezone.error?.message}</FieldError>
      </Field>
    </div>
  )
}
