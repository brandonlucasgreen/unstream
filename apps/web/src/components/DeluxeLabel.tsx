/** Marks something that comes with the paid artist plan, wherever it sits among the free things. */
export function DeluxeLabel({ className = '' }: { className?: string }) {
  return (
    <span className={`text-xs font-normal text-link border border-border rounded-full px-2 ${className}`}>Deluxe</span>
  );
}
