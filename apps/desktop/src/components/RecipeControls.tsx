import type { Recipe } from '../lib/recipes.ts';

/** "What the controls do" for an example pedal: on Home, and next to the virtual pedal once it is open. */
export function RecipeControls({
  recipe,
  testId,
  className = '',
}: {
  recipe: Recipe;
  testId: string;
  className?: string;
}) {
  return (
    <div className={`recipe-controls ${className}`.trim()} data-testid={testId}>
      <h4 className="recipe-controls-title">What the controls do</h4>
      <dl>
        {recipe.controls.map((c) => (
          <div key={c.control} className="recipe-control">
            <dt>{c.control}</dt>
            <dd>{c.does}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
