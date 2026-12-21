'use client';

import * as React from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { Button } from './ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu.tsx';
import { THEME_OPTIONS, useTheme, type ThemePreference } from '../lib/theme.tsx';

const THEME_ICONS = {
  light: Sun,
  dark: Moon,
  system: Monitor,
} as const;

const THEME_LABELS: Record<ThemePreference, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
};

export function ThemeMenu() {
  const { preference, resolvedTheme, setPreference } = useTheme();
  const CurrentIcon = THEME_ICONS[preference];
  const currentLabel = preference === 'system' ? `System (${resolvedTheme})` : THEME_LABELS[preference];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="theme-menu__trigger"
          aria-label={`Theme: ${currentLabel}. Change theme`}
          title="Change theme"
          data-testid="theme-menu-trigger"
        >
          <CurrentIcon className="shrink-0" size={18} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="theme-menu__content">
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={preference}
          onValueChange={(value) => setPreference(value as ThemePreference)}
        >
          {THEME_OPTIONS.map((option) => {
            const OptionIcon = THEME_ICONS[option.value];
            return (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                <OptionIcon size={16} strokeWidth={1.75} aria-hidden="true" />
                <span>{option.label}</span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ThemeOptions({ className }: { className?: string }) {
  const { preference, setPreference } = useTheme();

  return (
    <div className={['theme-options', className].filter(Boolean).join(' ')} role="group" aria-label="Theme">
      <p className="theme-options__label">Theme</p>
      <div className="theme-options__buttons">
        {THEME_OPTIONS.map((option) => {
          const OptionIcon = THEME_ICONS[option.value];
          return (
            <button
              key={option.value}
              type="button"
              className="theme-option"
              aria-pressed={preference === option.value}
              onClick={() => setPreference(option.value)}
            >
              <OptionIcon className="shrink-0" size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
