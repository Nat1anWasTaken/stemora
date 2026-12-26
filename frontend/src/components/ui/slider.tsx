import { useRef, useState, type PointerEvent } from "react"
import { Slider as SliderPrimitive } from "@base-ui/react/slider"
import { cn } from "@/lib/utils"

/** Must match the thumb's `size-4`: with edge alignment its centre travels the control's width minus this. */
const THUMB_PX = 16

function Slider({
  className,
  formatHint,
  defaultValue,
  value,
  min = 0,
  max = 100,
  ...props
}: SliderPrimitive.Root.Props & {
  /** Horizontal sliders: shows this text for the value under the mouse, above the track, before it is pressed and while dragging. */
  formatHint?: (value: number) => string
}) {
  const hintRef = useRef<HTMLSpanElement>(null)
  const [hint, setHint] = useState<string | null>(null)
  const trackHint = (e: PointerEvent<HTMLDivElement>) => {
    if (!formatHint || props.disabled || e.pointerType !== "mouse") return
    const box = e.currentTarget.getBoundingClientRect()
    const travel = box.width - THUMB_PX
    if (travel <= 0) return
    const x = Math.min(travel, Math.max(0, e.clientX - box.left - THUMB_PX / 2))
    hintRef.current?.style.setProperty("--hint-x", `${x + THUMB_PX / 2}px`)
    setHint(formatHint(min + (x / travel) * (max - min)))
  }

  const _values = Array.isArray(value)
    ? value
    : Array.isArray(defaultValue)
      ? defaultValue
      : typeof value === "number" || typeof defaultValue === "number"
        ? [0]
        : [min, max]

  return (
    <SliderPrimitive.Root
      className={cn("data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full", className)}
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      thumbAlignment="edge"
      {...props}
    >
      <SliderPrimitive.Control
        onPointerMove={trackHint}
        onPointerLeave={() => setHint(null)}
        className="group/slider relative flex min-h-6 w-full cursor-pointer touch-none items-center select-none data-disabled:pointer-events-none data-disabled:opacity-50 pointer-coarse:min-h-11 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-40 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col"
      >
        <SliderPrimitive.Track
          data-slot="slider-track"
          className="relative grow overflow-hidden rounded-full bg-muted transition-[height,background-color] duration-150 select-none group-hover/slider:bg-accent group-data-dragging/slider:bg-accent data-[orientation=horizontal]:h-1.5 data-[orientation=horizontal]:group-hover/slider:h-2 data-[orientation=horizontal]:group-data-dragging/slider:h-2 data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-1"
        >
          <SliderPrimitive.Indicator
            data-slot="slider-range"
            className="bg-stem select-none data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full"
          />
        </SliderPrimitive.Track>
        {Array.from({ length: _values.length }, (_, index) => (
          <SliderPrimitive.Thumb
            data-slot="slider-thumb"
            key={index}
            className="relative block size-4 shrink-0 rounded-full border-0 bg-foreground shadow-md ring-stem/40 transition-[color,box-shadow] select-none after:absolute after:-inset-3 group-hover/slider:ring-3 group-data-dragging/slider:ring-6 has-focus-visible:ring-3 has-focus-visible:ring-stem disabled:pointer-events-none disabled:opacity-50"
          />
        ))}
        {formatHint && (
          <span
            ref={hintRef}
            aria-hidden
            data-visible={hint !== null || undefined}
            className="pointer-events-none absolute bottom-full left-(--hint-x) z-10 -translate-x-1/2 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground tabular-nums opacity-0 shadow-md transition-opacity data-visible:opacity-100"
          >
            {hint}
          </span>
        )}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  )
}

export { Slider }
