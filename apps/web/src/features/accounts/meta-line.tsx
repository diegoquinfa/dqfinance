/** The mono metadata of a row, `a / b / c`: what is missing leaves no slash behind. */
export function MetaLine({ items }: { items: (string | false | null | undefined)[] }) {
  const shown = items.filter(Boolean)
  if (shown.length === 0) return null
  return (
    <span className="label-mono flex min-w-0 flex-wrap gap-y-1 text-muted-foreground tabular-nums">
      {shown.map((item, index) => (
        <span key={index}>
          {item}
          {/* After the item, so a wrapped line never opens with a slash. */}
          {index < shown.length - 1 && (
            <span aria-hidden className="mx-2 text-faint">
              /
            </span>
          )}
        </span>
      ))}
    </span>
  )
}
