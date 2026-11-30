import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useDb } from "jazz-tools/react";
import { DateTime } from "luxon";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { ChevronLeft, ChevronRight, Calendar, Trash2, Edit, Plus } from "lucide-react";
import { MealEntryForm } from "@/components/MealEntryForm";
import { MealFormHost } from "@/components/MealFormHost";
import { PredictedMealRow } from "@/components/PredictedMealRow";
import {
  PieChart,
  Pie,
  Cell,
  ResponsiveContainer,
  Legend,
  Tooltip,
  type PieLabelRenderProps,
} from "recharts";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { DailyPageErrorFallback } from "@/components/PageErrorFallback";
import { NetworkErrorHandler, ConnectionStatus } from "@/components/NetworkErrorHandler";
import { CalorieCalculator } from "../utils/CalorieCalculator";
import { UnitPreferenceManager } from "../utils/UnitPreferenceManager";
import { app } from "../../jazz/jazz.generated";
import { useAccount } from "@/lib/account";
import { useMealsIncludingDay, type Meal } from "@/lib/data";
import { nearestSlot, usePredictedMeals, type PredictedMeal } from "@/lib/predictedMeals";
import { useOnReturnAfterAway } from "@/hooks/useOnReturnAfterAway";

/**
 * Meals in time order (KTD10): by the instant each verbatim timestamp parses to.
 * Ties fall back to the row id: creation order for rows logged here, arbitrary but
 * stable for copied rows, whose ids are hashes (KTD5).
 */
