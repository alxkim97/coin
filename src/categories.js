export const EXPENSE_CATEGORIES = [
  { name: 'Rent', type: 'Fixed Essential' },
  { name: 'Insurance', type: 'Fixed Essential' },
  { name: 'Internet', type: 'Fixed Essential' },
  { name: 'Bank/Finance', type: 'Fixed Essential' },
  { name: 'Food', type: 'Variable Essential' },
  { name: 'Groceries', type: 'Variable Essential' },
  { name: 'Transport', type: 'Variable Essential' },
  { name: 'Health', type: 'Variable Essential' },
  { name: 'Utilities', type: 'Variable Essential' },
  { name: 'Investment', type: 'Investment' },
  { name: 'Shopping', type: 'Discretionary' },
  { name: 'Social', type: 'Discretionary' },
  { name: 'Travel', type: 'Discretionary' },
  { name: 'Education', type: 'Discretionary' },
  { name: 'Other', type: 'Discretionary' },
  // one-off project money (the 806 condo reno): tracked against its own cap on
  // the Plan page, kept out of the monthly living limits
  { name: 'Renovation', type: 'Project' },
]

export const INCOME_CATEGORIES = [
  'Salary',
  'Reimbursement',
  'Bonus',
  'Overtime',
  'Investment Returns',
  'Other',
]

export const BUDGET_TYPE_ORDER = ['Fixed Essential', 'Variable Essential', 'Investment', 'Discretionary']

// Budget types that never get a monthly limit (Budget pages skip them, and
// their spending isn't counted as "without a limit")
export const UNLIMITED_TYPES = new Set(['Project'])

export const FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly', 'annually']

// Icon names from icons.js (rendered via categoryIcon()), not emoji.
export const CATEGORY_ICONS = {
  Rent: 'home', Insurance: 'shield', Internet: 'wifi', 'Bank/Finance': 'bank',
  Food: 'food', Groceries: 'cart', Transport: 'car', Health: 'heart', Utilities: 'zap',
  Investment: 'trendingUp', Shopping: 'bag', Social: 'users', Travel: 'map', Education: 'book', Other: 'box', Renovation: 'hammer',
  Salary: 'briefcase', Reimbursement: 'undo', Bonus: 'gift', Overtime: 'clock', 'Investment Returns': 'pie',
}

export function categoryBudgetType(name) {
  const found = EXPENSE_CATEGORIES.find(c => c.name === name)
  return found ? found.type : 'Discretionary'
}
