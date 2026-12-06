import { Edit, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PredictedMeal } from "@/lib/predictedMeals";
import type { MealWeightUnit } from "@/schema";
import { CalorieCalculator } from "@/utils/CalorieCalculator";

interface PredictedMealRowProps {
  meal: PredictedMeal;
  preferredUnit: MealWeightUnit;
  /** Log the meal as predicted, at the current time. */
  onAccept: () => void;
  /**
   * Open the meal sheet with the prediction filled in: at the predicted time when that is
   * more than two hours ago, otherwise at the current time.
   */
  onEdit: () => void;
  /** Hide the prediction for the rest of the day. */
  onDismiss: () => void;
}

/**
 * A meal the day is expected to hold, shown in the meal list until it is logged or
 * dismissed. It is not a meal: nothing here counts toward the day's totals.
 */
export function PredictedMealRow({
  meal,
  preferredUnit,
  onAccept,
  onEdit,
  onDismiss,
}: PredictedMealRowProps) {
  const weight = CalorieCalculator.getFormattedWeight(meal, preferredUnit);
  const time = CalorieCalculator.formatTimeForDisplay(meal.timestamp);
  const calories = `${meal.totalCalories.toFixed(1)} cal`;
  // The same buttons and icons as a logged row, in the same place.
  const iconButton = "h-8 w-7 p-0 touch-manipulation sm:h-9 sm:w-8";
  const icon = "h-3 w-3 sm:h-4 sm:w-4";

  return (
    <div
      data-testid="predicted-meal"
      className="flex items-center rounded-lg border border-dashed border-border-strong pr-3 text-muted-foreground"
    >
      <button
        type="button"
        onClick={onAccept}
        aria-label={`Log ${meal.foodName}, ${weight}, now. Predicted for ${time}, ${calories}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-3 text-left outline-none transition-colors hover:bg-muted/30 focus-visible:ring-[3px] focus-visible:ring-ring/50 touch-manipulation"
      >
        <span className="min-w-[60px] flex-shrink-0 text-xs font-medium sm:text-sm">
          {time}
          <span className="block text-[10px] font-normal leading-tight">Predicted</span>
        </span>
        {/* The same order and wrapping as a logged row. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm">
          <span>{meal.foodCategory}</span>
          <span className="font-medium" data-testid="predicted-food">
            {meal.foodName}
          </span>
          <span>{weight}</span>
          <span className="font-medium">{calories}</span>
        </span>
      </button>
      <div className="flex flex-shrink-0 gap-0.5">
        <Button
          variant="ghost"
          size="sm"
          onClick={onEdit}
          aria-label={`Change ${meal.foodName} before logging`}
          className={`${iconButton} text-muted-foreground hover:text-foreground`}
        >
          <Edit className={icon} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={onDismiss}
          aria-label={`Dismiss predicted ${meal.foodName}`}
          className={`${iconButton} text-destructive hover:text-destructive`}
        >
          <Trash2 className={icon} />
        </Button>
      </div>
    </div>
  );
}