function byTime(a: Meal, b: Meal) {
  const diff = DateTime.fromISO(a.timestamp).toMillis() - DateTime.fromISO(b.timestamp).toMillis();
  return diff || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// Custom tooltip for pie chart
function CustomTooltip({ active, payload }: any) {
  if (active && payload && payload.length) {
    const data = payload[0].payload;
    return (
      <div className="bg-background border rounded-lg p-2 shadow-md">
        <p className="font-medium">{data.name}</p>
        <p className="text-sm text-muted-foreground">
          {data.value.toFixed(1)} calories ({data.percentage}%)
        </p>
      </div>
    );
  }
  return null;
}

function DailyPageContent() {
  const db = useDb();
  const { profile } = useAccount();
  const [selectedDate, setSelectedDate] = useState(CalorieCalculator.getTodayAtMidnight());
  const meals = useMealsIncludingDay(CalorieCalculator.getDateOnlyFromIso(selectedDate));
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [editingMeal, setEditingMeal] = useState<Meal | null>(null);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [isAddMealDialogOpen, setIsAddMealDialogOpen] = useState(false);
  // The predicted meal open in the meal sheet, kept apart from Add Meal's sheet.
  const [editingPrediction, setEditingPrediction] = useState<PredictedMeal | null>(null);
  const { predicted, accept, markAccepted, dismiss, mealDeleted } = usePredictedMeals(
    meals,
    selectedDate,
  );
  // Add Meal starts from the predicted meal nearest the time the sheet was opened.
  const [addMealOpenedAt, setAddMealOpenedAt] = useState(0);
  const addMealSuggestion = useMemo(
    () => nearestSlot(predicted, addMealOpenedAt),
    [predicted, addMealOpenedAt],
  );
  const datePickerInputRef = useRef<HTMLInputElement>(null);

  // Opening the app again later shows today, so new meals don't land on an old day.
  useOnReturnAfterAway(() => {
    setSelectedDate(CalorieCalculator.getTodayAtMidnight());
    setShowDatePicker(false);
  });

  // Focus the date input when the picker opens
  useEffect(() => {
    if (showDatePicker) {
      datePickerInputRef.current?.focus();
    }
  }, [showDatePicker]);

  // Meal entries for the selected date, in time order
  const filteredMealEntries = useMemo(
    () =>
      (meals ?? [])
        .filter((meal) => CalorieCalculator.isSameDay(meal.timestamp, selectedDate))
        .toSorted(byTime),
    [meals, selectedDate],
  );

  // Logged meals first, then the predicted meals still expected, each in time order.
  // Predicted meals appear only here: the total, the count and the pie read logged meals
  // alone.
  const mealRows = useMemo(
    () => [
      ...filteredMealEntries.map((meal) => ({ meal, predicted: null })),
      ...predicted.map((slot) => ({ meal: null, predicted: slot })),
    ],
    [filteredMealEntries, predicted],
  );

  // Calculate daily totals for the selected date
  const dailyCalories = CalorieCalculator.calculateDailyTotal(meals, selectedDate);

  // Count meals for the selected date
  const mealCount = filteredMealEntries.length;

  // Date navigation handlers
  const goToPreviousDay = () => {
    setSelectedDate(CalorieCalculator.addDays(selectedDate, -1));
  };

  const goToNextDay = () => {
    setSelectedDate(CalorieCalculator.addDays(selectedDate, 1));
  };

  // Handle direct date selection
  const handleDateChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const dateValue = event.target.value;
    if (dateValue) {
      setSelectedDate(CalorieCalculator.createIsoFromDateInput(dateValue));
      setShowDatePicker(false);
    }
  };

  // Handle closing date picker on blur, enter, or escape
  const handleDatePickerKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === "Escape") {
      setShowDatePicker(false);
    }
  };

  const handleDatePickerBlur = () => {
    setShowDatePicker(false);
  };

  // Check if selected date is today
  const isToday = CalorieCalculator.isSameDay(selectedDate, CalorieCalculator.getTodayAtMidnight());

  // Calculate category breakdown for pie chart
  const categoryBreakdown = CalorieCalculator.calculateCategoryBreakdown(meals, selectedDate);

  // Prepare pie chart data
  // A category can net to zero or below when more of it was thrown out than eaten; it has no slice.
  // Percentages are of the slices shown, so they add up to 100.
  const slices = Object.entries(categoryBreakdown).filter(([, calories]) => calories > 0);
  const slicesTotal = slices.reduce((sum, [, calories]) => sum + calories, 0);
  const pieChartData = slices.map(([category, calories]) => ({
    name: category,
    value: calories,
    percentage: slicesTotal > 0 ? ((calories / slicesTotal) * 100).toFixed(1) : "0",
  }));

  // Color palette for pie chart
  const COLORS = [
    "#8884d8", // Purple
    "#82ca9d", // Green
    "#ffc658", // Yellow
    "#ff7c7c", // Red
    "#8dd1e1", // Light Blue
    "#d084d0", // Pink
    "#ffb347", // Orange
    "#87ceeb", // Sky Blue
    "#dda0dd", // Plum
    "#98fb98", // Pale Green
  ];

  // Handle meal deletion
  const handleDeleteMeal = (mealId: string) => {
    db.delete(app.mealEntries, mealId);
    // If the meal came from a predicted one, that prediction shows again.
    mealDeleted(mealId);
  };

  // Handle meal editing
  const handleEditMeal = (meal: Meal) => {
    setEditingMeal(meal);
    setIsEditDialogOpen(true);
  };

  const handleEditSuccess = (updatedMeal: Meal) => {
    // Meal was successfully updated
    console.log("Meal updated successfully:", updatedMeal);
    setIsEditDialogOpen(false);
    setEditingMeal(null);
  };

  const handleEditCancel = () => {
    setIsEditDialogOpen(false);
    setEditingMeal(null);
  };

  // Handle adding new meal
  const handleAddMeal = () => {
    const now = DateTime.now();
    setAddMealOpenedAt(now.hour * 60 + now.minute);
    setIsAddMealDialogOpen(true);
  };

  const handleAddMealSuccess = (newMeal: Meal) => {
    // Meal was successfully created
    console.log("Meal created successfully:", newMeal);
    setIsAddMealDialogOpen(false);
  };

  const handleAddMealCancel = () => {
    setIsAddMealDialogOpen(false);
  };

  // Until the meals load, show nothing rather than "No meals logged" for a moment.
  if (meals === undefined) return null;

  return (
    <div className="space-y-2 sm:space-y-3">
      <ConnectionStatus />
      <Card>
        <CardHeader>
          <CardTitle className="text-base sm:text-lg lg:text-xl">
            Daily Calories{" "}
            {profile?.firstName && (
              <span className="text-sm text-muted-foreground truncate">({profile.firstName})</span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {/* Compact Date Navigation */}
          <div className="flex items-center justify-between mb-3 sm:mb-4 gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={goToPreviousDay}
              aria-label="Previous day"
              className="p-2 touch-manipulation"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>

            <div className="text-center flex-1 min-w-0">
              {showDatePicker ? (
                <div className="flex items-center justify-center">
                  <Input
                    ref={datePickerInputRef}
                    type="date"
                    value={CalorieCalculator.formatDateForInput(selectedDate)}
                    onChange={handleDateChange}
                    onKeyDown={handleDatePickerKeyDown}
                    onBlur={handleDatePickerBlur}
                    className="w-auto mx-auto touch-manipulation text-sm sm:text-base font-semibold bg-transparent border border-border/30 shadow-none px-3 py-1 h-auto text-center focus:ring-0 focus:border-border/60 rounded-md"
                  />
                </div>
              ) : (
                <div className="flex items-center justify-center gap-1">
                  <h3
                    className={`text-sm sm:text-base font-semibold truncate ${isToday ? "sm:border-none border border-primary/30 rounded px-2 py-0.5" : ""}`}
                  >
                    {CalorieCalculator.formatDateForDisplay(selectedDate)}
                  </h3>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowDatePicker(!showDatePicker)}
                    className="p-1 touch-manipulation"
                  >
                    <Calendar className="h-3 w-3 sm:h-4 sm:w-4" />
                  </Button>
                  {isToday && (
                    <Badge variant="secondary" className="text-xs ml-1 hidden sm:inline-flex">
                      Today
                    </Badge>
                  )}
                </div>
              )}
            </div>

            <Button
              variant="ghost"
              size="sm"
              onClick={goToNextDay}
              aria-label="Next day"
              className="p-2 touch-manipulation"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          {/* Category Breakdown Pie Chart with Summary */}
          <div className="space-y-4 sm:space-y-6">
            <Card>
              <CardHeader className="text-center">
                <div className="flex justify-center gap-6 sm:gap-8">
                  <div>
                    <div
                      className="text-lg sm:text-xl font-bold text-primary"
                      data-testid="daily-total"
                    >
                      {dailyCalories.toFixed(1)}
                    </div>
                    <p className="text-xs text-muted-foreground">Total Calories</p>
                  </div>
                  <div>
                    <div className="text-lg sm:text-xl font-bold text-primary">{mealCount}</div>
                    <p className="text-xs text-muted-foreground">Meals Logged</p>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="flex justify-center">
                {pieChartData.length > 0 ? (
                  <div className="h-64 sm:h-80 lg:h-96 w-full max-w-md sm:max-w-lg lg:max-w-xl">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart margin={{ top: 5, right: 5, bottom: 5, left: 5 }}>
                        <Pie
                          data={pieChartData}
                          cx="50%"
                          cy="50%"
                          labelLine={false}
                          label={(props: PieLabelRenderProps & { percentage?: string }) => {
                            const { percentage } = props;
                            const name = props.name ?? "";
                            const isMobile = window.innerWidth < 640;
                            const isTablet = window.innerWidth >= 640 && window.innerWidth < 1024;
                            if (isMobile) return `${percentage}%`;
                            if (isTablet)
                              return `${name.length > 8 ? name.substring(0, 8) + "..." : name} (${percentage}%)`;
                            return `${name} (${percentage}%)`;
                          }}
                          outerRadius={
                            window.innerWidth >= 1024 ? 120 : window.innerWidth >= 640 ? 100 : 80
                          }
                          innerRadius={window.innerWidth >= 640 ? 25 : 20}
                          fill="#8884d8"
                          dataKey="value"
                          animationBegin={0}
                          animationDuration={300}
                          fontSize={window.innerWidth >= 640 ? 12 : 10}
                        >
                          {pieChartData.map((entry, index) => (
                            <Cell key={`cell-${entry.name}`} fill={COLORS[index % COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip content={<CustomTooltip />} />
                        <Legend
                          wrapperStyle={{
                            fontSize:
                              window.innerWidth >= 1024
                                ? "14px"
                                : window.innerWidth >= 640
                                  ? "13px"
                                  : "11px",
                            paddingTop: "10px",
                          }}
                          layout={window.innerWidth >= 640 ? "horizontal" : "vertical"}
                          align="center"
                          verticalAlign="bottom"
                          iconSize={window.innerWidth >= 640 ? 14 : 12}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="h-36 sm:h-48 lg:h-64 flex items-center justify-center text-muted-foreground w-full">
                    <div className="text-center p-4">
                      <p className="text-sm sm:text-base">No meals logged for this date</p>
                      <p className="text-xs sm:text-sm mt-1">
                        Add some meals to see the category breakdown
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Meal Entry List */}
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base sm:text-lg">Meal Entries</CardTitle>
                  <Button onClick={handleAddMeal} size="sm" className="touch-manipulation">
                    <Plus className="h-4 w-4 mr-1" />
                    Add Meal
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {mealRows.length > 0 ? (
                  <div className="space-y-3">
                    {mealRows.map(({ meal, predicted: slot }) =>
                      slot ? (
                        <Fragment key={slot.key}>
                          {/* A rule between the logged meals and the predicted ones. */}
                          {slot === predicted[0] && filteredMealEntries.length > 0 && (
                            <hr data-testid="predicted-rule" className="border-border-strong" />
                          )}
                          <PredictedMealRow
                            meal={slot}
                            preferredUnit={UnitPreferenceManager.getMealWeightUnit(profile)}
                            onAccept={() => void accept(slot)}
                            onEdit={() =>
                              // The sheet starts at the time it was opened, not the
                              // predicted time, so only the weight needs changing.
                              setEditingPrediction({
                                ...slot,
                                timestamp: DateTime.now().toISO() ?? slot.timestamp,
                              })
                            }
                            onDismiss={() => dismiss(slot)}
                          />
                        </Fragment>
                      ) : (
                        <div
                          key={meal.id}
                          data-testid="meal-entry"
                          className="flex items-center gap-3 p-3 border border-border-strong rounded-lg hover:bg-muted/30 transition-colors touch-manipulation"
                        >
                          {/* Left side - Time (fixed width) */}
                          <div className="flex-shrink-0 text-xs sm:text-sm font-medium text-muted-foreground min-w-[60px]">
                            {CalorieCalculator.formatTimeForDisplay(meal.timestamp)}
                          </div>

                          {/* Main content - flows like a paragraph */}
                          <div className="flex-1 min-w-0 flex items-center flex-wrap gap-x-3 gap-y-1">
                            <div className="text-xs sm:text-sm text-muted-foreground">
                              {meal.foodCategory}
                            </div>
                            <div className="font-medium text-xs sm:text-sm" data-testid="meal-food">
                              {meal.foodName}
                            </div>
                            <div className="text-xs sm:text-sm">
                              {CalorieCalculator.getFormattedWeight(
                                meal,
                                UnitPreferenceManager.getMealWeightUnit(profile),
                              )}
                            </div>
                            <div className="text-xs sm:text-sm font-medium">
                              {meal.totalCalories.toFixed(1)} cal
                            </div>
                            {meal.notes && (
                              <div className="text-xs text-muted-foreground italic basis-full line-clamp-2">
                                {meal.notes}
                              </div>
                            )}
                          </div>

                          {/* Right side - Edit and Delete buttons (fixed position) */}
                          <div className="flex-shrink-0 flex gap-0.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleEditMeal(meal)}
                              className="h-8 w-7 sm:h-9 sm:w-8 p-0 text-muted-foreground hover:text-foreground touch-manipulation"
                            >
                              <Edit className="h-3 w-3 sm:h-4 sm:w-4" />
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 w-7 sm:h-9 sm:w-8 p-0 text-destructive hover:text-destructive touch-manipulation"
                                >
                                  <Trash2 className="h-3 w-3 sm:h-4 sm:w-4" />
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent className="max-w-[90vw] sm:max-w-lg mx-4">
                                <AlertDialogHeader>
                                  <AlertDialogTitle className="text-base sm:text-lg">
                                    Delete Meal Entry
                                  </AlertDialogTitle>
                                  <AlertDialogDescription className="text-sm sm:text-base">
                                    Are you sure you want to delete this meal entry for "
                                    {meal.foodName}"? This action cannot be undone.
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter className="flex-col sm:flex-row gap-2 sm:gap-0">
                                  <AlertDialogCancel className="w-full sm:w-auto touch-manipulation">
                                    Cancel
                                  </AlertDialogCancel>
                                  <AlertDialogAction
                                    onClick={() => handleDeleteMeal(meal.id)}
                                    className={cn(
                                      buttonVariants({ variant: "destructive" }),
                                      "w-full sm:w-auto touch-manipulation",
                                    )}
                                  >
                                    Delete
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </div>
                      ),
                    )}
                  </div>
                ) : (
                  <div className="text-center py-8 text-muted-foreground">
                    <div className="p-4">
                      <p className="text-sm sm:text-base">
                        No meals logged for {CalorieCalculator.formatDateForDisplay(selectedDate)}
                      </p>
                      <p className="text-xs sm:text-sm mt-1">
                        {isToday
                          ? "Start logging meals to see them here"
                          : "No meals were logged on this date"}
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </CardContent>
      </Card>

      {/* The meal form: a dialog, or a screen of its own on a phone. */}
      <MealFormHost open={isEditDialogOpen && editingMeal !== null} onClose={handleEditCancel}>
        {editingMeal && (
          <MealEntryForm
            mode="edit"
            initialData={editingMeal}
            onSuccess={handleEditSuccess}
            onCancel={handleEditCancel}
            showImport={false}
          />
        )}
      </MealFormHost>

      <MealFormHost open={isAddMealDialogOpen} onClose={handleAddMealCancel}>
        <MealEntryForm
          mode="create"
          onSuccess={handleAddMealSuccess}
          onCancel={handleAddMealCancel}
          showImport={false}
          defaultDate={CalorieCalculator.formatDateForInput(selectedDate)}
          suggestedFood={addMealSuggestion}
        />
      </MealFormHost>

      {/* The meal form, starting from a prediction. */}
      <MealFormHost open={editingPrediction !== null} onClose={() => setEditingPrediction(null)}>
        {editingPrediction && (
          <MealEntryForm
            mode="create"
            prefill={editingPrediction}
            onSuccess={(meal) => {
              markAccepted(editingPrediction, meal);
              setEditingPrediction(null);
            }}
            onCancel={() => setEditingPrediction(null)}
            showImport={false}
          />
        )}
      </MealFormHost>
    </div>
  );
}

export function DailyPage() {
  return (
    <ErrorBoundary fallback={DailyPageErrorFallback}>
      <NetworkErrorHandler>
        <DailyPageContent />
      </NetworkErrorHandler>
    </ErrorBoundary>
  );
}
