import {
  forwardRef,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { ChevronDown } from 'lucide-react'
import { Dropdown, type DropdownItem } from '@/components/ui/Dropdown'
import {
  FIELD_BASE_CLASSES,
  FIELD_SIZE_CLASSES,
  fieldStateClasses,
  type FieldSize,
} from '@/components/ui/Input'
import { cx } from '@/lib/cx'

export type DropdownFieldOption<T extends string = string> = DropdownItem<T>

export type DropdownFieldProps<T extends string = string> = {
  label: string
  labelHidden?: boolean
  options: ReadonlyArray<DropdownFieldOption<T>>
  value: T
  onChange: (value: T) => void
  placeholder?: string
  hint?: ReactNode
  error?: string
  required?: boolean
  size?: FieldSize
  mono?: boolean
  disabled?: boolean
  portal?: boolean
  align?: 'left' | 'right'
  placement?: 'bottom' | 'top'
  menuWidth?: CSSProperties['width']
  minMenuWidth?: number
  maxHeight?: CSSProperties['maxHeight']
  id?: string
  className?: string
  containerClassName?: string
}

type DropdownFieldTriggerProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  displayText: string
  isPlaceholder: boolean
  icon?: ReactNode
  size: FieldSize
  invalid: boolean
  mono: boolean
}

/**
 * `Dropdown` clones its trigger to attach `ref`, `aria-expanded`,
 * `aria-haspopup`, `aria-controls`, `onClick`, and `onKeyDown`. Wrapping the
 * trigger in `forwardRef` and spreading `...props` onto `<button>` ensures
 * opening, keyboard navigation, and focus restoration always work.
 */
export const DropdownFieldTrigger = forwardRef<HTMLButtonElement, DropdownFieldTriggerProps>(
  function DropdownFieldTrigger(
    {
      displayText,
      isPlaceholder,
      icon,
      size,
      invalid,
      mono,
      className,
      disabled,
      ...props
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type="button"
        disabled={disabled}
        className={cx(
          FIELD_BASE_CLASSES,
          FIELD_SIZE_CLASSES[size],
          fieldStateClasses(invalid),
          'group flex items-center justify-between gap-2 text-left cursor-pointer',
          !invalid && 'aria-expanded:border-[var(--color-border-focus)] aria-expanded:shadow-[var(--shadow-focus-ring)]',
          className,
        )}
        {...props}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {icon && (
            <span className="flex shrink-0 items-center text-[var(--color-text-secondary)]">
              {icon}
            </span>
          )}
          <span
            className={cx(
              'min-w-0 flex-1 truncate',
              isPlaceholder && 'text-[var(--color-text-tertiary)]',
              mono && 'font-mono tabular-nums',
            )}
          >
            {displayText}
          </span>
        </span>
        <ChevronDown
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className="shrink-0 text-[var(--color-text-tertiary)] transition-transform duration-150 group-aria-expanded:rotate-180"
        />
      </button>
    )
  },
)

export function DropdownField<T extends string = string>({
  label,
  labelHidden = false,
  options,
  value,
  onChange,
  placeholder,
  hint,
  error,
  required = false,
  size = 'lg',
  mono = false,
  disabled = false,
  portal = true,
  align = 'left',
  placement = 'bottom',
  menuWidth,
  minMenuWidth,
  maxHeight = 280,
  id,
  className,
  containerClassName,
}: DropdownFieldProps<T>) {
  const generatedId = useId()
  const fieldId = id ?? generatedId
  const hintId = `${fieldId}-hint`
  const errorId = `${fieldId}-error`
  const describedBy = error ? errorId : hint ? hintId : undefined

  const wrapperRef = useRef<HTMLDivElement>(null)
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null)

  const items = useMemo(() => [...options], [options])
  const hasDescriptions = useMemo(() => options.some((option) => Boolean(option.description)), [options])
  const selected = options.find((option) => option.value === value)
  const displayText = selected?.label ?? placeholder ?? String(value)
  const isPlaceholder = !selected || (value === '' && Boolean(placeholder) && selected.label === placeholder)

  const syncWidth = useCallback(() => {
    if (menuWidth !== undefined) return
    const width = wrapperRef.current?.getBoundingClientRect().width ?? 0
    if (width > 0) setMeasuredWidth(Math.round(width))
  }, [menuWidth])

  const fallbackMinWidth = minMenuWidth ?? (hasDescriptions ? 280 : 200)
  const resolvedMenuWidth = menuWidth ?? (measuredWidth ? Math.max(measuredWidth, fallbackMinWidth) : fallbackMinWidth)

  const trigger = (
    <DropdownFieldTrigger
      id={fieldId}
      displayText={displayText}
      isPlaceholder={isPlaceholder}
      icon={selected?.icon}
      size={size}
      invalid={Boolean(error)}
      mono={mono}
      disabled={disabled}
      aria-label={labelHidden ? label : undefined}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy}
      className={className}
      onPointerDown={syncWidth}
      onClick={syncWidth}
      onFocus={syncWidth}
    />
  )

  return (
    <div ref={wrapperRef} className={cx('flex flex-col gap-1', containerClassName)}>
      {!labelHidden && (
        <label htmlFor={fieldId} className="text-sm font-medium text-[var(--color-text-primary)]">
          {label}
          {required && <span className="ml-0.5 text-[var(--color-error)]">*</span>}
        </label>
      )}
      {disabled ? (
        trigger
      ) : (
        <Dropdown<T>
          items={items}
          value={value}
          onChange={onChange}
          label={label}
          width={resolvedMenuWidth}
          maxHeight={maxHeight}
          align={align}
          placement={placement}
          portal={portal}
          className="w-full"
          trigger={trigger}
        />
      )}
      {error
        ? <p id={errorId} role="alert" className="text-xs text-[var(--color-error)]">{error}</p>
        : hint
          ? <p id={hintId} className="text-xs text-[var(--color-text-tertiary)]">{hint}</p>
          : null}
    </div>
  )
}
