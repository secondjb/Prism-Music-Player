import type { ReactNode } from 'react';
import { Slider as BaseSlider } from '@base-ui/react/slider';
import { cn } from '../../utils/cn';

export interface SliderMark {
  value: number;
  label?: string;
}

export interface SliderProps {
  value: number | number[];
  min?: number;
  max?: number;
  step?: number;
  marks?: SliderMark[] | boolean;
  valueLabelDisplay?: 'auto' | 'on' | 'off';
  valueLabelFormat?: (v: number) => ReactNode;
  onChange: (value: number | number[]) => void;
  onChangeCommitted?: (value: number | number[]) => void;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}

export function Slider({
  value,
  min = 0,
  max = 100,
  step = 1,
  marks,
  onChange,
  onChangeCommitted,
  disabled,
  className,
  'aria-label': ariaLabel,
}: SliderProps) {
  const isArray = Array.isArray(value);
  const thumbValues = isArray ? value : [value];
  const resolvedMarks: SliderMark[] = Array.isArray(marks) ? marks : [];
  const range = Math.max(max - min, 1);

  return (
    <div className={cn('relative w-full', resolvedMarks.length > 0 && 'pb-5', className)}>
      <BaseSlider.Root
        value={isArray ? value : value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={(nextValue) => {
          if (isArray) {
            onChange(Array.isArray(nextValue) ? nextValue : [nextValue]);
          } else {
            onChange(Array.isArray(nextValue) ? nextValue[0] : nextValue);
          }
        }}
        onValueCommitted={(nextValue) => {
          if (!onChangeCommitted) return;
          if (isArray) {
            onChangeCommitted(Array.isArray(nextValue) ? nextValue : [nextValue]);
          } else {
            onChangeCommitted(Array.isArray(nextValue) ? nextValue[0] : nextValue);
          }
        }}
        className="relative flex w-full touch-none select-none items-center py-2 data-[disabled]:opacity-50"
      >
        <BaseSlider.Control className="relative flex w-full cursor-pointer items-center">
          <BaseSlider.Track className="relative h-[4px] w-full rounded-full bg-white/15">
            <BaseSlider.Indicator className="h-[4px] rounded-full bg-accent" />
            {thumbValues.map((_, idx) => (
              <BaseSlider.Thumb
                key={idx}
                index={isArray ? idx : undefined}
                aria-label={ariaLabel}
                className={cn(
                  'h-[14px] w-[14px] rounded-full border-2 border-accent bg-white outline-none transition-shadow',
                  'hover:shadow-[0_0_0_6px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_25%,transparent)]',
                  'focus-visible:shadow-[0_0_0_6px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_25%,transparent)]',
                  'data-[dragging]:shadow-[0_0_0_6px_color-mix(in_srgb,var(--color-stop-1,#6366f1)_25%,transparent)]',
                )}
              />
            ))}
          </BaseSlider.Track>
        </BaseSlider.Control>
      </BaseSlider.Root>

      {resolvedMarks.length > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0">
          {resolvedMarks.map((mark) => {
            const pct = ((mark.value - min) / range) * 100;
            return (
              <div
                key={mark.value}
                style={{ left: `${pct}%` }}
                className="absolute -translate-x-1/2 text-[10px] text-white/50"
              >
                {mark.label}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
