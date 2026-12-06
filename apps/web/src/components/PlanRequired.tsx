import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

// What a paid-plan page says to an artist who isn't on the plan: what the feature would do, and
// the way to Manage Plan, where the plan is bought. The page shows what's already there (fans who
// joined, links made before the plan ended) under it, since those stay readable after a plan ends.

export function PlanRequired({ slug, children }: { slug: string; children: ReactNode }) {
  return (
    <p className="text-sm text-text-secondary">
      {children}{' '}
      <Link to={`/plan/${encodeURIComponent(slug)}`} className="text-link underline">Manage plan</Link>
    </p>
  );
}
