import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { Minus, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

/**
 * A number with − / + buttons, that can also be typed (committed on Enter or blur, Escape goes back; ↑/↓ step). Shown
 * with `decimals` places, so a gap reads "2.0" rather than "2". `derived` shows a value that comes from elsewhere (the
 * song, the setlist) in a quieter colour; stepping or typing sets one here. `zero` names 0 (e.g. "Off").
 */
export function NumberStepper({ label, value, min, max, step, decimals = 0, unit, derived, zero, onChange }: {
  label: string
  value: number
  min: number
  max: number
  step: number
  decimals?: number
  /** Written after the field ("s", "BPM"). */
  unit?: string
  derived?: boolean
  zero?: string
  onChange: (value: number) => void
}) {
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step))
  const format = (v: number) => (zero && v === 0 ? zero : v.toFixed(decimals))
  const shown = format(value)
  const [draft, setDraft] = useState(shown)
  const [invalid, setInvalid] = useState(false)
  const focused = useRef(false)
  const settled = useRef(false)
  useEffect(() => {
    if (!focused.current) setDraft(shown)
  }, [shown])

  const set = (v: number) => {
    const c = Number(clamp(v).toFixed(Math.max(decimals, 2)))
    setDraft(format(c))
    if (c !== value || derived) onChange(c)
  }
  const commit = () => {
    const t = draft.trim().replace(",", ".")
    const n = zero && t.toLowerCase() === zero.toLowerCase() ? 0 : Number(t)
    if (!t || !Number.isFinite(n)) {
      setInvalid(true)
      window.setTimeout(() => setInvalid(false), 600)
      setDraft(shown)
      return
    }
    if (format(clamp(n)) !== shown || derived) set(n)
    else setDraft(shown)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation()
    if (e.key === "Enter") {
      commit()
      settled.current = true
      e.currentTarget.blur()
    } else if (e.key === "Escape") {
      setDraft(shown)
      settled.current = true
      e.currentTarget.blur()
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault()
      set(value + (e.key === "ArrowUp" ? step : -step))
    }
  }

  return (
    <div role="group" aria-label={label} className="flex items-center gap-1.5">
      <Button variant="secondary" size="icon" aria-label={`Less: ${label}`} disabled={value <= min} onClick={() => set(value - step)}><Minus /></Button>
      <Input
        aria-label={label}
        inputMode="decimal"
        autoComplete="off"
        variant="value"
        derived={derived}
        className="w-16"
        value={draft}
        aria-invalid={invalid || undefined}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => {
          focused.current = true
          e.target.select()
        }}
        onBlur={() => {
          focused.current = false
          if (settled.current) settled.current = false
          else commit()
        }}
        onKeyDown={onKeyDown}
      />
      {unit && <span className="w-8 text-sm text-muted-foreground">{zero && value === 0 ? "" : unit}</span>}
      <Button variant="secondary" size="icon" aria-label={`More: ${label}`} disabled={value >= max} onClick={() => set(value + step)}><Plus /></Button>
    </div>
  )
}
