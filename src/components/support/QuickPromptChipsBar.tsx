export interface QuickPromptChipsBarProps {
  prompts: readonly string[]
  disabled?: boolean
  compact?: boolean
  onSelect: (prompt: string) => void
}

/**
 * Horizontal-scroll quick-prompt chips bar mounted above the pre-sales composer.
 * Clicking a chip fills and focuses the composer textarea (NEVER auto-sends or creates an empty
 * conversation), keeping keyboard focus outlines visible and preventing horizontal page overflow.
 */
export default function QuickPromptChipsBar({
  prompts,
  disabled = false,
  compact = false,
  onSelect,
}: QuickPromptChipsBarProps) {
  if (prompts.length === 0) return null

  return (
    <div
      className="min-w-0 w-full overflow-x-auto hide-scrollbar"
      role="region"
      aria-label="快捷提问"
      data-testid="presales-quick-prompts"
    >
      <div className="flex items-center gap-1.5 py-0.5 pr-2 w-max min-w-full">
        {prompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            disabled={disabled}
            onClick={() => onSelect(prompt)}
            className={`shrink-0 whitespace-nowrap rounded-full border border-[var(--color-border)] bg-[var(--color-background)] ${
              compact ? 'px-2.5 py-1 text-[11.5px] leading-4' : 'px-3 py-1.5 text-xs leading-4'
            } font-medium text-[var(--color-text)] hover:border-[var(--color-primary-border-subtle)] hover:bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] hover:text-[var(--color-chat-action)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]`}
            title={prompt}
            data-testid="presales-quick-prompt-chip"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  )
}
